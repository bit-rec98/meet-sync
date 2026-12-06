import type { RowDataPacket } from 'mysql2/promise';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { MAX_OPEN_REQUESTS } from '../../services/messageRequestService.js';
import { createTestContext, LENIENT_RATE_LIMITS } from '../../test/app.js';
import { clearAllTables } from '../../test/database.js';
import { createPeople, scheduleMeeting, type Person } from '../../test/scenario.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const PATH = '/api/v1/message-requests';

const context = createTestContext();
const { app, pool, services, clock } = context;

let ana: Person;
let ben: Person;
let cleo: Person;

beforeEach(async () => {
  clock.current = new Date();
  await clearAllTables(pool);
  [ana, ben, cleo] = (await createPeople(context, ['Ana', 'Ben', 'Cleo'])) as [
    Person,
    Person,
    Person,
  ];
});
afterAll(() => context.close());

const ask = async (who: Person, other: string) =>
  request(app)
    .put(`${PATH}/${other}`)
    .set('Authorization', await who.bearer());
const answer = async (who: Person, other: string, action: 'accept' | 'decline') =>
  request(app)
    .post(`${PATH}/${other}/${action}`)
    .set('Authorization', await who.bearer());
const list = async (who: Person) =>
  (
    await request(app)
      .get(PATH)
      .set('Authorization', await who.bearer())
  ).body;
const wait = (days: number) => {
  clock.current = new Date(clock.current.getTime() + days * DAY_MS);
};
async function rows(): Promise<{ status: string; requester_id: string }[]> {
  const [found] = await pool.query<(RowDataPacket & { status: string; requester_id: string })[]>(
    'SELECT status, requester_id FROM message_requests',
  );
  return found;
}
const ids = (people: { id: string }[]) => people.map((person) => person.id);

describe('asking', () => {
  it('shows the request to the other person with the shared meetings, and no text', async () => {
    await scheduleMeeting(context, ana, [ben]);
    const response = await ask(ana, ben.id);
    expect([response.status, response.body]).toEqual([200, { status: 'pending' }]);

    const benSees = await list(ben);
    expect(benSees.incoming).toEqual([
      {
        id: ana.id,
        displayName: 'Ana',
        requestedAt: clock.current.toISOString(),
        sharedMeetings: ['Team sync'],
      },
    ]);
    expect([benSees.outgoing, benSees.contacts]).toEqual([[], []]);
    expect(ids((await list(ana)).outgoing)).toEqual([ben.id]);
    expect(await list(cleo)).toEqual({ incoming: [], outgoing: [], contacts: [] });
  });

  it('works between two invitees and for a finished meeting, but not a cancelled one', async () => {
    await scheduleMeeting(context, ana, [ben, cleo], { durationMinutes: 30 });
    wait(1);
    expect((await ask(ben, cleo.id)).status).toBe(200);

    await clearMeetings();
    const cancelled = await scheduleMeeting(context, ana, [ben]);
    await services.meetings.cancel(ana.id, cancelled);
    expect((await ask(ana, ben.id)).status).toBe(404);
  });

  it('answers the same for a stranger, an unknown account and oneself', async () => {
    const answers = [await ask(ana, cleo.id), await ask(ana, UNKNOWN_ID), await ask(ana, ana.id)];
    for (const response of answers) {
      expect(response.status).toBe(404);
      expect(response.body).toEqual(answers[0]?.body);
    }
    expect(await rows()).toEqual([]);
  });

  it('can be repeated without changing anything', async () => {
    await scheduleMeeting(context, ana, [ben]);
    await ask(ana, ben.id);
    const before = await list(ana);
    wait(5);
    expect((await ask(ana, ben.id)).body).toEqual({ status: 'pending' });
    expect(await list(ana)).toEqual(before);
  });

  it('counts as accepting when the other person already asked', async () => {
    await scheduleMeeting(context, ana, [ben]);
    await ask(ana, ben.id);
    expect((await ask(ben, ana.id)).body).toEqual({ status: 'accepted' });
    expect(ids((await list(ana)).contacts)).toEqual([ben.id]);
  });

  it('never makes two rows when both ask at the same moment', async () => {
    await scheduleMeeting(context, ana, [ben]);
    const answers = await Promise.all([ask(ana, ben.id), ask(ben, ana.id)]);
    expect(answers.map((response) => response.body.status).sort()).toEqual(['accepted', 'pending']);
    expect((await rows()).map((row) => row.status)).toEqual(['accepted']);
  });

  it('needs a signed-in user and a valid id', async () => {
    expect((await request(app).get(PATH)).status).toBe(401);
    expect((await request(app).put(`${PATH}/${ben.id}`)).status).toBe(401);
    expect((await ask(ana, 'nope')).status).toBe(400);
  });
});

describe('answering', () => {
  beforeEach(async () => {
    await scheduleMeeting(context, ana, [ben]);
    await ask(ana, ben.id);
  });

  it('accepting makes both people contacts, and outlives the meeting', async () => {
    expect((await answer(ben, ana.id, 'accept')).status).toBe(204);
    expect((await answer(ben, ana.id, 'accept')).status).toBe(204);
    await clearMeetings();
    wait(90);
    expect(ids((await list(ana)).contacts)).toEqual([ben.id]);
    expect(ids((await list(ben)).contacts)).toEqual([ana.id]);
    expect((await ask(ana, ben.id)).body).toEqual({ status: 'accepted' });
  });

  it('only the person who was asked can answer', async () => {
    for (const action of ['accept', 'decline'] as const) {
      expect((await answer(ana, ben.id, action)).status).toBe(404);
      expect((await answer(cleo, ana.id, action)).status).toBe(404);
    }
    expect((await rows())[0]?.status).toBe('pending');
  });

  it('cannot undo an answer', async () => {
    await answer(ben, ana.id, 'decline');
    expect((await answer(ben, ana.id, 'accept')).status).toBe(409);
    await ask(ben, ana.id); // the one who declined can still choose to write
    expect((await answer(ben, ana.id, 'decline')).status).toBe(409);
    expect(ids((await list(ana)).contacts)).toEqual([ben.id]);
  });

  it('cannot be done after the request expired', async () => {
    wait(30);
    expect((await list(ben)).incoming).toEqual([]);
    expect((await answer(ben, ana.id, 'accept')).status).toBe(404);
  });
});

describe('what the person who asked can find out', () => {
  beforeEach(async () => {
    await scheduleMeeting(context, ana, [ben, cleo]);
  });

  it('a decline looks exactly like no answer, until both end on the same day', async () => {
    await ask(ana, ben.id);
    await ask(ana, cleo.id);
    const look = async () => {
      const { outgoing, incoming, contacts } = await list(ana);
      return { open: ids(outgoing).sort(), incoming, contacts };
    };
    const before = await look();
    wait(10);
    await answer(ben, ana.id, 'decline');
    expect((await list(ben)).incoming).toEqual([]);
    expect(await look()).toEqual(before);
    expect((await ask(ana, ben.id)).body).toEqual((await ask(ana, cleo.id)).body);

    wait(19.9);
    expect(await look()).toEqual(before);
    wait(0.1);
    expect((await look()).open).toEqual([]);
    expect((await ask(ana, ben.id)).body).toEqual({ status: 'pending' }); // may ask again
    expect(ids((await list(ben)).incoming)).toEqual([ana.id]);
  });

  it('being blocked looks exactly like no answer, and blocked requests stay hidden', async () => {
    await services.blocks.block(ben.id, ana.id);
    expect((await ask(ana, ben.id)).body).toEqual({ status: 'pending' });
    expect(ids((await list(ana)).outgoing)).toEqual([ben.id]);
    expect((await list(ben)).incoming).toEqual([]);
    await services.blocks.unblock(ben.id, ana.id);
    expect(ids((await list(ben)).incoming)).toEqual([ana.id]);
  });

  it('being blocked after accepting changes nothing they can see', async () => {
    await ask(ana, ben.id);
    await answer(ben, ana.id, 'accept');
    const before = await list(ana);
    await services.blocks.block(ben.id, ana.id);
    expect(await list(ana)).toEqual(before);
    expect((await ask(ana, ben.id)).body).toEqual({ status: 'accepted' });
  });
});

describe('blocking', () => {
  it('must be lifted before asking or accepting', async () => {
    await scheduleMeeting(context, ana, [ben]);
    await services.blocks.block(ana.id, ben.id);
    expect((await ask(ana, ben.id)).status).toBe(409);
    await ask(ben, ana.id);
    expect((await answer(ana, ben.id, 'accept')).status).toBe(409);
    await services.blocks.unblock(ana.id, ben.id);
    expect((await answer(ana, ben.id, 'accept')).status).toBe(204);
  });

  it('still works on a contact after every shared meeting is gone', async () => {
    await scheduleMeeting(context, ana, [ben]);
    await ask(ana, ben.id);
    await answer(ben, ana.id, 'accept');
    await clearMeetings();
    const response = await request(app)
      .put(`/api/v1/blocks/${ana.id}`)
      .set('Authorization', await ben.bearer());
    expect(response.status).toBe(204);
  });
});

describe('limits', () => {
  it('allows 20 unaccepted requests, where declined ones count and accepted ones do not', async () => {
    const others = await createPeople(
      context,
      Array.from({ length: MAX_OPEN_REQUESTS + 2 }, (_, index) => `Other ${index}`),
    );
    await scheduleMeeting(context, ana, others);
    for (const other of others.slice(0, MAX_OPEN_REQUESTS)) {
      expect((await ask(ana, other.id)).status).toBe(200);
    }
    const [first, second] = others as [Person, Person];
    const [nextOne, nextTwo] = others.slice(MAX_OPEN_REQUESTS) as [Person, Person];
    const refused = await ask(ana, nextOne.id);
    expect([refused.status, refused.body.error.code]).toEqual([409, 'request_limit_reached']);

    await answer(first, ana.id, 'decline');
    expect((await ask(ana, nextOne.id)).status).toBe(409);
    await answer(second, ana.id, 'accept');
    expect((await ask(ana, nextOne.id)).status).toBe(200);
    expect((await ask(ana, nextTwo.id)).status).toBe(409);
  });

  it('is not passed by asking several people at once', async () => {
    const others = await createPeople(
      context,
      Array.from({ length: MAX_OPEN_REQUESTS + 1 }, (_, index) => `Other ${index}`),
    );
    await scheduleMeeting(context, ana, others);
    for (const other of others.slice(2)) await ask(ana, other.id);
    const last = await Promise.all(others.slice(0, 2).map((other) => ask(ana, other.id)));
    expect(last.map((response) => response.status).sort()).toEqual([200, 409]);
  });

  it('is rate limited per user', async () => {
    const limited = createTestContext({
      rateLimits: { ...LENIENT_RATE_LIMITS, messageRequest: { windowMs: DAY_MS, limit: 2 } },
    });
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      const response = await request(limited.app)
        .put(`${PATH}/${ben.id}`)
        .set('Authorization', await ana.bearer());
      statuses.push(response.status);
    }
    expect(statuses).toEqual([404, 404, 429]);
    await limited.close();
  });
});

it('a request goes with either account', async () => {
  await scheduleMeeting(context, ana, [ben]);
  await ask(ana, ben.id);
  await clearMeetings();
  await pool.query('DELETE FROM users WHERE id = ?', [ben.id]);
  expect(await rows()).toEqual([]);
});

async function clearMeetings(): Promise<void> {
  await pool.query('DELETE FROM meeting_invitees');
  await pool.query('DELETE FROM meetings');
}
