import { z } from 'zod';
import { MAX_SDP_LENGTH } from './limits.js';
import { iceCandidateSchema } from './messages.js';

// Direct messages (ADR-008). This WebSocket stays open while someone is signed in. It only helps two
// browsers connect; the messages themselves travel between the browsers.

/** Where the direct-message WebSocket is served, on the API host. */
export const MESSAGING_PATH = '/api/v1/ws/messages';

/** A connection is closed after this long, and the client opens a new one with a new ticket. */
export const MESSAGING_MAX_AGE_MS = 60 * 60 * 1000;

const id = z.uuid();
const sdp = z.string().min(1).max(MAX_SDP_LENGTH);
const setupMessages = [
  z.strictObject({ type: z.literal('offer'), conversation: id, sdp }),
  z.strictObject({ type: z.literal('answer'), conversation: id, sdp }),
  z.strictObject({
    type: z.literal('ice-candidate'),
    conversation: id,
    candidate: iceCandidateSchema,
  }),
] as const;

export const messagingClientSchema = z.discriminatedUnion('type', [
  /** Connect me to this person. Answered with `opened` or `unavailable`. */
  z.strictObject({ type: z.literal('open'), userId: id }),
  z.strictObject({ type: z.literal('close'), conversation: id }),
  ...setupMessages,
]);
export type MessagingClientMessage = z.infer<typeof messagingClientSchema>;

export const messagingServerSchema = z.discriminatedUnion('type', [
  /** Both people get this. The `initiator` makes the offer; the other one answers. */
  z.strictObject({
    type: z.literal('opened'),
    conversation: id,
    userId: id,
    initiator: z.boolean(),
  }),
  /** The person cannot be reached. The reason is never given. */
  z.strictObject({ type: z.literal('unavailable'), userId: id }),
  z.strictObject({ type: z.literal('closed'), conversation: id }),
  ...setupMessages,
  /** Something changed in the message requests or contacts: load them again. */
  z.strictObject({ type: z.literal('requests-changed') }),
  z.strictObject({
    type: z.literal('bye'),
    reason: z.enum(['replaced', 'expired', 'server_shutdown']),
  }),
  z.strictObject({
    type: z.literal('error'),
    code: z.enum(['invalid_message', 'rate_limited', 'server_error']),
  }),
]);
export type MessagingServerMessage = z.infer<typeof messagingServerSchema>;

function parseWith<S extends z.ZodType>(schema: S, text: string): z.output<S> | null {
  try {
    const result = schema.safeParse(JSON.parse(text));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export const parseMessagingClientMessage = (text: string): MessagingClientMessage | null =>
  parseWith(messagingClientSchema, text);
export const parseMessagingServerMessage = (text: string): MessagingServerMessage | null =>
  parseWith(messagingServerSchema, text);
