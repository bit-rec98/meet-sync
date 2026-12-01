import { z } from 'zod';

// Chat in a call does not go through the server. Each pair of participants opens a data channel on the
// WebRTC connection they already have, so the text is protected like the media (end-to-end). Both ends
// create the channel themselves with the same agreed identifier ("negotiated"), before the offer or the
// answer is made, so there is no handshake to wait for. See ADR-008.

/** Label of the data channel that carries chat. */
export const CHAT_CHANNEL_LABEL = 'chat';

/** Both ends create the channel with this identifier, which is why nothing has to be announced. */
export const CHAT_CHANNEL_ID = 0;

/** Longest message, in characters, after trimming. */
export const CHAT_MAX_LENGTH = 2000;

/**
 * Longest text a receiver will even try to parse. A message of CHAT_MAX_LENGTH characters is at most a
 * few times that once written as JSON (escapes), so anything bigger is refused before parsing.
 */
export const CHAT_MAX_RAW_LENGTH = 16 * 1024;

/**
 * How fast one person may send: a burst of CHAT_RATE.burst messages, then one more every
 * CHAT_RATE.refillMs. Senders hold themselves to it and receivers drop what exceeds it, so an honest
 * sender is never dropped.
 */
export const CHAT_RATE = { burst: 5, refillMs: 1000 } as const;

// Control characters are refused, except the line break, which is kept as typed.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/;

/**
 * The text that is ready to be sent: the ends are trimmed, and a text that is empty, too long, or has
 * control characters other than line breaks is refused (null). Receivers apply the same rule, so the
 * two sides cannot disagree about what a valid message is.
 */
export function normalizeChatText(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === '' || trimmed.length > CHAT_MAX_LENGTH) return null;
  if (CONTROL_CHARACTERS.test(trimmed)) return null;
  return trimmed;
}

/** A message on the chat channel. It names no sender: the sender is whoever owns the channel. */
export const chatMessageSchema = z.strictObject({
  type: z.literal('chat'),
  text: z.string().refine((text) => normalizeChatText(text) === text),
});

export type ChatMessage = z.infer<typeof chatMessageSchema>;

/** The text to put on the channel, or null if the text is not a valid message. */
export function encodeChatMessage(text: string): string | null {
  const normalized = normalizeChatText(text);
  if (normalized === null) return null;
  const message: ChatMessage = { type: 'chat', text: normalized };
  return JSON.stringify(message);
}

/** What a receiver accepts: a string, not too large, valid JSON, exactly a chat message. Otherwise null. */
export function parseChatMessage(data: unknown): ChatMessage | null {
  if (typeof data !== 'string' || data.length > CHAT_MAX_RAW_LENGTH) return null;
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  const result = chatMessageSchema.safeParse(value);
  return result.success ? result.data : null;
}
