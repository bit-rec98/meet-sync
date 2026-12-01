import {
  CHAT_CHANNEL_ID,
  CHAT_CHANNEL_LABEL,
  CHAT_MAX_LENGTH,
  CHAT_RATE,
} from '@meet-sync/signaling-protocol';
import { describe, expect, it, vi } from 'vitest';
import { PEER_A, PEER_B, PEER_C, SELF, createFakeEnvironment, peer } from '../test/callFakes';
import { MAX_CHAT_ENTRIES, createCallSession } from './callSession';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const chat = (text: string) => JSON.stringify({ type: 'chat', text });

/** A session already in a call with `others`, every chat channel open, and a controllable clock. */
async function inCall(others = [peer(PEER_A, 'Ana'), peer(PEER_B, 'Ben')]) {
  const environment = createFakeEnvironment();
  const time = { now: 1_000_000 };
  const session = createCallSession({
    environment,
    api: {
      requestTicket: vi.fn(async () => ({ ticket: 'ticket-1' })),
      iceServers: vi.fn(async () => []),
    },
    meetingId: 'meeting-1',
    now: () => time.now,
  });
  await session.start('video');
  environment.channel.emit({ type: 'joined', selfId: SELF, peers: others });
  await flush();
  for (const connection of environment.connections) connection.chat.open();
  const connectionTo = (index: number) => {
    const connection = environment.connections[index];
    if (!connection) throw new Error(`No connection ${index}`);
    return connection;
  };
  return { environment, session, time, connectionTo };
}

describe('the chat channel', () => {
  it('is created on every connection, negotiated with the agreed id, before the offer', async () => {
    const { environment } = await inCall();
    for (const connection of environment.connections) {
      expect(connection.dataChannels).toHaveLength(1);
      expect(connection.chat.label).toBe(CHAT_CHANNEL_LABEL);
      expect(connection.chat.options).toEqual({
        negotiated: true,
        id: CHAT_CHANNEL_ID,
        ordered: true,
      });
      expect(connection.steps.indexOf('createDataChannel')).toBeLessThan(
        connection.steps.indexOf('createOffer'),
      );
    }
  });

  it('is created before the remote offer is applied, on connections the other person starts', async () => {
    const { environment } = await inCall([]);
    environment.channel.emit({ type: 'peer-joined', peer: peer(PEER_C, 'Cleo') });
    environment.channel.emit({ type: 'offer', from: PEER_C, sdp: 'their-offer' });
    await flush();
    const connection = environment.connections[0]!;
    expect(connection.steps.indexOf('createDataChannel')).toBeLessThan(
      connection.steps.indexOf('setRemoteDescription'),
    );
  });

  it('is closed when the person leaves, and when the call ends', async () => {
    const { environment, session, connectionTo } = await inCall();
    environment.channel.emit({ type: 'peer-left', peerId: PEER_A });
    expect(connectionTo(0).chat.closed).toBe(true);
    expect(connectionTo(1).chat.closed).toBe(false);
    session.leave();
    expect(connectionTo(1).chat.closed).toBe(true);
  });
});

describe('sending', () => {
  it('sends the trimmed text to everyone, end-to-end, and shows it as yours', async () => {
    const { session, connectionTo } = await inCall();
    expect(session.sendChat('  hello all  ')).toBe('sent');
    expect(connectionTo(0).chat.sent).toEqual([chat('hello all')]);
    expect(connectionTo(1).chat.sent).toEqual([chat('hello all')]);
    expect(session.getState().chat).toEqual([
      { id: 1, author: '', self: true, text: 'hello all', at: new Date(1_000_000), missedBy: [] },
    ]);
  });

  it('says who did not get it when their channel is not open', async () => {
    const { session, connectionTo } = await inCall();
    connectionTo(1).chat.readyState = 'connecting';
    session.sendChat('hi');
    expect(connectionTo(1).chat.sent).toEqual([]);
    expect(session.getState().chat[0]?.missedBy).toEqual(['Ben']);
  });

  it('counts a send that fails as not delivered', async () => {
    const { session, connectionTo } = await inCall();
    connectionTo(0).chat.failSend = true;
    session.sendChat('hi');
    expect(session.getState().chat[0]?.missedBy).toEqual(['Ana']);
  });

  it('refuses empty, too long, or control-character texts', async () => {
    const { session, connectionTo } = await inCall();
    for (const text of ['', '   ', 'a'.repeat(CHAT_MAX_LENGTH + 1), 'a\u0000b']) {
      expect(session.sendChat(text), JSON.stringify(text).slice(0, 20)).toBe('invalid');
    }
    expect(connectionTo(0).chat.sent).toEqual([]);
    expect(session.getState().chat).toEqual([]);
  });

  it('holds the sender to the same rate the receivers apply', async () => {
    const { session, time, connectionTo } = await inCall();
    for (let i = 0; i < CHAT_RATE.burst; i++) expect(session.sendChat(`m${i}`)).toBe('sent');
    expect(session.sendChat('one too many')).toBe('too_fast');
    expect(connectionTo(0).chat.sent).toHaveLength(CHAT_RATE.burst);
    time.now += CHAT_RATE.refillMs;
    expect(session.sendChat('later')).toBe('sent');
  });

  it('works when nobody else is in the call yet', async () => {
    const { session } = await inCall([]);
    expect(session.sendChat('anyone?')).toBe('sent');
    expect(session.getState().chat[0]?.missedBy).toEqual([]);
  });

  it('is not possible outside a call', async () => {
    const { session } = await inCall();
    session.leave();
    expect(session.sendChat('hi')).toBe('not_in_call');
  });
});

describe('receiving', () => {
  it('shows a message with the name of the person whose connection it came on', async () => {
    const { session, connectionTo, time } = await inCall();
    time.now += 5000;
    connectionTo(1).chat.receive(chat('hello from Ben'));
    expect(session.getState().chat).toEqual([
      {
        id: 1,
        author: 'Ben',
        self: false,
        text: 'hello from Ben',
        at: new Date(1_005_000),
        missedBy: [],
      },
    ]);
  });

  it('cannot be made to show a different sender', async () => {
    const { session, connectionTo } = await inCall();
    connectionTo(0).chat.receive(JSON.stringify({ type: 'chat', text: 'hi', from: 'Ben' }));
    connectionTo(0).chat.receive(JSON.stringify({ type: 'chat', text: 'hi', author: 'Ben' }));
    expect(session.getState().chat).toEqual([]);
  });

  it('drops anything that is not exactly a valid chat message', async () => {
    const { session, connectionTo } = await inCall();
    for (const data of [
      'not json',
      '{}',
      chat(''),
      chat('  padded  '),
      chat('a'.repeat(CHAT_MAX_LENGTH + 1)),
      new ArrayBuffer(8),
    ]) {
      connectionTo(0).chat.receive(data);
    }
    expect(session.getState().chat).toEqual([]);
  });

  it('drops messages that arrive faster than the agreed rate, per sender', async () => {
    const { session, connectionTo, time } = await inCall();
    for (let i = 0; i < CHAT_RATE.burst + 3; i++) connectionTo(0).chat.receive(chat(`flood ${i}`));
    connectionTo(1).chat.receive(chat('Ben is not affected'));
    const texts = session.getState().chat.map((entry) => entry.text);
    expect(texts.filter((text) => text.startsWith('flood'))).toHaveLength(CHAT_RATE.burst);
    expect(texts).toContain('Ben is not affected');

    time.now += CHAT_RATE.refillMs;
    connectionTo(0).chat.receive(chat('after waiting'));
    expect(session.getState().chat.at(-1)?.text).toBe('after waiting');
  });

  it('ignores messages from a connection that has been closed', async () => {
    const { environment, session, connectionTo } = await inCall();
    const ana = connectionTo(0).chat;
    const handler = ana.onmessage;
    environment.channel.emit({ type: 'peer-left', peerId: PEER_A });
    handler?.({ data: chat('late') });
    expect(session.getState().chat).toEqual([]);
  });

  it('keeps the messages of someone who left', async () => {
    const { environment, session, connectionTo } = await inCall();
    connectionTo(0).chat.receive(chat('bye'));
    environment.channel.emit({ type: 'peer-left', peerId: PEER_A });
    expect(session.getState().chat.map((entry) => entry.author)).toEqual(['Ana']);
  });
});

describe('memory', () => {
  it('keeps only the latest messages', async () => {
    const { session, time } = await inCall([]);
    for (let i = 0; i < MAX_CHAT_ENTRIES + 10; i++) {
      time.now += CHAT_RATE.refillMs;
      session.sendChat(`m${i}`);
    }
    const kept = session.getState().chat;
    expect(kept).toHaveLength(MAX_CHAT_ENTRIES);
    expect(kept[0]?.text).toBe('m10');
  });

  it('forgets the whole chat when the call ends', async () => {
    const { session, connectionTo } = await inCall();
    session.sendChat('hi');
    connectionTo(0).chat.receive(chat('hello'));
    session.leave();
    expect(session.getState().chat).toEqual([]);
  });
});
