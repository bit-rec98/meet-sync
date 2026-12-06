import type { ApiClient } from './client';
import { ApiError } from './errors';

/** Someone the signed-in user blocked. */
export type BlockedPerson = { id: string; displayName: string; blockedAt: string };

const malformed = (): ApiError => new ApiError({ status: 200, code: 'unknown_error' });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function parseBlockedPerson(value: unknown): BlockedPerson {
  if (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    typeof value['displayName'] === 'string' &&
    typeof value['blockedAt'] === 'string'
  ) {
    return { id: value['id'], displayName: value['displayName'], blockedAt: value['blockedAt'] };
  }
  throw malformed();
}

export type BlocksApi = ReturnType<typeof createBlocksApi>;

/** The signed-in user's blocks (ADR-008). Nobody can see who blocked them. */
export function createBlocksApi(client: ApiClient) {
  const path = (userId: string) => `/blocks/${encodeURIComponent(userId)}`;
  return {
    async list(): Promise<BlockedPerson[]> {
      const answer = await client.request<unknown>('GET', '/blocks');
      if (!isRecord(answer) || !Array.isArray(answer['items'])) throw malformed();
      return answer['items'].map(parseBlockedPerson);
    },

    /** Blocks someone the user shares a meeting with; `not_found` otherwise. */
    async block(userId: string): Promise<void> {
      await client.request<unknown>('PUT', path(userId));
    },

    async unblock(userId: string): Promise<void> {
      await client.request<unknown>('DELETE', path(userId));
    },
  };
}
