# Telegram adapter

The optional Telethon adapter implements phone, code and optional two-step-password login. QR and voice are unsupported. Production private text is disabled by default. Core handles scoped pairing and, with a separate opt-in, single SMS commands from the current paired user. Ordinary private messages do not trigger SMS or calls.

## Configuration and session storage

- Without an explicitly selected configuration the adapter preserves the existing CLI / environment and in-memory behavior. `--config` takes precedence over `VOIPGW_CONFIG`; an absent path means no TOML read. In an explicitly selected `[adapters.telegram]` section only `enabled=true` starts IPC.
- IPC precedence is `--socket`, `VOIPGW_TELEGRAM_SOCKET`, TOML `socket`, then the existing default. Credentials can be supplied as a complete `TELEGRAM_API_ID` / `TELEGRAM_API_HASH` pair overriding TOML. Missing credentials or a missing optional backend are not platform capabilities. Python 3.11+ has TOML support; Python 3.10 requires existing `tomli` only when TOML is selected.
- Memory is the default. Explicit `session_mode="persistent"` requires Linux, a same-UID local Unix socket peer, the expected positive numeric `account_id`, an absolute owner-only `0700` `session_dir`, and a local filesystem supporting file locking. Only that verified account may be restored. Keep session files, directory, API credentials and login input out of archives, Git and logs.
- A normal stop only disconnects. Explicit logout records a local fence before contacting the platform and clears the original session only after confirmed success. An interrupted or uncertain logout leaves evidence and blocks reuse; do not retry or remove the fence blindly. See the [isolated service templates](../../deploy/README.md).

## Scoped text pairing

Telegram text pairing is off by default. Issuance requires explicit adapter and `text_enabled` opt-in, private same-user IPC on Linux, an existing persistent session matching the configured account, and `scopedText: 1` from the adapter. IPC reachability or a logged-in label alone grants no text authority. Only non-forwarded private pairing commands received by that account are handled; general messaging, platform SMS, alert forwarding and voice remain closed.

Set `text_enabled=true` only for the pinned Linux persistent mode and use the same authorized config for Core and the adapter. Start the adapter with the already saved, matching session to advertise `scopedText: 1`. The first completed login can save that session, but cannot grant text capability through the old IPC startup handshake; restart the adapter under the same private configuration when separately authorized. The adapter forwards only pairing-code-shaped private messages by default in text mode and does not replay messages from a disconnected IPC link. A reply also requires the current client to resolve the exact typed Telegram peer; unresolved peers are not guessed or retried. See the [operator guide](../../docs/USAGE.md#telegram-text-pairing--telegram-文本配对).

Set `sms_commands_enabled=true` on both sides only for an authorized private-SMS setup. The restored scoped session must advertise `scopedSmsCommands: 1`. Only explicit SMS commands from a matched human private peer are reported; Core independently checks the current pairing, target and queue limits. This is not SMS forwarding. [Command usage](../../docs/USAGE.md#telegram-private-sms-commands).

## Notifications

Enable `sms_forward_enabled` or `alert_push_enabled` independently in private config for both sides. Each uses the original scoped Telegram session and its own advertised capability. Notifications render as plain text without link previews. Core performs authorization, deduplication and outcome tracking; the adapter does not replay unknown sends. See [notification setup](../../docs/USAGE.md#telegram-notifications).

## Native offline tests

The IPC reader validates the shared ACK error vocabulary and timestamp range. Both `drain()` and receipt of the exact ACK on the same current writer must finish within ten seconds from the local write, measured with a monotonic clock. Late receipts do not settle the report; timeout leaves the outcome unknown and does not replay it. Cancelling startup retires its local send and drain. Malformed ACKs and invalid UTF-8 close the connection. A command with a valid envelope ID and an invalid timestamp receives `BAD_MESSAGE`.

Run from the repository root. The tests use memory streams and a fake Telegram client.

```bash
env -u TELEGRAM_API_ID -u TELEGRAM_API_HASH PYTHONPATH=adapters/telegram/src python -B -m unittest discover -s adapters/telegram/tests
```

## Dependency notes

Dependency declarations checked against PyPI metadata on 2026-11-20: Telethon 1.41.2 MIT, pyaes 1.6.1 MIT, rsa 4.9.1 Apache-2.0, pyasn1 0.6.1 BSD-2-Clause. Sources: https://pypi.org/pypi/Telethon/1.41.2/json, https://pypi.org/pypi/pyaes/1.6.1/json, https://pypi.org/pypi/rsa/4.9.1/json, https://pypi.org/pypi/pyasn1/0.6.1/json. These are declared metadata, not a full distribution/license audit; upstream Telethon license text fetch failed. Root third-party notices must also be updated before release.
