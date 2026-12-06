import { describe, expect, it, vi } from 'vitest';
import type { SignalingConfig, TurnConfig } from '../config/env.js';
import type { LogEntry } from '../http/logger.js';
import {
  CLOUDFLARE_CACHE_LIMIT,
  CLOUDFLARE_CREDENTIAL_TTL_SECONDS,
  CLOUDFLARE_REUSE_MS,
  createIceServerSource,
  turnCredentials,
} from './iceServers.js';

// 2026-12-01T12:00:00Z
const NOW = new Date('2026-12-01T12:00:00.000Z');

describe('turnCredentials', () => {
  it('matches values computed independently with another implementation (Python hmac)', () => {
    // 1893456000 = 2030-01-01T00:00:00Z; the clock below is chosen so the expiry lands exactly there.
    const now = new Date((1893456000 - 3600) * 1000);
    expect(turnCredentials('secret', 'user-1', now)).toEqual({
      username: '1893456000:user-1',
      credential: 'wQNffiWjgU7hJjoREK4fjRq8tz0=',
    });
    expect(
      turnCredentials(
        's'.repeat(40),
        '3f0e4b1c-6a52-4a67-9d5e-1f2a3b4c5d6e',
        new Date((1700000000 - 3600) * 1000),
      ),
    ).toEqual({
      username: '1700000000:3f0e4b1c-6a52-4a67-9d5e-1f2a3b4c5d6e',
      credential: 'rYB5qHtbQXXhKh+DKyktqTEIwvM=',
    });
  });

  it('expires one hour after it is issued, by default', () => {
    const { username } = turnCredentials('s'.repeat(40), 'u', NOW);
    expect(Number(username.split(':')[0])).toBe(Math.floor(NOW.getTime() / 1000) + 3600);
  });

  it('gives different users, times and secrets different credentials', () => {
    const base = turnCredentials('s'.repeat(40), 'user-a', NOW).credential;
    expect(turnCredentials('s'.repeat(40), 'user-b', NOW).credential).not.toBe(base);
    expect(
      turnCredentials('s'.repeat(40), 'user-a', new Date(NOW.getTime() + 5000)).credential,
    ).not.toBe(base);
    expect(turnCredentials('t'.repeat(40), 'user-a', NOW).credential).not.toBe(base);
  });

  it('never contains the shared secret', () => {
    const secret = 'super-secret-shared-value-1234567890-abc';
    const { username, credential } = turnCredentials(secret, 'u', NOW);
    expect(username + credential).not.toContain(secret);
  });
});

const STUN = { urls: ['stun:stun.example:3478'] };
const KEY_ID = 'key-id-0123';
const API_TOKEN = 'cloudflare-turn-token-for-tests-0123456789';

function signalingConfig(
  turn: TurnConfig | null,
  stunUrls = ['stun:stun.example:3478'],
): SignalingConfig {
  return { maxParticipants: { audio: 10, video: 4 }, stunUrls, turn };
}

/** Cloudflare's documented answer: one STUN entry, then one TURN entry with credentials. */
function cloudflareAnswer(n = 1): unknown {
  return {
    iceServers: [
      { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:443'] },
      {
        urls: [
          'turn:turn.cloudflare.com:3478?transport=udp',
          'turns:turn.cloudflare.com:443?transport=tcp',
        ],
        username: `user-${n}`,
        credential: `credential-${n}`,
      },
    ],
  };
}

function setup(options: { answers?: (() => Promise<Response>)[]; stunUrls?: string[] } = {}) {
  const clock = { current: NOW };
  const logs: LogEntry[] = [];
  let calls = 0;
  let issued = 0;
  const fetch = vi.fn<typeof globalThis.fetch>(async (): Promise<Response> => {
    const answer = options.answers?.[calls];
    calls += 1;
    if (answer) return answer();
    issued += 1;
    return Response.json(cloudflareAnswer(issued), { status: 201 });
  });
  const source = createIceServerSource({
    config: signalingConfig(
      { provider: 'cloudflare', keyId: KEY_ID, apiToken: API_TOKEN },
      options.stunUrls,
    ),
    now: () => clock.current,
    log: (entry) => void logs.push(entry),
    fetch,
  });
  return { source, fetch, clock, logs };
}

describe('createIceServerSource without TURN', () => {
  const log = () => undefined;

  it('lists STUN servers only, with no credentials', async () => {
    const source = createIceServerSource({ config: signalingConfig(null), now: () => NOW, log });
    expect(await source.forUser('u')).toEqual([STUN]);
  });

  it('can have no STUN servers at all', async () => {
    const source = createIceServerSource({
      config: signalingConfig(null, []),
      now: () => NOW,
      log,
    });
    expect(await source.forUser('u')).toEqual([]);
  });

  it('does not share its configuration arrays with the caller', async () => {
    const config = signalingConfig(null);
    const source = createIceServerSource({ config, now: () => NOW, log });
    (await source.forUser('u'))[0]?.urls.push('stun:evil.example:3478');
    expect(config.stunUrls).toEqual(['stun:stun.example:3478']);
  });
});

describe('createIceServerSource with a shared-secret TURN server', () => {
  it('adds TURN with credentials made for the user', async () => {
    const secret = 's'.repeat(40);
    const source = createIceServerSource({
      config: signalingConfig({
        provider: 'shared-secret',
        urls: ['turn:relay.example:3478'],
        sharedSecret: secret,
      }),
      now: () => NOW,
      log: () => undefined,
    });
    const servers = await source.forUser('user-1');
    expect(servers).toEqual([
      STUN,
      { urls: ['turn:relay.example:3478'], ...turnCredentials(secret, 'user-1', NOW) },
    ]);
    expect(JSON.stringify(servers)).not.toContain(secret);
  });
});

describe('createIceServerSource with Cloudflare TURN', () => {
  it('asks Cloudflare for credentials with the key, the token and a 6-hour lifetime', async () => {
    const { source, fetch } = setup();
    await source.forUser('user-a');
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${KEY_ID}/credentials/generate-ice-servers`,
    );
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      Authorization: `Bearer ${API_TOKEN}`,
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(String(init?.body))).toEqual({ ttl: CLOUDFLARE_CREDENTIAL_TTL_SECONDS });
    expect(CLOUDFLARE_CREDENTIAL_TTL_SECONDS).toBe(6 * 60 * 60);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('returns our STUN servers and only the TURN entry from Cloudflare', async () => {
    const { source } = setup();
    expect(await source.forUser('user-a')).toEqual([
      STUN,
      {
        urls: [
          'turn:turn.cloudflare.com:3478?transport=udp',
          'turns:turn.cloudflare.com:443?transport=tcp',
        ],
        username: 'user-1',
        credential: 'credential-1',
      },
    ]);
  });

  it('keeps only TURN addresses from the credentialed entry, in a single string or a list', async () => {
    const { source } = setup({
      answers: [
        async () =>
          Response.json({
            iceServers: [
              {
                urls: [
                  'stun:stun.cloudflare.com:3478',
                  'turn:turn.cloudflare.com:3478',
                  'https://x',
                ],
                username: 'u',
                credential: 'c',
              },
            ],
          }),
      ],
    });
    expect((await source.forUser('user-a'))[1]).toEqual({
      urls: ['turn:turn.cloudflare.com:3478'],
      username: 'u',
      credential: 'c',
    });

    const single = setup({
      answers: [
        async () =>
          Response.json({
            iceServers: [{ urls: 'turns:turn.cloudflare.com:443', username: 'u', credential: 'c' }],
          }),
      ],
    });
    expect((await single.source.forUser('user-a'))[1]?.urls).toEqual([
      'turns:turn.cloudflare.com:443',
    ]);
  });

  it('never sends the API token to the browser', async () => {
    const { source } = setup();
    expect(JSON.stringify(await source.forUser('user-a'))).not.toContain(API_TOKEN);
  });

  it("reuses a person's credentials during their first hour, then asks again", async () => {
    const { source, fetch, clock } = setup();
    const first = await source.forUser('user-a');
    clock.current = new Date(NOW.getTime() + CLOUDFLARE_REUSE_MS - 1);
    expect(await source.forUser('user-a')).toEqual(first);
    expect(fetch).toHaveBeenCalledTimes(1);

    clock.current = new Date(NOW.getTime() + CLOUDFLARE_REUSE_MS);
    const later = await source.forUser('user-a');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(later[1]?.username).toBe('user-2');
  });

  it('gives different people different credentials', async () => {
    const { source } = setup();
    const a = await source.forUser('user-a');
    const b = await source.forUser('user-b');
    expect(a[1]?.username).not.toBe(b[1]?.username);
  });

  it('does not let one response change what the next person receives', async () => {
    const { source } = setup();
    // The first answer is freshly made; the second comes from the cache, as does the third.
    for (let i = 0; i < 2; i += 1) {
      (await source.forUser('user-a'))[1]?.urls.push('turn:evil.example:3478');
    }
    expect((await source.forUser('user-a'))[1]?.urls).not.toContain('turn:evil.example:3478');
  });

  it('keeps at most a fixed number of people in its cache, dropping the oldest', async () => {
    const { source, fetch } = setup();
    for (let i = 0; i <= CLOUDFLARE_CACHE_LIMIT; i += 1) await source.forUser(`user-${i}`);
    expect(fetch).toHaveBeenCalledTimes(CLOUDFLARE_CACHE_LIMIT + 1);
    await source.forUser(`user-${CLOUDFLARE_CACHE_LIMIT}`); // newest: still cached
    expect(fetch).toHaveBeenCalledTimes(CLOUDFLARE_CACHE_LIMIT + 1);
    await source.forUser('user-0'); // oldest: was dropped
    expect(fetch).toHaveBeenCalledTimes(CLOUDFLARE_CACHE_LIMIT + 2);
  });

  describe('when Cloudflare fails, calls go ahead with STUN only and the reason is logged', () => {
    const cases: [string, () => Promise<Response>, string][] = [
      ['an error status', async () => new Response('denied', { status: 401 }), 'status 401'],
      ['an unexpected answer', async () => Response.json({ servers: [] }), 'unexpected response'],
      [
        'no TURN entry',
        async () => Response.json({ iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }] }),
        'no TURN server in the response',
      ],
      ['a timeout', () => Promise.reject(new DOMException('timed out', 'TimeoutError')), 'timeout'],
      ['a network error', () => Promise.reject(new TypeError('fetch failed')), 'request failed'],
    ];

    it.each(cases)('%s', async (_name, answer, reason) => {
      const { source, logs } = setup({ answers: [answer] });
      expect(await source.forUser('user-a')).toEqual([STUN]);
      expect(logs).toEqual([{ event: 'turn_unavailable', reason }]);
      expect(JSON.stringify(logs)).not.toContain(API_TOKEN);
    });

    it('and tries again on the next request instead of remembering the failure', async () => {
      const { source, fetch } = setup({
        answers: [async () => new Response('', { status: 500 })],
      });
      expect(await source.forUser('user-a')).toEqual([STUN]);
      expect((await source.forUser('user-a'))[1]?.username).toBe('user-1');
      expect(fetch).toHaveBeenCalledTimes(2);
    });
  });
});
