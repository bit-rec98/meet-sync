import type { ApiClient } from './client';
import { ApiError } from './errors';

export type MessagePerson = { id: string; displayName: string };
export type IncomingRequest = MessagePerson & { requestedAt: string; sharedMeetings: string[] };
export type OutgoingRequest = MessagePerson & { requestedAt: string };
export type MessageRequests = {
  incoming: IncomingRequest[];
  outgoing: OutgoingRequest[];
  contacts: MessagePerson[];
};

const malformed = (): ApiError => new ApiError({ status: 200, code: 'unknown_error' });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function text(value: unknown): string {
  if (typeof value !== 'string') throw malformed();
  return value;
}
function list<T>(value: unknown, parse: (item: Record<string, unknown>) => T): T[] {
  if (!Array.isArray(value)) throw malformed();
  return value.map((item: unknown) => {
    if (!isRecord(item)) throw malformed();
    return parse(item);
  });
}
const person = (item: Record<string, unknown>): MessagePerson => ({
  id: text(item['id']),
  displayName: text(item['displayName']),
});

export type MessagesApi = ReturnType<typeof createMessagesApi>;

/** Message requests and contacts (ADR-008). Message text never goes through the API. */
export function createMessagesApi(client: ApiClient) {
  const path = (userId: string) => `/message-requests/${encodeURIComponent(userId)}`;
  return {
    async list(): Promise<MessageRequests> {
      const answer = await client.request<unknown>('GET', '/message-requests');
      if (!isRecord(answer)) throw malformed();
      return {
        incoming: list(answer['incoming'], (item) => ({
          ...person(item),
          requestedAt: text(item['requestedAt']),
          sharedMeetings: Array.isArray(item['sharedMeetings'])
            ? item['sharedMeetings'].map(text)
            : [],
        })),
        outgoing: list(answer['outgoing'], (item) => ({
          ...person(item),
          requestedAt: text(item['requestedAt']),
        })),
        contacts: list(answer['contacts'], person),
      };
    },
    async ask(userId: string): Promise<void> {
      await client.request<unknown>('PUT', path(userId));
    },
    async accept(userId: string): Promise<void> {
      await client.request<unknown>('POST', `${path(userId)}/accept`);
    },
    async decline(userId: string): Promise<void> {
      await client.request<unknown>('POST', `${path(userId)}/decline`);
    },
    async requestTicket(): Promise<{ ticket: string }> {
      const answer = await client.request<unknown>('POST', '/message-tickets');
      if (!isRecord(answer)) throw malformed();
      return { ticket: text(answer['ticket']) };
    },
  };
}
