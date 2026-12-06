import { describe, expect, it } from 'vitest';
import { apiError, createFakeApi, reply, type Handler } from '../test/fakeApi';
import { createBlocksApi } from './blocksApi';
import { createApiClient } from './client';

const BEN = '8a1d2c3e-4b5f-4a6b-8c7d-9e0f1a2b3c4d';

function setup(routes: Record<string, Handler>) {
  const fake = createFakeApi(routes);
  const client = createApiClient({ fetch: fake.fetch });
  client.setAccessToken('token');
  return { fake, blocks: createBlocksApi(client) };
}

describe('blocksApi', () => {
  it('lists the people the user blocked', async () => {
    const item = { id: BEN, displayName: 'Ben', blockedAt: '2026-12-01T10:00:00.000Z' };
    const { blocks } = setup({ 'GET /api/v1/blocks': () => reply(200, { items: [item] }) });
    expect(await blocks.list()).toEqual([item]);
  });

  it('refuses a list that is not in the documented shape', async () => {
    for (const body of [{}, { items: 'x' }, { items: [{ id: BEN }] }]) {
      const { blocks } = setup({ 'GET /api/v1/blocks': () => reply(200, body) });
      await expect(blocks.list(), JSON.stringify(body)).rejects.toMatchObject({
        code: 'unknown_error',
      });
    }
  });

  it('blocks and unblocks by user id, with the session', async () => {
    const { fake, blocks } = setup({
      [`PUT /api/v1/blocks/${BEN}`]: () => reply(204),
      [`DELETE /api/v1/blocks/${BEN}`]: () => reply(204),
    });
    await blocks.block(BEN);
    await blocks.unblock(BEN);
    expect(fake.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      `PUT /api/v1/blocks/${BEN}`,
      `DELETE /api/v1/blocks/${BEN}`,
    ]);
    expect(fake.calls[0]?.headers.get('Authorization')).toBe('Bearer token');
  });

  it('passes refusals through with their codes', async () => {
    const { blocks } = setup({ [`PUT /api/v1/blocks/${BEN}`]: () => apiError(404, 'not_found') });
    await expect(blocks.block(BEN)).rejects.toMatchObject({ status: 404, code: 'not_found' });
  });
});
