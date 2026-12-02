import type {
  IceServer,
  MessagingClientMessage,
  MessagingServerMessage,
} from '@meet-sync/signaling-protocol';
import type { PeerConnectionLike } from '../calls/types';

/** The open WebSocket for direct messages. */
export interface MessagingChannel {
  send(message: MessagingClientMessage): void;
  close(): void;
  onMessage: ((message: MessagingServerMessage) => void) | null;
  onClose: ((event: { code: number }) => void) | null;
}

/** What messaging needs from the browser; tests use fakes. */
export type MessagingEnvironment = {
  openSocket(ticket: string): Promise<MessagingChannel>;
  createPeerConnection(configuration: { iceServers: IceServer[] }): PeerConnectionLike;
};

/** `elsewhere`: a newer tab or device receives messages now. */
export type MessagingConnection = 'connecting' | 'online' | 'elsewhere';

export type DirectEntry = {
  id: string;
  self: boolean;
  text: string;
  at: Date;
  /** Only meaningful for your own messages. */
  status: 'sending' | 'delivered' | 'failed';
};

export type MessagingState = {
  connection: MessagingConnection;
  /** By the other person's user id. Kept only in memory. */
  conversations: Readonly<Record<string, readonly DirectEntry[]>>;
  unread: Readonly<Record<string, number>>;
  /** People who are writing to the user now. */
  typing: Readonly<Record<string, true>>;
};

export type DirectSendResult = 'sent' | 'invalid' | 'too_fast';
