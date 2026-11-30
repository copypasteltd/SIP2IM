import { useTranslation } from 'react-i18next';
import type { TelegramNotificationState } from '../../api/endpoints';

function statusKey(state: unknown): TelegramNotificationState | 'noRecord' {
  if (state == null) return 'noRecord';
  if (typeof state !== 'string') return 'unknown';
  switch (state) {
    case 'pending':
    case 'sending':
    case 'accepted':
    case 'failed':
    case 'suppressed':
      return state;
    default:
      return 'unknown';
  }
}

export function TelegramNotificationStatus({ kind, state }: {
  kind: 'forward' | 'push'; state: TelegramNotificationState | null | undefined;
}) {
  const { t } = useTranslation();
  return <p>{t('telegramNotification.' + kind)}: {t('telegramNotification.states.' + statusKey(state))}</p>;
}
