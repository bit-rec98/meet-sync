import {
  CLOSE_CODES,
  DIRECT_CHANNEL_ID,
  DIRECT_CHANNEL_LABEL,
  normalizeChatText,
  parseDirectMessage,
  type DirectMessage,
  type IceServer,
  type MessagingServerMessage,
} from '@meet-sync/signaling-protocol';
import { ApiError } from '../api/errors';
import { createChatRate } from '../calls/chatRate';
import type { DataChannelLike, IceCandidateInit, PeerConnectionLike } from '../calls/types';
import type {
  DirectEntry,
  DirectSendResult,
  MessagingChannel,
  MessagingEnvironment,
  MessagingState,
} from './types';

export const DELIVERY_TIMEOUT_MS = 15_000;
export const IDLE_MS = 5 * 60_000;
export const MAX_ENTRIES = 500;
/** How often "writing" is sent, and how long it is shown without hearing it again. */
export const TYPING_EVERY_MS = 3000;
export const TYPING_SHOWN_MS = 5000;
const FIRST_RETRY_MS = 1000;
const MAX_RETRY_MS = 30_000;

export type MessagingDependencies = {
  environment: MessagingEnvironment;
  api: {
    requestTicket(): Promise<{ ticket: string }>;
    iceServers(): Promise<IceServer[]>;
  };
  onRequestsChanged: () => void;
  now?: () => number;
};

type Link = {
  userId: string;
  conversation: string;
  pc: PeerConnectionLike | null;
  data: DataChannelLike | null;
  /** Setup steps run one after another. */
  steps: Promise<void>;
  hasRemote: boolean;
  candidates: IceCandidateInit[];
  idle: ReturnType<typeof setTimeout> | undefined;
  /** When "writing" was last sent. */
  typingSent: number;
  closed: boolean;
};

export type MessagingSession = ReturnType<typeof createMessagingSession>;

/**
 * Direct messages for the signed-in user. A WebSocket stays open to find people; each message then
 * goes straight to the other browser over a data channel. Everything is kept in memory only.
 */
export function createMessagingSession({
  environment,
  api,
  onRequestsChanged,
  now = Date.now,
}: MessagingDependencies) {
  let state: MessagingState = {
    connection: 'connecting',
    conversations: {},
    unread: {},
    typing: {},
  };
  const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const listeners = new Set<() => void>();
  const links = new Map<string, Link>(); // by user id
  const deliveries = new Map<string, ReturnType<typeof setTimeout>>(); // by message id
  const ownRate = new Map<string, ReturnType<typeof createChatRate>>();
  const theirRate = new Map<string, ReturnType<typeof createChatRate>>();
  let socket: MessagingChannel | null = null;
  let running = false;
  let attempt = 0; // tells an old connection attempt that a newer one replaced it
  let retryMs = FIRST_RETRY_MS;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  let active: string | null = null;

  function update(patch: Partial<MessagingState>): void {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  }

  const rateFor = (rates: typeof ownRate, userId: string) => {
    let rate = rates.get(userId);
    if (!rate) rates.set(userId, (rate = createChatRate(now)));
    return rate;
  };

  // --- Conversations -----------------------------------------------------------------------------

  const entriesOf = (userId: string): readonly DirectEntry[] => state.conversations[userId] ?? [];

  function setEntries(userId: string, entries: readonly DirectEntry[]): void {
    update({ conversations: { ...state.conversations, [userId]: entries.slice(-MAX_ENTRIES) } });
  }

  function setStatus(userId: string, id: string, status: DirectEntry['status']): void {
    clearTimeout(deliveries.get(id));
    deliveries.delete(id);
    setEntries(
      userId,
      entriesOf(userId).map((entry) => (entry.id === id ? { ...entry, status } : entry)),
    );
  }

  function failWaiting(userId: string): void {
    for (const entry of entriesOf(userId)) {
      if (entry.self && entry.status === 'sending') setStatus(userId, entry.id, 'failed');
    }
  }

  function setTyping(userId: string, isTyping: boolean): void {
    clearTimeout(typingTimers.get(userId));
    if (isTyping) {
      typingTimers.set(
        userId,
        setTimeout(() => setTyping(userId, false), TYPING_SHOWN_MS),
      );
    }
    if (isTyping === (state.typing[userId] ?? false)) return;
    const { [userId]: _previous, ...others } = state.typing;
    update({ typing: isTyping ? { ...others, [userId]: true } : others });
  }

  // --- The direct connection to one person -------------------------------------------------------

  function dropLink(link: Link, tellServer: boolean): void {
    if (link.closed) return;
    link.closed = true;
    clearTimeout(link.idle);
    if (links.get(link.userId) === link) links.delete(link.userId);
    setTyping(link.userId, false);
    if (tellServer) socket?.send({ type: 'close', conversation: link.conversation });
    if (link.data) {
      link.data.onmessage = null;
      link.data.onopen = null;
      link.data.close();
    }
    if (link.pc) {
      link.pc.onicecandidate = null;
      link.pc.onconnectionstatechange = null;
      link.pc.close();
    }
  }

  function touch(link: Link): void {
    clearTimeout(link.idle);
    link.idle = setTimeout(() => {
      dropLink(link, true);
      failWaiting(link.userId);
    }, IDLE_MS);
  }

  function step(link: Link, work: () => Promise<void>): void {
    link.steps = link.steps
      .then(() => (link.closed ? undefined : work()))
      .catch(() => {
        if (link.closed) return;
        dropLink(link, true);
        failWaiting(link.userId);
      });
  }

  function transmit(link: Link, message: DirectMessage): boolean {
    if (link.data?.readyState !== 'open') return false;
    try {
      link.data.send(JSON.stringify(message));
      if (message.type !== 'typing') touch(link);
      return true;
    } catch {
      return false; // it closed in the meantime; the delivery timer reports it
    }
  }

  function sendWaiting(link: Link): void {
    for (const entry of entriesOf(link.userId)) {
      if (entry.self && entry.status === 'sending') {
        transmit(link, { type: 'message', id: entry.id, text: entry.text });
      }
    }
  }

  function receive(link: Link, data: unknown): void {
    if (link.closed) return;
    const message = parseDirectMessage(data);
    if (!message) return;
    const { userId } = link;
    if (message.type === 'typing') return setTyping(userId, true);
    if (message.type === 'received') {
      const entry = entriesOf(userId).find((item) => item.id === message.id);
      if (entry?.self && entry.status !== 'delivered') setStatus(userId, entry.id, 'delivered');
      return;
    }
    if (!rateFor(theirRate, userId).take()) return; // too fast: dropped and not confirmed
    touch(link);
    setTyping(userId, false);
    if (!entriesOf(userId).some((entry) => entry.id === message.id)) {
      setEntries(userId, [
        ...entriesOf(userId),
        {
          id: message.id,
          self: false,
          text: message.text,
          at: new Date(now()),
          status: 'delivered',
        },
      ]);
      if (active !== userId) {
        update({ unread: { ...state.unread, [userId]: (state.unread[userId] ?? 0) + 1 } });
      }
    }
    transmit(link, { type: 'received', id: message.id });
  }

  function openLink(userId: string, conversation: string, initiator: boolean): void {
    const existing = links.get(userId);
    if (existing?.conversation === conversation) return;
    if (existing) dropLink(existing, false);
    const link: Link = {
      userId,
      conversation,
      pc: null,
      data: null,
      steps: Promise.resolve(),
      hasRemote: false,
      candidates: [],
      idle: undefined,
      typingSent: -Infinity,
      closed: false,
    };
    links.set(userId, link);
    touch(link);

    step(link, async () => {
      const iceServers = await api.iceServers();
      if (link.closed) return;
      const pc = environment.createPeerConnection({ iceServers });
      const data = pc.createDataChannel(DIRECT_CHANNEL_LABEL, {
        negotiated: true,
        id: DIRECT_CHANNEL_ID,
        ordered: true,
      });
      link.pc = pc;
      link.data = data;
      data.onmessage = (event) => receive(link, event.data);
      data.onopen = () => sendWaiting(link);
      pc.onicecandidate = ({ candidate }) => {
        if (!candidate) return;
        const { candidate: text = '', ...rest } = candidate.toJSON();
        socket?.send({
          type: 'ice-candidate',
          conversation,
          candidate: { candidate: text, ...rest },
        });
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState !== 'failed') return;
        dropLink(link, true);
        failWaiting(userId);
      };
      if (!initiator) return;
      const { sdp } = await pc.createOffer();
      await pc.setLocalDescription({ type: 'offer', ...(sdp ? { sdp } : {}) });
      if (sdp && !link.closed) socket?.send({ type: 'offer', conversation, sdp });
    });
  }

  async function applyRemote(link: Link, type: 'offer' | 'answer', sdp: string): Promise<void> {
    const { pc } = link;
    if (!pc) return;
    await pc.setRemoteDescription({ type, sdp });
    link.hasRemote = true;
    for (const candidate of link.candidates.splice(0)) {
      await pc.addIceCandidate(candidate).catch(() => undefined);
    }
    if (type === 'answer') return;
    const answer = await pc.createAnswer();
    await pc.setLocalDescription({ type: 'answer', ...(answer.sdp ? { sdp: answer.sdp } : {}) });
    if (answer.sdp && !link.closed) {
      socket?.send({ type: 'answer', conversation: link.conversation, sdp: answer.sdp });
    }
  }

  // --- The WebSocket -----------------------------------------------------------------------------

  function handle(message: MessagingServerMessage): void {
    switch (message.type) {
      case 'opened':
        return openLink(message.userId, message.conversation, message.initiator);
      case 'unavailable':
        // An answer to an earlier try must not fail messages of a connection that works.
        if (!links.has(message.userId)) failWaiting(message.userId);
        return;
      case 'requests-changed':
        return onRequestsChanged();
      case 'bye':
        if (message.reason === 'replaced') loseSocket('elsewhere');
        else if (message.reason === 'expired') loseSocket('now');
        return;
      case 'error':
        return; // the server closes the connection next
    }
    const link = [...links.values()].find((item) => item.conversation === message.conversation);
    if (!link) return;
    switch (message.type) {
      case 'closed':
        dropLink(link, false);
        return failWaiting(link.userId);
      case 'offer':
      case 'answer':
        return step(link, () => applyRemote(link, message.type, message.sdp));
      case 'ice-candidate':
        return step(link, async () => {
          if (!link.hasRemote) link.candidates.push(message.candidate);
          else await link.pc?.addIceCandidate(message.candidate).catch(() => undefined);
        });
    }
  }

  function releaseSocket(): void {
    attempt += 1;
    clearTimeout(retryTimer);
    if (socket) {
      socket.onMessage = null;
      socket.onClose = null;
      socket.close();
      socket = null;
    }
    for (const link of [...links.values()]) dropLink(link, false);
    for (const userId of Object.keys(state.conversations)) failWaiting(userId);
  }

  function loseSocket(next: 'elsewhere' | 'now' | 'later'): void {
    releaseSocket();
    if (next === 'elsewhere') return update({ connection: 'elsewhere' });
    update({ connection: 'connecting' });
    if (next === 'now') return void connect();
    retryTimer = setTimeout(() => void connect(), retryMs);
    retryMs = Math.min(MAX_RETRY_MS, retryMs * 2);
  }

  async function connect(): Promise<void> {
    const mine = ++attempt;
    const isCurrent = () => running && mine === attempt;
    try {
      const { ticket } = await api.requestTicket();
      if (!isCurrent()) return;
      const opened = await environment.openSocket(ticket);
      if (!isCurrent()) return opened.close();
      socket = opened;
      opened.onMessage = handle;
      opened.onClose = ({ code }) =>
        loseSocket(code === CLOSE_CODES.replaced ? 'elsewhere' : 'later');
      retryMs = FIRST_RETRY_MS;
      update({ connection: 'online' });
      onRequestsChanged(); // something may have changed while disconnected
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof ApiError && error.code === 'unauthorized') return; // signed out
      loseSocket('later');
    }
  }

  function deliver(userId: string, id: string): void {
    deliveries.set(
      id,
      setTimeout(() => setStatus(userId, id, 'failed'), DELIVERY_TIMEOUT_MS),
    );
    if (!socket) return setStatus(userId, id, 'failed');
    const link = links.get(userId);
    if (!link) return socket.send({ type: 'open', userId });
    const entry = entriesOf(userId).find((item) => item.id === id);
    if (entry) transmit(link, { type: 'message', id, text: entry.text });
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /**
     * Starts, and returns how to stop. Stopping waits a moment and is cancelled by starting again,
     * because React's development mode stops and starts everything once.
     */
    start(): () => void {
      clearTimeout(stopTimer);
      if (!running) {
        running = true;
        void connect();
      }
      return () => {
        stopTimer = setTimeout(() => {
          running = false;
          releaseSocket();
          update({ connection: 'connecting', conversations: {}, unread: {}, typing: {} });
        }, 0);
      };
    },

    /** Receive messages on this tab again. */
    useHere(): void {
      if (running && state.connection === 'elsewhere') loseSocket('now');
    },

    /** The conversation on screen, whose messages count as read. */
    setActive(userId: string | null): void {
      active = userId;
      if (userId !== null && state.unread[userId]) {
        const { [userId]: _read, ...unread } = state.unread;
        update({ unread });
      }
    },

    /** The user is writing. Only tells someone already connected: it never opens a connection. */
    typing(userId: string): void {
      const link = links.get(userId);
      if (!link || now() - link.typingSent < TYPING_EVERY_MS) return;
      if (transmit(link, { type: 'typing' })) link.typingSent = now();
    },

    send(userId: string, text: string): DirectSendResult {
      const normalized = normalizeChatText(text);
      if (normalized === null) return 'invalid';
      if (!rateFor(ownRate, userId).take()) return 'too_fast';
      const link = links.get(userId);
      if (link) link.typingSent = -Infinity; // the next message shows at once
      const id = crypto.randomUUID();
      setEntries(userId, [
        ...entriesOf(userId),
        { id, self: true, text: normalized, at: new Date(now()), status: 'sending' },
      ]);
      deliver(userId, id);
      return 'sent';
    },

    /** Tries a failed message again. It keeps its id, so it cannot show up twice. */
    resend(userId: string, id: string): void {
      const entry = entriesOf(userId).find((item) => item.id === id);
      if (entry?.status !== 'failed' || !rateFor(ownRate, userId).take()) return;
      setStatus(userId, id, 'sending');
      deliver(userId, id);
    },
  };
}
