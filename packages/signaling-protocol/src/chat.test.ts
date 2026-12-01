import { describe, expect, it } from 'vitest';
import {
  CHAT_MAX_LENGTH,
  CHAT_MAX_RAW_LENGTH,
  encodeChatMessage,
  normalizeChatText,
  parseChatMessage,
} from './chat.js';

describe('normalizeChatText', () => {
  it('trims the ends and keeps line breaks inside', () => {
    expect(normalizeChatText('  hello\nthere  ')).toBe('hello\nthere');
  });

  it('refuses empty and blank texts', () => {
    for (const text of ['', '   ', '\n\n'])
      expect(normalizeChatText(text), JSON.stringify(text)).toBeNull();
  });

  it('accepts exactly the maximum length and refuses one more', () => {
    expect(normalizeChatText('a'.repeat(CHAT_MAX_LENGTH))).toHaveLength(CHAT_MAX_LENGTH);
    expect(normalizeChatText('a'.repeat(CHAT_MAX_LENGTH + 1))).toBeNull();
    expect(normalizeChatText(`  ${'a'.repeat(CHAT_MAX_LENGTH)}  `)).toHaveLength(CHAT_MAX_LENGTH);
  });

  it('refuses control characters other than the line break', () => {
    for (const text of ['a\u0000b', 'a\tb', 'a\rb', 'a\u001bb', 'a\u007fb', 'a\u0085b']) {
      expect(normalizeChatText(text), JSON.stringify(text)).toBeNull();
    }
  });

  it('accepts any language and emoji', () => {
    expect(normalizeChatText('¡Hola, señor! 你好 👋')).toBe('¡Hola, señor! 你好 👋');
  });
});

describe('encodeChatMessage and parseChatMessage', () => {
  it('round-trip a message', () => {
    const encoded = encodeChatMessage('  hi  ');
    expect(encoded).toBe('{"type":"chat","text":"hi"}');
    expect(parseChatMessage(encoded)).toEqual({ type: 'chat', text: 'hi' });
  });

  it('encode nothing for an invalid text', () => {
    expect(encodeChatMessage('   ')).toBeNull();
  });

  it('refuse anything that is not exactly a chat message', () => {
    const invalid: unknown[] = [
      new ArrayBuffer(4),
      42,
      null,
      'not json',
      '{}',
      '{"type":"chat"}',
      '{"type":"chat","text":""}',
      '{"type":"chat","text":"  padded  "}',
      '{"type":"chat","text":"a\\u0000b"}',
      `{"type":"chat","text":"${'a'.repeat(CHAT_MAX_LENGTH + 1)}"}`,
      '{"type":"chat","text":"hi","from":"someone"}',
      '{"type":"other","text":"hi"}',
      '["chat","hi"]',
    ];
    for (const data of invalid)
      expect(parseChatMessage(data), String(data).slice(0, 60)).toBeNull();
  });

  it('refuse oversized data before parsing it', () => {
    expect(parseChatMessage(' '.repeat(CHAT_MAX_RAW_LENGTH + 1))).toBeNull();
  });
});
