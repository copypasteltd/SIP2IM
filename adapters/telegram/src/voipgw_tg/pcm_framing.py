"""Pure 48 kHz mono S16LE byte-stream framing; not a voice backend.

10 ms is an internal chunking option. The existing adapter IPC contract
requires 20 ms PCM payloads; this module does not encode IPC headers.
Keep the returned remainder and the same duration for the whole stream.
"""


def split_pcm(pending: bytes, chunk: bytes, duration_ms: int) -> tuple[tuple[bytes, ...], bytes]:
    """Return complete frames and an unmodified byte remainder, without padding.

    Input chunks may end between the two bytes of a little-endian sample.
    No samples are decoded or byte-swapped. Pass the returned remainder to
    the next call; on end-of-stream use finish_pcm to detect truncation.
    """
    if type(duration_ms) is not int or duration_ms not in (10, 20):
        raise ValueError("duration must be 10 or 20 ms")
    if not isinstance(pending, bytes) or not isinstance(chunk, bytes):
        raise TypeError("PCM must be bytes")
    frame_size = 48 * duration_ms * 2
    if len(pending) >= frame_size:
        raise ValueError("pending must be shorter than one frame")
    data = pending + chunk
    end = len(data) - len(data) % frame_size
    return tuple(data[i:i + frame_size] for i in range(0, end, frame_size)), data[end:]


def finish_pcm(pending: bytes) -> None:
    """Require a complete stream; never silently discard or pad a tail."""
    if not isinstance(pending, bytes):
        raise TypeError("PCM must be bytes")
    if pending:
        raise ValueError("truncated PCM frame")
