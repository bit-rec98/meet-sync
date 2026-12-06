import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createCallsApi } from '../api/callsApi';
import { createMessagesApi, type MessageRequests } from '../api/messagesApi';
import { useApiClient, useAuth } from '../auth/useAuth';
import { MessagesContext, type MessagesContextValue } from './context';
import { MessagingEnvironmentContext } from './environment';
import { createMessagingSession } from './messagingSession';

/**
 * Keeps the message connection open while someone is signed in, on every page. Signing out (or in
 * as someone else) ends it and forgets every message.
 */
export function MessagesProvider({ children }: { children: ReactNode }) {
  const client = useApiClient();
  const { user } = useAuth();
  const environment = useContext(MessagingEnvironmentContext);
  const userId = user?.id ?? null;
  const api = useMemo(() => createMessagesApi(client), [client]);
  const latestLoad = useRef(0);
  const [loaded, setLoaded] = useState<{
    userId: string;
    requests: MessageRequests | null;
    error: unknown;
  } | null>(null);

  const reload = useCallback(async () => {
    if (userId === null) return;
    const mine = ++latestLoad.current;
    try {
      const requests = await api.list();
      if (mine === latestLoad.current) setLoaded({ userId, requests, error: null });
    } catch (error) {
      // Keep showing what was loaded before; a later change tries again.
      if (mine === latestLoad.current) {
        setLoaded((previous) =>
          previous?.userId === userId && previous.requests
            ? previous
            : { userId, requests: null, error },
        );
      }
    }
  }, [api, userId]);

  const session = useMemo(
    () =>
      userId === null
        ? null
        : createMessagingSession({
            environment,
            api: {
              requestTicket: api.requestTicket,
              iceServers: createCallsApi(client).iceServers,
            },
            onRequestsChanged: () => void reload(),
          }),
    [userId, environment, api, client, reload],
  );

  useEffect(() => {
    if (!session) return;
    void reload();
    return session.start();
  }, [session, reload]);

  const value = useMemo<MessagesContextValue | null>(() => {
    if (!session) return null;
    const current = loaded?.userId === userId ? loaded : null;
    const then = (action: (id: string) => Promise<void>) => async (id: string) => {
      await action(id);
      await reload();
    };
    return {
      session,
      requests: current?.requests ?? null,
      loadError: current?.error ?? null,
      reload: () => void reload(),
      ask: then(api.ask),
      accept: then(api.accept),
      decline: then(api.decline),
    };
  }, [session, loaded, userId, reload, api]);

  return <MessagesContext value={value}>{children}</MessagesContext>;
}
