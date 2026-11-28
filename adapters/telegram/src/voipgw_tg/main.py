"""Start the Telegram IPC process; backend and persistence activation are explicit."""
import argparse
import asyncio
import os

from .backend import BackendUnavailable, create_backend
from .client import AdapterClient
from .config import ConfigError, Settings, resolve_settings


class _ArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        super().error('invalid Telegram adapter arguments')


async def run_adapter(settings: Settings) -> None:
    if not settings.run:
        return
    ipc = AdapterClient(settings.socket, require_owner_peer=settings.persistent is not None)
    backend = None
    if settings.api_id is not None and settings.api_hash is not None:
        try:
            backend = create_backend(settings.api_id, settings.api_hash, ipc.send, persistent=settings.persistent,
                                     text_enabled=settings.text_enabled, text_scope=ipc.text_scope,
                                     sms_commands_enabled=settings.sms_commands_enabled,
                                     sms_forward_enabled=settings.sms_forward_enabled,
                                     alert_push_enabled=settings.alert_push_enabled)
        except BackendUnavailable:
            pass  # The IPC-only startup advertises no platform capabilities.
        if backend is not None:
            ipc.handler, ipc.startup_provider = backend.handle, backend.startup
    try:
        await ipc.run()
    finally:
        if backend is not None:
            await backend.close()


async def _run_redacted(settings: Settings) -> None:
    def report_background_failure(loop: asyncio.AbstractEventLoop, _context: dict) -> None:
        loop.default_exception_handler({'message': 'Telegram adapter background task failed'})

    asyncio.get_running_loop().set_exception_handler(report_background_failure)
    await run_adapter(settings)


def main() -> None:
    parser = _ArgumentParser(description='Telegram adapter IPC', allow_abbrev=False)
    parser.add_argument('--config', help='defer to an explicitly named private TOML file')
    parser.add_argument('--socket', help='override the local Core IPC socket address')
    args = parser.parse_args()
    try:
        settings = resolve_settings(os.environ, config=args.config, socket=args.socket)
    except ConfigError as exc:
        parser.exit(2, f'Telegram adapter: {exc}\n')
    except Exception:
        parser.exit(2, 'Telegram adapter configuration could not be read\n')
    if not settings.run:
        return
    try:
        asyncio.run(_run_redacted(settings))
    except KeyboardInterrupt:
        pass
    except Exception:
        # Never print OS paths, parser detail, Telethon exceptions or session data.
        parser.exit(1, 'Telegram adapter startup or shutdown failed\n')


if __name__ == '__main__':
    main()
