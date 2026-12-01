import { useCallback, useMemo } from 'react';
import { createBlocksApi, type BlocksApi } from '../api/blocksApi';
import { useApiClient } from '../auth/useAuth';
import { useResource } from '../meetings/useResource';

/** The blocks API, bound to the app's client (and so to the current session). */
export function useBlocksApi(): BlocksApi {
  const client = useApiClient();
  return useMemo(() => createBlocksApi(client), [client]);
}

/** The people the signed-in user blocked, and the actions to change that. */
export function useBlocks() {
  const api = useBlocksApi();
  const { state, reload } = useResource('blocks', () => api.list());
  const blockedIds = useMemo(
    () => new Set(state.status === 'success' ? state.data.map((person) => person.id) : []),
    [state],
  );
  const block = useCallback(
    async (userId: string) => {
      await api.block(userId);
      reload();
    },
    [api, reload],
  );
  const unblock = useCallback(
    async (userId: string) => {
      await api.unblock(userId);
      reload();
    },
    [api, reload],
  );
  return { state, reload, blockedIds, block, unblock };
}
