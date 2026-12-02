import { z } from 'zod';
import { CHAT_MAX_RAW_LENGTH, normalizeChatText } from './chat.js';

// What two browsers send each other on the direct-message data channel (ADR-008). Not seen by the server.

export const DIRECT_CHANNEL_LABEL = 'direct';
export const DIRECT_CHANNEL_ID = 0;

const directSchema = z.discriminatedUnion('type', [
  /** `id` lets the receiver confirm it, and recognize it if it is sent again. */
  z.strictObject({
    type: z.literal('message'),
    id: z.uuid(),
    text: z.string().refine((text) => normalizeChatText(text) === text),
  }),
  z.strictObject({ type: z.literal('received'), id: z.uuid() }),
  /** The sender is writing. Carries no text. */
  z.strictObject({ type: z.literal('typing') }),
]);
export type DirectMessage = z.infer<typeof directSchema>;

/** What a browser accepts from the other one. Anything else is null. */
export function parseDirectMessage(data: unknown): DirectMessage | null {
  if (typeof data !== 'string' || data.length > CHAT_MAX_RAW_LENGTH) return null;
  try {
    const result = directSchema.safeParse(JSON.parse(data));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
