import { createContext, useContext, useSyncExternalStore } from 'react';
import type { MessageRequests } from '../api/messagesApi';
import type { MessagingSession } from './messagingSession';
import type { MessagingState } from './types';

export type MessagesContextValue = {
  session: MessagingSession;
  /** Null until loaded. */
  requests: MessageRequests | null;
  loadError: unknown;
  reload(): void;
  ask(userId: string): Promise<void>;
  accept(userId: string): Promise<void>;
  decline(userId: string): Promise<void>;
};

/** Null when nobody is signed in. */
export const MessagesContext = createContext<MessagesContextValue | null>(null);

export const useOptionalMessages = (): MessagesContextValue | null => useContext(MessagesContext);

export function useMessages(): MessagesContextValue {
  const value = useContext(MessagesContext);
  if (!value) throw new Error('useMessages needs a signed-in user');
  return value;
}

export const useMessagingState = (session: MessagingSession): MessagingState =>
  useSyncExternalStore(session.subscribe, session.getState);
