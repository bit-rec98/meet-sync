import { describe, expect, it } from 'vitest';
import { parseMessagingClientMessage, parseMessagingServerMessage } from './messaging.js';

const ID = '3f0e4b1c-6a52-4a67-9d5e-1f2a3b4c5d6e';
const setup = [
  { type: 'offer', conversation: ID, sdp: 'v=0' },
  { type: 'answer', conversation: ID, sdp: 'v=0' },
  { type: 'ice-candidate', conversation: ID, candidate: { candidate: 'x' } },
];

describe('direct-message connection messages', () => {
  it('accepts what the client may send', () => {
    for (const message of [
      { type: 'open', userId: ID },
      { type: 'close', conversation: ID },
      ...setup,
    ]) {
      expect(parseMessagingClientMessage(JSON.stringify(message))).toEqual(message);
    }
  });

  it('accepts what the server may send', () => {
    for (const message of [
      { type: 'opened', conversation: ID, userId: ID, initiator: true },
      { type: 'unavailable', userId: ID },
      { type: 'closed', conversation: ID },
      ...setup,
      { type: 'requests-changed' },
      { type: 'bye', reason: 'replaced' },
      { type: 'error', code: 'server_error' },
    ]) {
      expect(parseMessagingServerMessage(JSON.stringify(message))).toEqual(message);
    }
  });

  it('has no place for message text, a sender, or a reason for being unavailable', () => {
    for (const message of [
      { type: 'chat', text: 'hi' },
      { type: 'open', userId: ID, text: 'hi' },
      { ...setup[0], from: ID },
      { type: 'open', userId: 'nope' },
    ]) {
      expect(parseMessagingClientMessage(JSON.stringify(message))).toBeNull();
    }
    expect(
      parseMessagingServerMessage(
        JSON.stringify({ type: 'unavailable', userId: ID, reason: 'blocked' }),
      ),
    ).toBeNull();
    expect(parseMessagingClientMessage('not json')).toBeNull();
  });
});
