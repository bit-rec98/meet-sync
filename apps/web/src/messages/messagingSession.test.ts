import { CHAT_RATE, type MessagingClientMessage } from '@meet-sync/signaling-protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/errors';
import { FakePeerConnection } from '../test/callFakes';
import {
  DELIVERY_TIMEOUT_MS,
  IDLE_MS,
  MAX_ENTRIES,
  TYPING_EVERY_MS,
  TYPING_SHOWN_MS,
  createMessagingSession,
} from './messagingSession';
import type { MessagingChannel } from './types';

const BEN = '8a1d2c3e-4b5f-4a6b-8c7d-9e0f1a2b3c4d';
const CLEO = 'c0ffee00-1111-4222-8333-444455556666';
const TALK = '3f0e4b1c-6a52-4a67-9d5e-1f2a3b4c5d6e';
const TALK2 = 'a1b2c3d4-0000-4000-8000-000000000002';
const MSG = 'a1b2c3d4-0000-4000-8000-000000000001';

type FakeSocket = MessagingChannel & { sent: MessagingClientMessage[]; closed: boolean };

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const settle = () => vi.advanceTimersByTimeAsync(0);

function setup() {
  const sockets: FakeSocket[] = [];
  const connections: FakePeerConnection[] = [];
  const api = {
    requestTicket: vi.fn(async () => ({ ticket: 't' })),
    iceServers: vi.fn(async () => [{ urls: ['stun:x'] }]),
  };
  const onRequestsChanged = vi.fn();
  const session = createMessagingSession({
    api,
    onRequestsChanged,
    environment: {
      async openSocket() {
        const socket: FakeSocket = {
          sent: [],
          closed: false,
          send: (message) => void socket.sent.push(message),
          close: () => void (socket.closed = true),
          onMessage: null,
          onClose: null,
        };
        sockets.push(socket);
        return socket;
      },
      createPeerConnection(configuration) {
        const pc = new FakePeerConnection(configuration, connections.length);
        connections.push(pc);
        return pc;
      },
    },
  });
  return {
    api,
    session,
    sockets,
    connections,
    onRequestsChanged,
    socket: () => sockets.at(-1)!,
    pc: () => connections.at(-1)!,
    entries: (user = BEN) => session.getState().conversations[user] ?? [],
    statuses: (user = BEN) =>
      (session.getState().conversations[user] ?? []).map((entry) => entry.status),
  };
}

async function online() {
  const context = setup();
  const stop = context.session.start();
  await settle();
  return { ...context, stop };
}

/** Connected to Ben, with the channel open. */
async function linked(initiator = true) {
  const context = await online();
  context.socket().onMessage?.({ type: 'opened', conversation: TALK, userId: BEN, initiator });
  await settle();
  context.pc().chat.open();
  return context;
}
const incoming = (text: string, id = MSG) => JSON.stringify({ type: 'message', id, text });
const sentOn = (pc: FakePeerConnection) =>
  pc.chat.sent.map((data) => JSON.parse(data) as { type: string; id: string; text?: string });

describe('the connection to the server', () => {
  it('opens with a ticket and refreshes the requests', async () => {
    const { session, onRequestsChanged } = await online();
    expect(session.getState().connection).toBe('online');
    expect(onRequestsChanged).toHaveBeenCalledTimes(1);
  });

  it('tries again later and later after losing it, and starts over once connected', async () => {
    const { session, sockets, api } = await online();
    sockets[0]!.onClose?.({ code: 1006 });
    expect(session.getState().connection).toBe('connecting');
    api.requestTicket.mockRejectedValueOnce(new ApiError({ status: 0, code: 'network_error' }));
    await vi.advanceTimersByTimeAsync(999);
    expect(api.requestTicket).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(api.requestTicket).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(api.requestTicket).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(session.getState().connection).toBe('online');
    sockets.at(-1)!.onClose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(session.getState().connection).toBe('online');
  });

  it('gets a new one at once when it expires', async () => {
    const { session, sockets, socket } = await online();
    socket().onMessage?.({ type: 'bye', reason: 'expired' });
    await settle();
    expect(sockets).toHaveLength(2);
    expect(session.getState().connection).toBe('online');
  });

  it.each(['bye', 'close code'])('stays quiet when another tab takes over (%s)', async (how) => {
    const { session, sockets, socket } = await online();
    if (how === 'bye') socket().onMessage?.({ type: 'bye', reason: 'replaced' });
    else socket().onClose?.({ code: 4001 });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(session.getState().connection).toBe('elsewhere');
    expect(sockets).toHaveLength(1);
    session.useHere();
    await settle();
    expect(session.getState().connection).toBe('online');
  });

  it('stops trying when signed out', async () => {
    const context = setup();
    context.api.requestTicket.mockRejectedValue(
      new ApiError({ status: 401, code: 'unauthorized' }),
    );
    context.session.start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(context.api.requestTicket).toHaveBeenCalledTimes(1);
  });

  it('closes everything and forgets the messages when stopped', async () => {
    const { session, socket, pc, stop } = await linked();
    session.send(BEN, 'hi');
    stop();
    await settle();
    expect([socket().closed, pc().closed, pc().chat.closed]).toEqual([true, true, true]);
    expect(session.getState().conversations).toEqual({});
  });

  it('survives being stopped and started again at once (React development mode)', async () => {
    const { session, sockets, stop } = await online();
    stop();
    session.start();
    await settle();
    expect([sockets.length, sockets[0]!.closed]).toEqual([1, false]);
  });

  it('closes a socket that opens after it was stopped', async () => {
    const context = setup();
    const stop = context.session.start();
    stop();
    await vi.advanceTimersByTimeAsync(1);
    expect(context.sockets.every((socket) => socket.closed)).toBe(true);
  });
});

describe('setting up a direct connection', () => {
  it('the initiator makes the channel, then offers, and applies the answer', async () => {
    const { socket, pc } = await linked(true);
    expect(pc().steps.slice(0, 2)).toEqual(['createDataChannel', 'createOffer']);
    expect(pc().chat.options).toEqual({ negotiated: true, id: 0, ordered: true });
    expect(socket().sent).toEqual([
      { type: 'offer', conversation: TALK, sdp: 'offer-from-connection-0' },
    ]);
    socket().onMessage?.({ type: 'answer', conversation: TALK, sdp: 'theirs' });
    await settle();
    expect(pc().remoteDescription?.sdp).toBe('theirs');
  });

  it('the other side answers, even when the offer arrives before it is ready', async () => {
    const { socket, pc } = await online();
    socket().onMessage?.({ type: 'opened', conversation: TALK, userId: BEN, initiator: false });
    socket().onMessage?.({
      type: 'ice-candidate',
      conversation: TALK,
      candidate: { candidate: 'early' },
    });
    socket().onMessage?.({ type: 'offer', conversation: TALK, sdp: 'theirs' });
    await settle();
    expect(socket().sent).toEqual([
      { type: 'answer', conversation: TALK, sdp: 'answer-from-connection-0' },
    ]);
    expect(pc().addedCandidates).toEqual([{ candidate: 'early' }]);
    pc().emitLocalCandidate({ candidate: 'mine', sdpMid: '0' });
    expect(socket().sent.at(-1)).toEqual({
      type: 'ice-candidate',
      conversation: TALK,
      candidate: { candidate: 'mine', sdpMid: '0' },
    });
  });

  it('ignores a repeated "opened" and replaces an old conversation', async () => {
    const { socket, connections } = await linked();
    socket().onMessage?.({ type: 'opened', conversation: TALK, userId: BEN, initiator: true });
    await settle();
    expect(connections).toHaveLength(1);
    socket().onMessage?.({ type: 'opened', conversation: TALK2, userId: BEN, initiator: true });
    await settle();
    expect(connections).toHaveLength(2);
    expect(connections[0]!.closed).toBe(true);
  });

  it('gives up when it fails, telling the server', async () => {
    const { session, socket, pc, statuses } = await linked();
    session.send(BEN, 'hi');
    pc().setConnectionState('failed');
    expect(pc().closed).toBe(true);
    expect(socket().sent.at(-1)).toEqual({ type: 'close', conversation: TALK });
    expect(statuses()).toEqual(['failed']);
  });

  it('gives up when the connection details cannot be loaded', async () => {
    const { api, session, socket, statuses } = await online();
    api.iceServers.mockRejectedValueOnce(new Error('x'));
    session.send(BEN, 'hi');
    socket().onMessage?.({ type: 'opened', conversation: TALK, userId: BEN, initiator: true });
    await settle();
    expect(statuses()).toEqual(['failed']);
  });

  it('closes after five quiet minutes, counted from the last message', async () => {
    const { pc, socket } = await linked();
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
    pc().chat.receive(incoming('hello'));
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
    expect(pc().closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(pc().closed).toBe(true);
    expect(socket().sent.at(-1)).toEqual({ type: 'close', conversation: TALK });
  });
});

describe('sending', () => {
  it('asks to reach the person, then sends when the channel opens, until confirmed', async () => {
    const { session, socket, pc, statuses, entries } = await online();
    expect(session.send(BEN, '  hi  ')).toBe('sent');
    session.send(BEN, 'second');
    expect(socket().sent[0]).toEqual({ type: 'open', userId: BEN });
    socket().onMessage?.({ type: 'opened', conversation: TALK, userId: BEN, initiator: true });
    await settle();
    pc().chat.open();
    expect(sentOn(pc()).map((message) => message.text)).toEqual(['hi', 'second']);
    expect(statuses()).toEqual(['sending', 'sending']);
    pc().chat.receive(JSON.stringify({ type: 'received', id: entries()[0]!.id }));
    expect(statuses()).toEqual(['delivered', 'sending']);
  });

  it('never sends message text to the server', async () => {
    const { session, socket, pc } = await linked();
    session.send(BEN, 'top secret');
    expect(sentOn(pc())).toHaveLength(1);
    expect(JSON.stringify(socket().sent)).not.toContain('top secret');
  });

  it('is not delivered without a confirmation in 15 seconds, or when unavailable or closed', async () => {
    const slow = await linked();
    slow.session.send(BEN, 'hi');
    await vi.advanceTimersByTimeAsync(DELIVERY_TIMEOUT_MS - 1);
    expect(slow.statuses()).toEqual(['sending']);
    await vi.advanceTimersByTimeAsync(1);
    expect(slow.statuses()).toEqual(['failed']);

    const away = await online();
    away.session.send(BEN, 'hi');
    away.session.send(CLEO, 'hi');
    away.socket().onMessage?.({ type: 'unavailable', userId: BEN });
    expect([away.statuses(), away.statuses(CLEO)]).toEqual([['failed'], ['sending']]);

    const closed = await linked();
    closed.session.send(BEN, 'hi');
    closed.socket().onMessage?.({ type: 'closed', conversation: TALK });
    expect(closed.statuses()).toEqual(['failed']);
    expect(closed.pc().closed).toBe(true);
  });

  it('fails at once while not connected, and when the connection is lost', async () => {
    const { session, socket, statuses } = await linked();
    session.send(BEN, 'one');
    socket().onClose?.({ code: 1006 });
    session.send(BEN, 'two');
    expect(statuses()).toEqual(['failed', 'failed']);
  });

  it('does not send a failed message later by itself', async () => {
    const { session, socket, pc } = await online();
    session.send(BEN, 'old');
    socket().onMessage?.({ type: 'unavailable', userId: BEN });
    socket().onMessage?.({ type: 'opened', conversation: TALK, userId: BEN, initiator: false });
    await settle();
    pc().chat.open();
    expect(sentOn(pc())).toEqual([]);
  });

  it('can be tried again with the same id, and a late confirmation still counts', async () => {
    const { session, pc, entries, statuses } = await linked();
    session.send(BEN, 'hi');
    const { id } = entries()[0]!;
    await vi.advanceTimersByTimeAsync(DELIVERY_TIMEOUT_MS);
    session.resend(BEN, id);
    expect(sentOn(pc()).map((message) => message.id)).toEqual([id, id]);
    expect(statuses()).toEqual(['sending']);
    await vi.advanceTimersByTimeAsync(DELIVERY_TIMEOUT_MS);
    pc().chat.receive(JSON.stringify({ type: 'received', id }));
    expect(statuses()).toEqual(['delivered']);
    session.resend(BEN, id);
    expect(sentOn(pc())).toHaveLength(2);
  });

  it('refuses invalid text and going too fast', async () => {
    const { session } = await linked();
    expect(session.send(BEN, '   ')).toBe('invalid');
    for (let i = 0; i < CHAT_RATE.burst; i++) expect(session.send(BEN, 'x')).toBe('sent');
    expect(session.send(BEN, 'x')).toBe('too_fast');
    expect(session.send(CLEO, 'x')).toBe('sent');
  });
});

describe('receiving', () => {
  it('shows the message under the person the connection belongs to, and confirms it', async () => {
    const { pc, entries } = await linked();
    pc().chat.receive(incoming('hello'));
    expect(entries()[0]).toMatchObject({ self: false, text: 'hello' });
    expect(sentOn(pc())).toEqual([{ type: 'received', id: MSG }]);
  });

  it('shows a repeated message once, and confirms it again', async () => {
    const { pc, entries } = await linked();
    pc().chat.receive(incoming('hello'));
    pc().chat.receive(incoming('hello'));
    expect(entries()).toHaveLength(1);
    expect(sentOn(pc())).toHaveLength(2);
  });

  it('drops what is not valid or too fast, without confirming', async () => {
    const { pc, entries } = await linked();
    for (const data of ['x', incoming(''), incoming('hi', 'not-an-id'), new ArrayBuffer(1)]) {
      pc().chat.receive(data);
    }
    expect(entries()).toEqual([]);
    for (let i = 0; i < CHAT_RATE.burst + 3; i++) {
      pc().chat.receive(incoming(`m${i}`, crypto.randomUUID()));
    }
    expect(entries()).toHaveLength(CHAT_RATE.burst);
    expect(sentOn(pc())).toHaveLength(CHAT_RATE.burst);
  });

  it('cannot confirm a message for someone else, or turn their own into mine', async () => {
    const { session, pc, socket, statuses, entries } = await linked();
    session.send(CLEO, 'to Cleo');
    pc().chat.receive(JSON.stringify({ type: 'received', id: entries(CLEO)[0]!.id }));
    expect(statuses(CLEO)).toEqual(['sending']);
    expect(socket().sent.at(-1)).toEqual({ type: 'open', userId: CLEO });
  });

  it('hears nothing after the conversation was closed', async () => {
    const { pc, socket, entries } = await linked();
    const handler = pc().chat.onmessage;
    socket().onMessage?.({ type: 'closed', conversation: TALK });
    handler?.({ data: incoming('late') });
    expect(entries()).toEqual([]);
  });

  it('counts unread messages except in the conversation on screen', async () => {
    const { session, pc } = await linked();
    pc().chat.receive(incoming('one'));
    expect(session.getState().unread).toEqual({ [BEN]: 1 });
    session.setActive(BEN);
    expect(session.getState().unread).toEqual({});
    pc().chat.receive(incoming('two', crypto.randomUUID()));
    expect(session.getState().unread).toEqual({});
    session.setActive(null);
    pc().chat.receive(incoming('three', crypto.randomUUID()));
    expect(session.getState().unread).toEqual({ [BEN]: 1 });
  });

  it('keeps only the latest messages', async () => {
    const { pc, entries } = await linked();
    for (let i = 0; i < MAX_ENTRIES + 5; i++) {
      await vi.advanceTimersByTimeAsync(CHAT_RATE.refillMs);
      pc().chat.receive(incoming(`m${i}`, crypto.randomUUID()));
    }
    expect([entries().length, entries()[0]!.text]).toEqual([MAX_ENTRIES, 'm5']);
  });
});

describe('the writing indicator', () => {
  const typing = JSON.stringify({ type: 'typing' });

  it('is sent at most every three seconds, and again right after a message', async () => {
    const { session, pc } = await linked();
    const count = () => sentOn(pc()).filter((message) => message.type === 'typing').length;
    session.typing(BEN);
    session.typing(BEN);
    await vi.advanceTimersByTimeAsync(TYPING_EVERY_MS - 1);
    session.typing(BEN);
    expect(count()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    session.typing(BEN);
    expect(count()).toBe(2);
    session.send(BEN, 'hi');
    session.typing(BEN);
    expect(count()).toBe(3);
  });

  it('never opens a connection, keeps one open, or reaches the server', async () => {
    const apart = await online();
    apart.session.typing(BEN);
    expect(apart.socket().sent).toEqual([]);

    const { session, pc, socket } = await linked();
    const before = socket().sent.length;
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
    session.typing(BEN);
    pc().chat.receive(typing);
    expect(socket().sent).toHaveLength(before);
    await vi.advanceTimersByTimeAsync(1);
    expect(pc().closed).toBe(true);
  });

  it('is shown until it goes quiet, a message arrives, or the connection ends', async () => {
    const { session, pc, socket, entries } = await linked();
    const shown = () => session.getState().typing;
    pc().chat.receive(typing);
    await vi.advanceTimersByTimeAsync(TYPING_SHOWN_MS - 1);
    pc().chat.receive(typing);
    await vi.advanceTimersByTimeAsync(TYPING_SHOWN_MS - 1);
    expect(shown()).toEqual({ [BEN]: true });
    await vi.advanceTimersByTimeAsync(1);
    expect(shown()).toEqual({});

    pc().chat.receive(typing);
    pc().chat.receive(incoming('here'));
    expect(shown()).toEqual({});
    expect(entries()).toHaveLength(1);

    pc().chat.receive(typing);
    socket().onMessage?.({ type: 'closed', conversation: TALK });
    expect(shown()).toEqual({});
  });
});
