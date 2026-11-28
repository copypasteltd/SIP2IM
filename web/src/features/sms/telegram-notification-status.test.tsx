import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import i18n from '../../i18n';
import { TelegramNotificationStatus } from './telegram-notification-status';

afterEach(cleanup);

it.each([
  ['en', 'Telegram SMS forwarding', 'No record', 'Send outcome unknown', 'Not sent (skipped)', 'Telegram accepted the original request'],
  ['zh-CN', 'Telegram 短信转发', '无记录', '发送结果未知', '未发送（已跳过）', 'Telegram 已确认原请求'],
  ['zh-HK', 'Telegram 短訊轉發', '沒有記錄', '傳送結果未知', '未傳送（已略過）', 'Telegram 已確認原請求'],
])('distinguishes missing, unknown, skipped and accepted Telegram records in %s', async (language, label, noRecord, unknown, skipped, accepted) => {
  const previousLanguage = i18n.language;
  await i18n.changeLanguage(language);
  try {
    render(<>
      <TelegramNotificationStatus kind="forward" state={null}/>
      <TelegramNotificationStatus kind="forward" state={undefined}/>
      <TelegramNotificationStatus kind="forward" state="unknown"/>
      <TelegramNotificationStatus kind="forward" state="suppressed"/>
      <TelegramNotificationStatus kind="forward" state="accepted"/>
    </>);
    expect(screen.getAllByText(label + ': ' + noRecord)).toHaveLength(2);
    for (const status of [unknown, skipped, accepted]) {
      expect(screen.getByText(label + ': ' + status)).toBeInTheDocument();
    }
  } finally {
    cleanup();
    await i18n.changeLanguage(previousLanguage);
  }
});
