import { describe, expect, it } from 'vitest';
import { CHAT_MAX_LENGTH, CHAT_MAX_RAW_LENGTH } from './chat.js';
import { parseDirectMessage } from './direct.js';

const ID = '3f0e4b1c-6a52-4a67-9d5e-1f2a3b4c5d6e';

describe('parseDirectMessage', () => {
  it('accepts a message and a confirmation', () => {
    for (const message of [
      { type: 'message', id: ID, text: 'hi\nthere' },
      { type: 'received', id: ID },
      { type: 'typing' },
    ]) {
      expect(parseDirectMessage(JSON.stringify(message))).toEqual(message);
    }
  });

  it('refuses everything else', () => {
    for (const message of [
      { type: 'message', id: 'x', text: 'hi' },
      { type: 'message', id: ID, text: '' },
      { type: 'message', id: ID, text: ' padded ' },
      { type: 'message', id: ID, text: 'a'.repeat(CHAT_MAX_LENGTH + 1) },
      { type: 'message', id: ID, text: 'hi', from: ID },
      { type: 'received' },
      { type: 'typing', text: 'draft' },
    ]) {
      expect(parseDirectMessage(JSON.stringify(message))).toBeNull();
    }
    expect(parseDirectMessage(new ArrayBuffer(2))).toBeNull();
    expect(parseDirectMessage('nope')).toBeNull();
    const padded = JSON.stringify({ type: 'received', id: ID }) + ' '.repeat(CHAT_MAX_RAW_LENGTH);
    expect(parseDirectMessage(padded)).toBeNull();
  });
});
