import type { RowDataPacket } from 'mysql2/promise';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { LENIENT_RATE_LIMITS, createTestContext } from '../../test/app.js';
import { clearAllTables } from '../../test/database.js';
import { createPeople, scheduleMeeting, type Person } from '../../test/scenario.js';

const HOUR_MS = 60 * 60 * 1000;
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

const context = createTestContext({
  rateLimits: { ...LENIENT_RATE_LIMITS, block: { windowMs: HOUR_MS, limit: 6 } },
});
const { app, pool, services, clock } = context;

const changes: [string, string, boolean][] = [];
services.events.onBlockChanged((blocker, blocked, isBlocked) =>
  changes.push([blocker, blocked, isBlocked]),
);

let ana: Person;
let ben: Person;
let cleo: Person;

beforeEach(async () => {
  clock.current = new Date();
  changes.length = 0;
  await clearAllTables(pool);
  [ana, ben, cleo] = (await createPeople(context, ['Ana', 'Ben', 'Cleo'])) as [
    Person,
    Person,
    Person,
  ];
});
afterAll(() => context.close());

const block = async (who: Person, userId: string) =>
  request(app)
    .put(`/api/v1/blocks/${userId}`)
    .set('Authorization', await who.bearer());
const unblock = async (who: Person, userId: string) =>
  request(app)
    .delete(`/api/v1/blocks/${userId}`)
    .set('Authorization', await who.bearer());
const list = async (who: Person) =>
  request(app)
    .get('/api/v1/blocks')
    .set('Authorization', await who.bearer());

async function blockRows(): Promise<number> {
  const [rows] = await pool.query<(RowDataPacket & { n: number })[]>(
    'SELECT COUNT(*) AS n FROM user_blocks',
  );
  return Number(rows[0]?.n);
}

describe('PUT /blocks/:userId', () => {
  it('blocks someone the user shares a meeting with, as host or as invitee', async () => {
    await scheduleMeeting(context, ana, [ben, cleo]);
    expect((await block(ana, ben.id)).status).toBe(204); // host blocks an invitee
    expect((await block(cleo, ana.id)).status).toBe(204); // invitee blocks the host
    expect((await block(ben, cleo.id)).status).toBe(204); // two invitees
    expect(await blockRows()).toBe(3);
  });

  it('works for meetings in any state: cancelled, and over', async () => {
    const cancelled = await scheduleMeeting(context, ana, [ben]);
    await services.meetings.cancel(ana.id, cancelled);
    expect((await block(ben, ana.id)).status).toBe(204);

    await scheduleMeeting(context, cleo, [ana], { startsInMinutes: 10, durationMinutes: 30 });
    clock.current = new Date(clock.current.getTime() + 3 * HOUR_MS); // the meeting is over
    expect((await block(ana, cleo.id)).status).toBe(204);
  });

  it('answers the same "not found" for a stranger, an unknown account, and oneself', async () => {
    await scheduleMeeting(context, ana, [ben]); // Cleo shares nothing with Ana
    const answers = await Promise.all([
      block(ana, cleo.id),
      block(ana, UNKNOWN_ID),
      block(ana, ana.id),
    ]);
    for (const answer of answers) {
      expect(answer.status).toBe(404);
      expect(answer.body).toEqual(answers[0]?.body);
    }
    expect(await blockRows()).toBe(0);
  });

  it('no longer works once the person left the only shared meeting', async () => {
    const meetingId = await scheduleMeeting(context, ana, [ben]);
    await services.meetings.removeInvitee(ben.id, meetingId, ben.id); // Ben leaves
    expect((await block(ana, ben.id)).status).toBe(404);
  });

  it('can be repeated, keeping the original date', async () => {
    await scheduleMeeting(context, ana, [ben]);
    await block(ana, ben.id);
    const first = (await list(ana)).body.items[0].blockedAt;
    clock.current = new Date(clock.current.getTime() + HOUR_MS);
    expect((await block(ana, ben.id)).status).toBe(204);
    expect(await blockRows()).toBe(1);
    expect((await list(ana)).body.items[0].blockedAt).toBe(first);
  });

  it('refuses an id that is not a UUID', async () => {
    expect((await block(ana, 'not-a-uuid')).status).toBe(400);
  });

  it('needs a signed-in user', async () => {
    expect((await request(app).put(`/api/v1/blocks/${ben.id}`)).status).toBe(401);
    expect((await request(app).get('/api/v1/blocks')).status).toBe(401);
  });

  it('tells the live connections about the change, and nobody else', async () => {
    await scheduleMeeting(context, ana, [ben]);
    await block(ana, ben.id);
    await unblock(ana, ben.id);
    await unblock(ana, ben.id); // nothing to remove: no event
    expect(changes).toEqual([
      [ana.id, ben.id, true],
      [ana.id, ben.id, false],
    ]);
  });

  it('is rate limited per user', async () => {
    await scheduleMeeting(context, ana, [ben]);
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await block(ana, ben.id)).status);
    expect(statuses.slice(0, 6).every((status) => status === 204)).toBe(true);
    expect(statuses[6]).toBe(429);
    expect((await block(ben, ana.id)).status).toBe(204); // another user has their own count
  });
});

describe('DELETE /blocks/:userId', () => {
  it('removes a block', async () => {
    await scheduleMeeting(context, ana, [ben]);
    await block(ana, ben.id);
    expect((await unblock(ana, ben.id)).status).toBe(204);
    expect(await blockRows()).toBe(0);
  });

  it('is always allowed, even with no block or no shared meeting any more', async () => {
    expect((await unblock(ana, cleo.id)).status).toBe(204);
    const meetingId = await scheduleMeeting(context, ana, [ben]);
    await block(ana, ben.id);
    await services.meetings.removeInvitee(ana.id, meetingId, ben.id);
    expect((await unblock(ana, ben.id)).status).toBe(204);
    expect(await blockRows()).toBe(0);
  });

  it('only removes the user’s own block', async () => {
    await scheduleMeeting(context, ana, [ben]);
    await block(ana, ben.id);
    await unblock(ben, ana.id); // Ben cannot undo Ana's block
    expect(await blockRows()).toBe(1);
  });
});

describe('GET /blocks', () => {
  it('lists the people the user blocked, newest first, with name and date', async () => {
    await scheduleMeeting(context, ana, [ben, cleo]);
    await block(ana, ben.id);
    clock.current = new Date(clock.current.getTime() + 60_000);
    await block(ana, cleo.id);
    const response = await list(ana);
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.body.items.map((item: { displayName: string }) => item.displayName)).toEqual([
      'Cleo',
      'Ben',
    ]);
    expect(Object.keys(response.body.items[0]).sort()).toEqual(['blockedAt', 'displayName', 'id']);
    expect(response.body.items[0].id).toBe(cleo.id);
  });

  it('never shows anyone who blocked them', async () => {
    await scheduleMeeting(context, ana, [ben]);
    await block(ana, ben.id);
    expect((await list(ben)).body.items).toEqual([]);
  });
});

describe('the user_blocks table', () => {
  it('loses a block when either account is deleted', async () => {
    await scheduleMeeting(context, ana, [ben]);
    await block(ana, ben.id);
    await pool.query('DELETE FROM meeting_invitees');
    await pool.query('DELETE FROM meetings');
    await pool.query('DELETE FROM users WHERE id = ?', [ben.id]);
    expect(await blockRows()).toBe(0);
  });
});
