import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { management } from '../../api/management';
import { hasStoredSession, useSession } from '../../stores/session';

type Phase = 'idle' | 'requesting' | 'unconfirmed' | 'complete';

export function useDeviceRevocation(deviceId: string) {
  const client = useQueryClient();
  const session = useSession(state => state.session);
  const version = useSession(state => state.version);
  const key = ['device-revocation-state', version, deviceId] as const;
  const { data: phase = 'idle' } = useQuery<Phase>({ queryKey: key, queryFn: skipToken, gcTime: Infinity });
  const owns = () => {
    const current = useSession.getState();
    return session !== null && current.session === session && current.version === version &&
      session.expiresAt > Date.now() && hasStoredSession(session);
  };
  const pending = () => owns() && client.getQueryData<Phase>(key) === 'requesting';
  const mutation = useMutation({
    retry: false,
    networkMode: 'always',
    mutationFn: async () => {
      if (!pending()) throw new ApiError('SESSION_CHANGED', 401);
      const { data } = await management.removeDevice(deviceId);
      if (typeof data !== 'object' || data === null || Array.isArray(data) || Object.keys(data).length !== 0) {
        throw new ApiError('INVALID_RESPONSE', 200);
      }
    },
    onSuccess: () => {
      if (!pending()) return;
      client.setQueryData<Phase>(key, 'complete');
      void client.invalidateQueries({ queryKey: ['devices'] });
      void client.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: error => {
      if (!pending()) return;
      // A network error, invalid response or uncertain Core result cannot prove DELETE did not commit.
      const rejected = error instanceof ApiError && error.code !== 'INVALID_RESPONSE' &&
        (error.status === 400 || error.status === 401 || error.status === 403 ||
         (error.status === 404 && error.code === 'NOT_FOUND'));
      client.setQueryData<Phase>(key, rejected ? 'idle' : 'unconfirmed');
    },
  });

  function submit(onConfirmed: () => void) {
    if (!owns() || (client.getQueryData<Phase>(key) ?? 'idle') !== 'idle') return;
    client.setQueryData<Phase>(key, 'requesting');
    mutation.mutate(undefined, { onSuccess: () => {
      if (owns() && client.getQueryData<Phase>(key) === 'complete') onConfirmed();
    }});
  }

  return { submit, canSubmit: owns() && phase === 'idle', busy: phase === 'requesting',
    unconfirmed: phase === 'unconfirmed', error: owns() && phase === 'idle' ? mutation.error : null };
}
