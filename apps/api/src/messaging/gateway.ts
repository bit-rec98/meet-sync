import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  CLOSE_CODES,
  MAX_MESSAGE_BYTES,
  MESSAGING_MAX_AGE_MS,
  MESSAGING_PATH,
  parseMessagingClientMessage,
  type MessagingClientMessage,
  type MessagingServerMessage,
} from '@meet-sync/signaling-protocol';
import { WebSocket, WebSocketServer } from 'ws';
import type { Logger } from '../http/logger.js';
import type { MeetingEvents } from '../meetingEvents.js';
import type { TicketStore } from '../signaling/tickets.js';
import { createTokenBucket } from '../signaling/tokenBucket.js';

export type MessagingOptions = {
  heartbeatIntervalMs: number;
  maxAgeMs: number;
  maxConnections: number;
  rateLimit: { capacity: number; refillPerSecond: number };
  /** Attempts to reach people; past this the answer is simply `unavailable`. */
  openRateLimit: { capacity: number; refillPerSecond: number };
};

const DEFAULT_OPTIONS: MessagingOptions = {
  heartbeatIntervalMs: 30_000,
  maxAgeMs: MESSAGING_MAX_AGE_MS,
  maxConnections: 1000,
  rateLimit: { capacity: 200, refillPerSecond: 50 },
  openRateLimit: { capacity: 10, refillPerSecond: 0.5 },
};

export type MessagingDependencies = {
  httpServer: HttpServer;
  tickets: TicketStore<{ userId: string }>;
  /** Accepted request, and neither person blocked the other. */
  canMessage(userId: string, otherId: string): Promise<boolean>;
  events: MeetingEvents;
  webOrigins: readonly string[];
  log: Logger;
  options?: Partial<MessagingOptions>;
};

export type Messaging = { close(): Promise<void>; connectionCount(): number };

type Connection = { userId: string; ws: WebSocket; alive: boolean };
type Conversation = { id: string; initiator: Connection; other: Connection };

const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * The WebSocket for direct messages. It decides who may reach whom and relays the setup of their
 * direct connection. It never carries message text: the protocol has no place for it.
 */
export function createMessaging(dependencies: MessagingDependencies): Messaging {
  const { httpServer, tickets, canMessage, events, webOrigins, log } = dependencies;
  const options = { ...DEFAULT_OPTIONS, ...dependencies.options };
  const sockets = new Set<Connection>();
  /** The one connection that receives for each user: the newest. */
  const current = new Map<string, Connection>();
  const conversations = new Map<string, Conversation>();
  const byPair = new Map<string, Conversation>();
  /** Changes whenever a block is made, so a check that was already running is not trusted. */
  let blockVersion = 0;
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_MESSAGE_BYTES,
    perMessageDeflate: false,
    clientTracking: false,
  });

  function send(connection: Connection, message: MessagingServerMessage): void {
    if (connection.ws.readyState === WebSocket.OPEN) connection.ws.send(JSON.stringify(message));
  }

  function end(
    connection: Connection,
    reason: 'replaced' | 'expired' | 'server_shutdown',
    code: number,
  ): void {
    forget(connection);
    send(connection, { type: 'bye', reason });
    connection.ws.close(code, reason);
  }

  function closeConversation(conversation: Conversation, except?: Connection): void {
    conversations.delete(conversation.id);
    byPair.delete(pairKey(conversation.initiator.userId, conversation.other.userId));
    for (const side of [conversation.initiator, conversation.other]) {
      if (side !== except) send(side, { type: 'closed', conversation: conversation.id });
    }
  }

  /** Stops receiving on this connection and ends its conversations. Safe to repeat. */
  function forget(connection: Connection): void {
    if (current.get(connection.userId) === connection) current.delete(connection.userId);
    for (const conversation of [...conversations.values()]) {
      if (conversation.initiator === connection || conversation.other === connection) {
        closeConversation(conversation, connection);
      }
    }
  }

  async function open(connection: Connection, userId: string): Promise<void> {
    // The database is always asked, so the time taken does not depend on who is connected.
    let version: number;
    let allowed: boolean;
    do {
      version = blockVersion;
      allowed = await canMessage(connection.userId, userId);
    } while (version !== blockVersion);

    if (current.get(connection.userId) !== connection) return;
    const other = current.get(userId);
    if (!allowed || !other) return send(connection, { type: 'unavailable', userId });

    const key = pairKey(connection.userId, userId);
    let conversation = byPair.get(key);
    if (conversation) {
      // Both asked at about the same time: there is one conversation, with the same initiator.
      tellOpened(conversation, connection);
      return;
    }
    conversation = { id: randomUUID(), initiator: connection, other };
    conversations.set(conversation.id, conversation);
    byPair.set(key, conversation);
    tellOpened(conversation, conversation.other);
    tellOpened(conversation, conversation.initiator);
  }

  function tellOpened(conversation: Conversation, to: Connection): void {
    const initiator = conversation.initiator === to;
    send(to, {
      type: 'opened',
      conversation: conversation.id,
      userId: (initiator ? conversation.other : conversation.initiator).userId,
      initiator,
    });
  }

  function handle(
    connection: Connection,
    message: Exclude<MessagingClientMessage, { type: 'open' }>,
  ) {
    const conversation = conversations.get(message.conversation);
    const isPart = conversation?.initiator === connection || conversation?.other === connection;
    if (!conversation || !isPart) return; // it ended while the message was on its way
    if (message.type === 'close') return closeConversation(conversation);
    send(
      conversation.initiator === connection ? conversation.other : conversation.initiator,
      message,
    );
  }

  function onConnection(ws: WebSocket, userId: string): void {
    const connection: Connection = { userId, ws, alive: true };
    const bucket = createTokenBucket({ ...options.rateLimit, now: Date.now });
    const opens = createTokenBucket({ ...options.openRateLimit, now: Date.now });
    sockets.add(connection);
    const previous = current.get(userId);
    if (previous) end(previous, 'replaced', CLOSE_CODES.replaced);
    current.set(userId, connection);
    log({ event: 'messaging_connected', userId });

    const ageTimer = setTimeout(
      () => end(connection, 'expired', CLOSE_CODES.expired),
      options.maxAgeMs,
    );
    ageTimer.unref();

    function fail(code: 'invalid_message' | 'rate_limited' | 'server_error', close: number): void {
      send(connection, { type: 'error', code });
      forget(connection);
      ws.close(close);
    }

    ws.on('message', (data, isBinary) => {
      if (current.get(userId) !== connection) return; // replaced or ending
      if (!bucket.tryTake()) return fail('rate_limited', CLOSE_CODES.policyViolation);
      const message = isBinary ? null : parseMessagingClientMessage(String(data));
      if (!message) return fail('invalid_message', CLOSE_CODES.policyViolation);
      if (message.type !== 'open') return handle(connection, message);
      if (!opens.tryTake()) {
        return send(connection, { type: 'unavailable', userId: message.userId });
      }
      open(connection, message.userId).catch((error: unknown) => {
        log({
          event: 'messaging_error',
          userId,
          errorName: error instanceof Error ? error.name : 'unknown',
        });
        fail('server_error', CLOSE_CODES.internalError);
      });
    });
    ws.on('pong', () => {
      connection.alive = true;
    });
    ws.on('error', () => undefined);
    ws.on('close', (code) => {
      clearTimeout(ageTimer);
      sockets.delete(connection);
      forget(connection);
      log({ event: 'messaging_closed', userId, code });
    });
  }

  function handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== MESSAGING_PATH) return; // the call gateway answers for every other path
    socket.on('error', () => undefined);
    const reject = (status: string, reason: string): void => {
      log({ event: 'messaging_rejected', reason });
      socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    const { origin } = request.headers;
    if (origin !== undefined && !webOrigins.includes(origin)) {
      return reject('403 Forbidden', 'origin_not_allowed');
    }
    const ticket = tickets.consume(url.searchParams.get('ticket') ?? '');
    if (!ticket) return reject('401 Unauthorized', 'invalid_ticket');
    if (sockets.size >= options.maxConnections) {
      return reject('503 Service Unavailable', 'too_many_connections');
    }
    wss.handleUpgrade(request, socket, head, (ws) => onConnection(ws, ticket.userId));
  }

  const heartbeat = setInterval(() => {
    for (const connection of sockets) {
      if (!connection.alive) {
        connection.ws.terminate();
        continue;
      }
      connection.alive = false;
      if (connection.ws.readyState === WebSocket.OPEN) connection.ws.ping();
    }
  }, options.heartbeatIntervalMs);
  heartbeat.unref();

  events.onBlockChanged((blockerId, blockedId, blocked) => {
    if (!blocked) return;
    blockVersion += 1;
    // Looks the same as the other person going away.
    const conversation = byPair.get(pairKey(blockerId, blockedId));
    if (conversation) closeConversation(conversation);
  });
  events.onRequestsChanged((userId) => {
    const connection = current.get(userId);
    if (connection) send(connection, { type: 'requests-changed' });
  });
  httpServer.on('upgrade', handleUpgrade);

  return {
    connectionCount: () => sockets.size,
    async close() {
      httpServer.off('upgrade', handleUpgrade);
      clearInterval(heartbeat);
      for (const connection of [...sockets]) {
        end(connection, 'server_shutdown', CLOSE_CODES.goingAway);
      }
      const deadline = Date.now() + 1000;
      while (sockets.size > 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      for (const connection of sockets) connection.ws.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}
