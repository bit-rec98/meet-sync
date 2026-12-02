import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  CLOSE_CODES,
  MESSAGING_PATH,
  SIGNALING_PATH,
  parseMessagingServerMessage,
  type MessagingServerMessage,
} from '@meet-sync/signaling-protocol';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createTestContext, startSignalingServer } from '../test/app.js';
import { clearAllTables } from '../test/database.js';
import { createPeople, scheduleMeeting, type Person } from '../test/scenario.js';
import { createMessaging, type MessagingDependencies } from './gateway.js';

const context = createTestContext();
const { services, app, pool, clock } = context;
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let ana: Person;
let ben: Person;
let cleo: Person;
const cleanups: (() => Promise<void>)[] = [];

beforeEach(async () => {
  clock.current = new Date();
  context.logs.length = 0;
  await clearAllTables(pool);
  [ana, ben, cleo] = (await createPeople(context, ['Ana', 'Ben', 'Cleo'])) as [
    Person,
    Person,
    Person,
  ];
  await scheduleMeeting(context, ana, [ben, cleo]);
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
afterAll(() => context.close());

async function start(overrides: Partial<MessagingDependencies> = {}) {
  const server = createServer(app);
  const messaging = createMessaging({
    httpServer: server,
    tickets: services.messageTickets,
    canMessage: services.messageRequests.canMessage,
    events: services.events,
    webOrigins: context.config.webOrigins,
    log: (entry) => void context.logs.push(entry),
    ...overrides,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await messaging.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  };
  cleanups.push(close);
  return { url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`, messaging, close };
}

function attempt(url: string, origin?: string): Promise<WebSocket | number> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, origin ? { headers: { Origin: origin } } : {});
    ws.once('open', () => resolve(ws));
    ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    ws.on('error', () => undefined);
  });
}

async function connect(server: { url: string }, person: Person) {
  const { ticket } = services.messageTickets.issue({ userId: person.id });
  const received: MessagingServerMessage[] = [];
  let closeCode: number | null = null;
  const ws = new WebSocket(`${server.url}${MESSAGING_PATH}?ticket=${ticket}`);
  ws.on('message', (data) => {
    const message = parseMessagingServerMessage(String(data));
    if (!message) throw new Error(`Not in the protocol: ${String(data)}`);
    received.push(message);
  });
  ws.on('close', (code) => (closeCode = code));
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  return {
    ws,
    received,
    send: (message: object) => ws.send(JSON.stringify(message)),
    async next<T extends MessagingServerMessage['type']>(type: T) {
      for (let i = 0; i < 200; i++) {
        const index = received.findIndex((message) => message.type === type);
        if (index >= 0) {
          return received.splice(index, 1)[0] as Extract<MessagingServerMessage, { type: T }>;
        }
        await sleep(10);
      }
      throw new Error(`No ${type}; got ${JSON.stringify(received)}`);
    },
    async closed() {
      for (let i = 0; i < 200 && closeCode === null; i++) await sleep(10);
      return closeCode;
    },
  };
}

async function befriend(a: Person, b: Person) {
  await services.messageRequests.request(a.id, b.id);
  await services.messageRequests.accept(b.id, a.id);
}

/** Ana and Ben connected, with a conversation Ana opened. */
async function talking(overrides: Partial<MessagingDependencies> = {}) {
  await befriend(ana, ben);
  const server = await start(overrides);
  const a = await connect(server, ana);
  const b = await connect(server, ben);
  a.send({ type: 'open', userId: ben.id });
  const { conversation } = await a.next('opened');
  await b.next('opened');
  return { server, a, b, conversation };
}

describe('opening the connection', () => {
  it('needs a ticket, which works once', async () => {
    const server = await start();
    const response = await request(app)
      .post('/api/v1/message-tickets')
      .set('Authorization', await ana.bearer());
    expect(response.status).toBe(201);
    expect(response.headers['cache-control']).toContain('no-store');
    const url = `${server.url}${MESSAGING_PATH}?ticket=${response.body.ticket}`;
    const ws = await attempt(url);
    expect(ws).toBeInstanceOf(WebSocket);
    expect(await attempt(url)).toBe(401);
    expect(await attempt(`${server.url}${MESSAGING_PATH}`)).toBe(401);
    expect((await request(app).post('/api/v1/message-tickets')).status).toBe(401);
  });

  it('refuses a page of another site', async () => {
    const server = await start();
    const { ticket } = services.messageTickets.issue({ userId: ana.id });
    const url = `${server.url}${MESSAGING_PATH}?ticket=${ticket}`;
    expect(await attempt(url, 'https://evil.example')).toBe(403);
  });

  it('keeps call tickets and message tickets apart', async () => {
    const server = await start();
    const call = services.tickets.issue({ userId: ana.id, displayName: 'Ana', meetingId: UNKNOWN });
    expect(await attempt(`${server.url}${MESSAGING_PATH}?ticket=${call.ticket}`)).toBe(401);

    const calls = await startSignalingServer(context);
    cleanups.push(() => calls.close());
    const { ticket } = services.messageTickets.issue({ userId: ana.id });
    expect(await attempt(`${calls.wsUrl}${SIGNALING_PATH}?ticket=${ticket}`)).toBe(401);
  });

  it('works next to the call gateway on one server', async () => {
    const server = createServer(app);
    const shared = { httpServer: server, events: services.events, webOrigins: [], log: () => {} };
    const { createSignaling } = await import('../signaling/gateway.js');
    const calls = createSignaling({
      ...shared,
      tickets: services.tickets,
      authorizeJoin: async () => ({ callType: 'video' }),
      blocks: services.blocks,
      maxParticipants: { audio: 2, video: 2 },
    });
    const messaging = createMessaging({
      ...shared,
      tickets: services.messageTickets,
      canMessage: services.messageRequests.canMessage,
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(async () => {
      await Promise.all([calls.close(), messaging.close()]);
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    });
    const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const a = await connect({ url }, ana);
    a.send({ type: 'open', userId: ben.id });
    await a.next('unavailable');
    expect(await attempt(`${url}${SIGNALING_PATH}`)).toBe(401);
    expect(await attempt(`${url}/api/v1/other`)).toBe(404);
  });

  it('the newest connection replaces the older one', async () => {
    const server = await start();
    const first = await connect(server, ana);
    const second = await connect(server, ana);
    expect((await first.next('bye')).reason).toBe('replaced');
    expect(await first.closed()).toBe(CLOSE_CODES.replaced);
    second.send({ type: 'open', userId: ben.id });
    await second.next('unavailable'); // still works after the old one is gone
  });

  it('ends at its maximum age, when the server stops, and when full', async () => {
    const short = await start({ options: { maxAgeMs: 50 } });
    const old = await connect(short, ana);
    expect((await old.next('bye')).reason).toBe('expired');
    expect(await old.closed()).toBe(CLOSE_CODES.expired);

    const server = await start({ options: { maxConnections: 1 } });
    const only = await connect(server, ana);
    const { ticket } = services.messageTickets.issue({ userId: ben.id });
    expect(await attempt(`${server.url}${MESSAGING_PATH}?ticket=${ticket}`)).toBe(503);
    await server.close();
    expect((await only.next('bye')).reason).toBe('server_shutdown');
  });

  it('drops a connection that stopped answering', async () => {
    const server = await start({ options: { heartbeatIntervalMs: 40 } });
    const a = await connect(server, ana);
    a.ws.pong = () => undefined;
    (a.ws as unknown as { _autoPong: boolean })._autoPong = false;
    (a.ws as unknown as { _socket: { pause(): void } })._socket.pause();
    for (let i = 0; i < 100 && server.messaging.connectionCount() > 0; i++) await sleep(10);
    expect(server.messaging.connectionCount()).toBe(0);
    a.ws.terminate();
  });
});

describe('reaching someone', () => {
  it('tells both, with one initiator, and relays the setup both ways only between them', async () => {
    await befriend(ana, ben);
    const server = await start();
    const [a, b, c] = [
      await connect(server, ana),
      await connect(server, ben),
      await connect(server, cleo),
    ];
    a.send({ type: 'open', userId: ben.id });
    const atA = await a.next('opened');
    const atB = await b.next('opened');
    expect([atA.userId, atA.initiator]).toEqual([ben.id, true]);
    expect([atB.userId, atB.initiator]).toEqual([ana.id, false]);
    const { conversation } = atA;
    expect(atB.conversation).toBe(conversation);

    a.send({ type: 'offer', conversation, sdp: 'one' });
    expect((await b.next('offer')).sdp).toBe('one');
    b.send({ type: 'answer', conversation, sdp: 'two' });
    expect((await a.next('answer')).sdp).toBe('two');
    b.send({ type: 'ice-candidate', conversation, candidate: { candidate: 'x' } });
    await a.next('ice-candidate');

    // Someone else who learned the id can neither send into it nor close it.
    c.send({ type: 'offer', conversation, sdp: 'evil' });
    c.send({ type: 'close', conversation });
    a.send({ type: 'offer', conversation, sdp: 'still open' });
    expect((await b.next('offer')).sdp).toBe('still open');
    expect([a.received, b.received, c.received]).toEqual([[], [], []]);
  });

  it('makes one conversation when both open at once', async () => {
    await befriend(ana, ben);
    const server = await start();
    const a = await connect(server, ana);
    const b = await connect(server, ben);
    a.send({ type: 'open', userId: ben.id });
    b.send({ type: 'open', userId: ana.id });
    await sleep(200);
    const seen = [...a.received, ...b.received].filter((message) => message.type === 'opened');
    expect(new Set(seen.map((message) => message.conversation)).size).toBe(1);
    const roles = (list: MessagingServerMessage[]) =>
      new Set(list.map((message) => message.type === 'opened' && message.initiator));
    expect(roles(a.received).size).toBe(1);
    expect([...roles(a.received)][0]).not.toBe([...roles(b.received)][0]);
  });

  it('gives the same answer for every reason it can fail, and the other person hears nothing', async () => {
    const server = await start();
    const a = await connect(server, ana);
    const b = await connect(server, ben);
    const c = await connect(server, cleo);
    const tryBen = async () => {
      a.send({ type: 'open', userId: ben.id });
      return a.next('unavailable');
    };
    const same = { type: 'unavailable', userId: ben.id };

    expect(await tryBen()).toEqual(same); // never asked
    await services.messageRequests.request(ana.id, ben.id);
    expect(await tryBen()).toEqual(same); // waiting
    await services.messageRequests.decline(ben.id, ana.id);
    expect(await tryBen()).toEqual(same); // declined
    await services.messageRequests.request(ben.id, ana.id); // now accepted
    await services.blocks.block(ben.id, ana.id);
    expect(await tryBen()).toEqual(same); // Ben blocked Ana
    await services.blocks.unblock(ben.id, ana.id);
    await services.blocks.block(ana.id, ben.id);
    expect(await tryBen()).toEqual(same); // Ana blocked Ben
    await services.blocks.unblock(ana.id, ben.id);
    b.ws.close();
    await b.closed();
    await sleep(50);
    expect(await tryBen()).toEqual(same); // offline

    for (const userId of [UNKNOWN, ana.id, cleo.id]) {
      a.send({ type: 'open', userId });
      expect(await a.next('unavailable')).toEqual({ type: 'unavailable', userId });
    }
    expect(b.received.filter((message) => message.type !== 'requests-changed')).toEqual([]);
    expect(c.received).toEqual([]);
  });

  it('limits how often people can be tried, without saying so', async () => {
    const server = await start({ options: { openRateLimit: { capacity: 1, refillPerSecond: 0 } } });
    await befriend(ana, ben);
    const a = await connect(server, ana);
    const b = await connect(server, ben);
    a.send({ type: 'open', userId: cleo.id });
    await a.next('unavailable');
    a.send({ type: 'open', userId: ben.id });
    expect(await a.next('unavailable')).toEqual({ type: 'unavailable', userId: ben.id });
    expect(b.received).toEqual([]);
  });
});

describe('ending a conversation', () => {
  it('either side can close it; a new one gets a new id', async () => {
    const { a, b, conversation } = await talking();
    b.send({ type: 'close', conversation });
    expect((await a.next('closed')).conversation).toBe(conversation);
    expect((await b.next('closed')).conversation).toBe(conversation);
    b.send({ type: 'open', userId: ana.id });
    const again = await b.next('opened');
    expect(again.initiator).toBe(true);
    expect(again.conversation).not.toBe(conversation);
  });

  it('ends when one side disconnects or is replaced', async () => {
    const { server, a, b, conversation } = await talking();
    await connect(server, ben);
    expect((await a.next('closed')).conversation).toBe(conversation);
    a.send({ type: 'open', userId: ben.id });
    const second = await a.next('opened');
    expect(second.conversation).not.toBe(conversation);
    expect(b.received.some((message) => message.type === 'opened')).toBe(false);
  });

  it('a block ends it at once, looking like the other person went away', async () => {
    const { a, b, conversation } = await talking();
    await services.blocks.block(ben.id, ana.id);
    expect(await a.next('closed')).toEqual({ type: 'closed', conversation });
    expect(await b.next('closed')).toEqual({ type: 'closed', conversation });
    a.send({ type: 'offer', conversation, sdp: 'late' });
    await sleep(100);
    expect(b.received).toEqual([]);
  });

  it('a block made during the check is not missed', async () => {
    await befriend(ana, ben);
    let checks = 0;
    const server = await start({
      canMessage: async (x, y) => {
        const allowed = await services.messageRequests.canMessage(x, y);
        if (++checks === 1) await services.blocks.block(ben.id, ana.id);
        return allowed;
      },
    });
    const a = await connect(server, ana);
    const b = await connect(server, ben);
    a.send({ type: 'open', userId: ben.id });
    await a.next('unavailable');
    expect(b.received).toEqual([]);
  });
});

describe('news about requests', () => {
  it('reaches the person asked, and the one who asked when accepted, but never on a decline', async () => {
    const server = await start();
    const a = await connect(server, ana);
    const b = await connect(server, ben);
    const c = await connect(server, cleo);
    await services.messageRequests.request(ana.id, ben.id);
    await b.next('requests-changed');
    await services.messageRequests.accept(ben.id, ana.id);
    await a.next('requests-changed');

    await services.messageRequests.request(ana.id, cleo.id);
    await c.next('requests-changed');
    await services.messageRequests.decline(cleo.id, ana.id);
    await sleep(100);
    expect(a.received).toEqual([]);
  });

  it('does not reach someone who blocked the person asking', async () => {
    const server = await start();
    const b = await connect(server, ben);
    await services.blocks.block(ben.id, ana.id);
    await services.messageRequests.request(ana.id, ben.id);
    await sleep(100);
    expect(b.received).toEqual([]);
  });
});

describe('protection', () => {
  it('disconnects anyone who breaks the protocol or floods, and tells their contact', async () => {
    const { a, b } = await talking();
    a.send({ type: 'chat', text: 'secret words' });
    expect((await a.next('error')).code).toBe('invalid_message');
    expect(await a.closed()).toBe(CLOSE_CODES.policyViolation);
    await b.next('closed');

    const server = await start({ options: { rateLimit: { capacity: 2, refillPerSecond: 0 } } });
    const c = await connect(server, cleo);
    for (let i = 0; i < 3; i++) c.send({ type: 'close', conversation: UNKNOWN });
    expect((await c.next('error')).code).toBe('rate_limited');
  });

  it('closes with a generic error when the check fails, and logs no content', async () => {
    const server = await start({
      canMessage: () => Promise.reject(new Error('database secret')),
    });
    const a = await connect(server, ana);
    a.send({ type: 'open', userId: ben.id });
    expect((await a.next('error')).code).toBe('server_error');
    expect(JSON.stringify(context.logs)).not.toContain('secret');
  });

  it('never logs setup details or tickets', async () => {
    const { a, b, conversation } = await talking();
    a.send({ type: 'offer', conversation, sdp: 'private-network-details' });
    await b.next('offer');
    expect(JSON.stringify(context.logs)).not.toMatch(/private-network|ticket=/);
  });
});
