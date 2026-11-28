import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { create } from 'zustand';
import { useSession } from '../stores/session';
import { startAdminSocket, type ConnectionState } from './admin-socket';

export const useConnection = create<{ state: ConnectionState; connectedEpoch: number; setState: (state: ConnectionState) => void }>(set => ({
  state: 'disconnected', connectedEpoch: 0,
  setState: state => set(current => ({
    state, connectedEpoch: current.connectedEpoch + (state === 'connected' && current.state !== 'connected' ? 1 : 0),
  })),
}));
export function RealtimeConnection() {
  const session = useSession(state => state.session);
  const version = useSession(state => state.version);
  const client = useQueryClient();
  const setState = useConnection(state => state.setState);
  useEffect(() => {
    if (!session || session.expiresAt <= Date.now()) return;
    return startAdminSocket(session.token, client, setState, () => {
      const current = useSession.getState();
      return current.version === version && current.session === session && session.expiresAt > Date.now();
    });
  }, [session, version, client, setState]);
  return null;
}
