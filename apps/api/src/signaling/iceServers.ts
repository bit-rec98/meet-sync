import { createHmac } from 'node:crypto';
import type { IceServer } from '@meet-sync/signaling-protocol';
import { z } from 'zod';
import type { SignalingConfig } from '../config/env.js';
import type { Logger } from '../http/logger.js';

const TURN_CREDENTIAL_TTL_SECONDS = 60 * 60;

/**
 * Time-limited TURN credentials, in the format TURN servers such as coturn accept with a shared
 * secret ("TURN REST API"): the username is the expiry time and the user, and the password is an
 * HMAC of it. The server checks the HMAC and the expiry; no password is ever stored or reused.
 * (HMAC-SHA1 is what that scheme specifies; it is used as a keyed hash here, not for collision resistance.)
 */
export function turnCredentials(
  sharedSecret: string,
  userId: string,
  now: Date,
  ttlSeconds = TURN_CREDENTIAL_TTL_SECONDS,
): { username: string; credential: string } {
  const expiresAt = Math.floor(now.getTime() / 1000) + ttlSeconds;
  const username = `${expiresAt}:${userId}`;
  const credential = createHmac('sha1', sharedSecret).update(username).digest('base64');
  return { username, credential };
}

/*
 * Cloudflare's TURN service ends a relayed connection shortly after its credential expires, and
 * the browser does not ask for new ones during a call. So credentials last 6 hours, and one is
 * handed out again only during its first hour: every call can then run for at least 5 hours.
 * Reusing it saves a request to Cloudflare each time the same person joins a call.
 */
export const CLOUDFLARE_CREDENTIAL_TTL_SECONDS = 6 * 60 * 60;
export const CLOUDFLARE_REUSE_MS = 60 * 60 * 1000;
/** How long a request to Cloudflare may take before calls go ahead without TURN. */
export const CLOUDFLARE_TIMEOUT_MS = 5000;
/** Bounds the memory the cache can use; expired entries are removed first. */
export const CLOUDFLARE_CACHE_LIMIT = 1000;

const CLOUDFLARE_API = 'https://rtc.live.cloudflare.com/v1/turn/keys';

const cloudflareResponseSchema = z.object({
  iceServers: z.array(
    z.object({
      urls: z.union([z.string(), z.array(z.string())]),
      username: z.string().min(1).optional(),
      credential: z.string().min(1).optional(),
    }),
  ),
});

/** Only TURN addresses: STUN comes from our own settings, and anything else is ignored. */
const TURN_URL = /^turns?:[^\s,]+$/;

export type IceServerSource = {
  /** The `iceServers` a browser needs for its RTCPeerConnection: STUN, and TURN when available. */
  forUser(userId: string): Promise<IceServer[]>;
};

export type IceServerSourceDependencies = {
  config: SignalingConfig;
  now: () => Date;
  log: Logger;
  /** Replaced in tests; the global `fetch` otherwise. */
  fetch?: typeof fetch;
};

export function createIceServerSource({
  config,
  now,
  log,
  fetch: fetchImpl = fetch,
}: IceServerSourceDependencies): IceServerSource {
  const stun = (): IceServer[] =>
    config.stunUrls.length > 0 ? [{ urls: [...config.stunUrls] }] : [];
  const turn = config.turn;

  if (turn === null) {
    return { forUser: () => Promise.resolve(stun()) };
  }

  if (turn.provider === 'shared-secret') {
    return {
      forUser: (userId) =>
        Promise.resolve([
          ...stun(),
          { urls: [...turn.urls], ...turnCredentials(turn.sharedSecret, userId, now()) },
        ]),
    };
  }

  const cloudflare = turn;
  const cache = new Map<string, { server: IceServer; issuedAt: number }>();

  function remember(userId: string, server: IceServer, issuedAt: number): void {
    for (const [key, entry] of cache) {
      if (issuedAt - entry.issuedAt >= CLOUDFLARE_REUSE_MS) cache.delete(key);
    }
    // Still full: drop the oldest (a Map keeps insertion order).
    while (cache.size >= CLOUDFLARE_CACHE_LIMIT) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    cache.set(userId, { server, issuedAt });
  }

  async function requestCredentials(): Promise<IceServer> {
    const response = await fetchImpl(
      `${CLOUDFLARE_API}/${encodeURIComponent(cloudflare.keyId)}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cloudflare.apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ttl: CLOUDFLARE_CREDENTIAL_TTL_SECONDS }),
        signal: AbortSignal.timeout(CLOUDFLARE_TIMEOUT_MS),
      },
    );
    if (!response.ok) throw new TurnUnavailableError(`status ${response.status}`);
    const parsed = cloudflareResponseSchema.safeParse(await response.json());
    if (!parsed.success) throw new TurnUnavailableError('unexpected response');
    for (const entry of parsed.data.iceServers) {
      const urls = (Array.isArray(entry.urls) ? entry.urls : [entry.urls]).filter((url) =>
        TURN_URL.test(url),
      );
      if (urls.length > 0 && entry.username !== undefined && entry.credential !== undefined) {
        return { urls, username: entry.username, credential: entry.credential };
      }
    }
    throw new TurnUnavailableError('no TURN server in the response');
  }

  return {
    async forUser(userId) {
      const at = now().getTime();
      const cached = cache.get(userId);
      if (cached && at - cached.issuedAt < CLOUDFLARE_REUSE_MS) {
        return [...stun(), copy(cached.server)];
      }
      try {
        const server = await requestCredentials();
        remember(userId, server, at);
        return [...stun(), copy(server)];
      } catch (error) {
        // Calls still work for most networks with STUN alone, so a Cloudflare problem must not
        // stop people from joining. The reason is logged, never the token or the response.
        log({ event: 'turn_unavailable', reason: describeFailure(error) });
        return stun();
      }
    },
  };
}

class TurnUnavailableError extends Error {}

function describeFailure(error: unknown): string {
  if (error instanceof TurnUnavailableError) return error.message;
  if (error instanceof Error && error.name === 'TimeoutError') return 'timeout';
  return 'request failed';
}

/** A copy for each response, so no caller can change what the next person receives. */
function copy(server: IceServer): IceServer {
  return { ...server, urls: [...server.urls] };
}
