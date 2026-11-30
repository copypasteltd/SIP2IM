"""Start the Telegram IPC process; backend and persistence activation are explicit."""
import argparse
import asyncio
import os

from .backend import BackendUnavailable, create_backend
from .client import AdapterClient
from .config import ConfigError, Settings, platform_overlay_path, resolve_settings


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
            backend.send_audio, ipc.audio_handler = ipc.send_audio, backend.audio_from_core
    try:
        await ipc.run()
    finally:
        if backend is not None:
            await backend.close()


def _signature(path: str | None) -> tuple[int, int] | None:
    if path is None:
        return None
    try:
        info = os.stat(path)
    except OSError:
        return None
    return info.st_mtime_ns, info.st_size


async def wait_for_change(path: str | None, interval: float = 3.0) -> None:
    """Return once the console-written overlay changes; the service manager then restarts us."""
    initial = _signature(path)
    while True:
        await asyncio.sleep(interval)
        if _signature(path) != initial:
            return


async def _run_redacted(settings: Settings, overlay: str | None) -> None:
    def report_background_failure(loop: asyncio.AbstractEventLoop, _context: dict) -> None:
        pass  # No logs are kept (D03/D08).

    asyncio.get_running_loop().set_exception_handler(report_background_failure)
    adapter = asyncio.ensure_future(run_adapter(settings))
    watcher = asyncio.ensure_future(wait_for_change(overlay))
    done, pending = await asyncio.wait({adapter, watcher}, return_when=asyncio.FIRST_COMPLETED)
    for task in pending:
        task.cancel()
    await asyncio.gather(*pending, return_exceptions=True)
    for task in done:
        task.result()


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
    config_path = args.config if args.config is not None else os.environ.get('VOIPGW_CONFIG')
    overlay = platform_overlay_path(config_path, os.environ) if config_path is not None else None
    try:
        if not settings.run:
            # Not configured yet: stay idle until the console writes account settings.
            asyncio.run(wait_for_change(overlay))
            return
        asyncio.run(_run_redacted(settings, overlay))
    except KeyboardInterrupt:
        pass
    except Exception:
        # Never print OS paths, parser detail, Telethon exceptions or session data.
        parser.exit(1, 'Telegram adapter startup or shutdown failed\n')


if __name__ == '__main__':
    main()
