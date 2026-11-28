"""Offline PCM analysis helpers. No calls, sockets, or device access."""
import argparse
import json
import math
import os
import stat
import struct
from pathlib import Path, PureWindowsPath
from statistics import median


def sine_frame(frequency: float = 1000, rate: int = 48000, duration_ms: int = 20, amplitude: int = 10000) -> bytes:
    if rate <= 0 or duration_ms <= 0 or not 0 <= amplitude <= 32767 or not 0 <= frequency < rate / 2:
        raise ValueError("invalid audio parameters")
    count = rate * duration_ms // 1000
    return struct.pack("<" + "h" * count, *(round(amplitude * math.sin(2 * math.pi * frequency * i / rate)) for i in range(count)))


def _pcm16_samples(pcm: bytes) -> tuple[int, ...]:
    if len(pcm) % 2:
        raise ValueError("PCM16 requires an even byte count")
    return struct.unpack(f"<{len(pcm) // 2}h", pcm)


def _sum_squares(samples: tuple[int, ...]) -> int:
    return sum(sample * sample for sample in samples)


def _rms_level(energy: int, count: int) -> float:
    return math.sqrt(energy / count) if count else 0.0


def rms(pcm: bytes) -> float:
    samples = _pcm16_samples(pcm)
    return _rms_level(_sum_squares(samples), len(samples))


SAMPLE_RATES = (8000, 16000, 48000)
MAX_SECONDS = 10
MAX_WAV_OVERHEAD = 64 * 1024
MAX_WAV_BYTES = 2 * max(SAMPLE_RATES) * MAX_SECONDS + MAX_WAV_OVERHEAD
DEFAULT_MAX_LAG_MS = 250
MAX_LAG_MS = 500
MIN_OVERLAP_MS = 80
MIN_ACTIVE_MS = 20
SCREEN_PAIRS = 257
SILENCE_AC_RMS = 32
MIN_CORRELATION = 0.75
MIN_PEAK_MARGIN = 0.08


def _is_reparse_point(info: os.stat_result) -> bool:
    return bool(getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def _read_local_file(path: str | Path) -> bytes:
    raw = os.fspath(path)
    slash_path = raw.replace("\\", "/")
    path_error = "expected a local regular WAV file, not a link, device or network path"
    if not raw or raw == "-" or "\0" in raw or "://" in slash_path or slash_path.startswith("//"):
        raise ValueError(path_error)
    file = Path(os.path.abspath(raw))
    if os.name == "nt":
        is_reserved = getattr(os.path, "isreserved", lambda part: PureWindowsPath(part).is_reserved())
        if file.anchor.startswith("\\\\") or any(":" in part or is_reserved(part) for part in file.parts[1:]):
            raise ValueError(path_error)
    for parent in reversed(file.parents):
        info = parent.lstat()
        if not stat.S_ISDIR(info.st_mode) or _is_reparse_point(info):
            raise ValueError(path_error)
    info = file.lstat()
    if not stat.S_ISREG(info.st_mode) or _is_reparse_point(info):
        raise ValueError(path_error)
    if info.st_size > MAX_WAV_BYTES:
        raise ValueError("WAV file exceeds the byte limit")
    flags = (os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
             | getattr(os, "O_NONBLOCK", 0))
    with os.fdopen(os.open(file, flags), "rb") as stream:
        opened = os.fstat(stream.fileno())
        if not stat.S_ISREG(opened.st_mode) or not os.path.samestat(info, opened):
            raise ValueError(path_error)
        if opened.st_size > MAX_WAV_BYTES:
            raise ValueError("WAV file exceeds the byte limit")
        data = stream.read(MAX_WAV_BYTES + 1)
        if len(data) > MAX_WAV_BYTES:
            raise ValueError("WAV file exceeds the byte limit")
        after = os.fstat(stream.fileno())
        if len(data) != opened.st_size or (after.st_size, after.st_mtime_ns) != (opened.st_size, opened.st_mtime_ns):
            raise ValueError("WAV file changed while reading")
    return data


def _parse_wav(data: bytes) -> tuple[int, tuple[int, ...]]:
    # Read only the strict RIFF/PCM subset; do not let permissive header parsing hide
    # partial samples, duplicate data chunks, wrong byte rates or truncated RIFF sizes.
    if (len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WAVE"
            or struct.unpack_from("<I", data, 4)[0] != len(data) - 8):
        raise ValueError("expected a complete little-endian RIFF/WAVE container")
    rate = None
    pcm_bounds = None
    offset = 12
    while offset < len(data):
        if offset + 8 > len(data):
            raise ValueError("incomplete WAV chunk header")
        tag, size = struct.unpack_from("<4sI", data, offset)
        start = offset + 8
        end = start + size
        offset = end + (size % 2)
        if offset > len(data):
            raise ValueError("incomplete WAV chunk or padding")
        if tag == b"fmt ":
            if rate is not None or size not in (16, 18) or (size == 18 and data[start + 16:end] != b"\0\0"):
                raise ValueError("expected one standard PCM format chunk")
            codec, channels, rate, byte_rate, block_align, bits = struct.unpack_from("<HHIIHH", data, start)
            if (codec, channels, block_align, bits) != (1, 1, 2, 16) or byte_rate != rate * 2:
                raise ValueError("expected uncompressed mono signed 16-bit PCM")
            if rate not in SAMPLE_RATES:
                raise ValueError("supported WAV sample rates are 8000, 16000 and 48000 Hz")
        elif tag == b"data":
            if rate is None or pcm_bounds is not None or size % 2:
                raise ValueError("expected one whole-sample WAV data chunk after the format chunk")
            if size > rate * MAX_SECONDS * 2:
                raise ValueError("WAV audio exceeds the 10-second limit")
            pcm_bounds = start, end
    if rate is None or pcm_bounds is None:
        raise ValueError("WAV is missing its format or data chunk")
    start, end = pcm_bounds
    if len(data) - (end - start) > MAX_WAV_OVERHEAD:
        raise ValueError("WAV container overhead exceeds the byte limit")
    return rate, _pcm16_samples(data[start:end])


def _read_input(path: str | Path, role: str) -> tuple[int, tuple[int, ...]]:
    try:
        return _parse_wav(_read_local_file(path))
    except (OSError, UnicodeError):
        raise ValueError(f"{role}: could not read local WAV file") from None
    except ValueError as error:
        raise ValueError(f"{role}: {error}") from None


def _levels(samples: tuple[int, ...], rate: int) -> dict:
    count = len(samples)
    energy = _sum_squares(samples)
    ac_energy = count * energy - sum(samples) ** 2
    ac_rms = math.sqrt(ac_energy) / count if count else 0.0
    rail_samples = sum(sample in (-32768, 32767) for sample in samples)
    return {
        "samples": count,
        "duration_ms": round(count * 1000 / rate, 6),
        "rms": round(_rms_level(energy, count), 6),
        "ac_rms": round(ac_rms, 6),
        "peak_abs": max(map(abs, samples), default=0),
        "near_silence": ac_energy <= (count * SILENCE_AC_RMS) ** 2 if count else None,
        "rail_samples": rail_samples,
        "rail_fraction": round(rail_samples / count, 6) if count else None,
    }


def _lag_score(
    reference: tuple[int, ...], capture: tuple[int, ...], lag: int, *, screen: bool,
) -> tuple[float | None, int]:
    r_start, c_start = max(0, -lag), max(0, lag)
    overlap = min(len(reference) - r_start, len(capture) - c_start)
    count = min(overlap, SCREEN_PAIRS) if screen else overlap
    offsets = range(overlap) if count == overlap else (i * overlap // count for i in range(count))
    sx = sy = sxx = syy = sxy = 0
    for i in offsets:
        x, y = reference[r_start + i], capture[c_start + i]
        sx += x
        sy += y
        sxx += x * x
        syy += y * y
        sxy += x * y
    # Mean-removed Pearson correlation with integer moments and a per-overlap AC floor.
    vx, vy = count * sxx - sx * sx, count * syy - sy * sy
    if min(vx, vy) <= (count * SILENCE_AC_RMS) ** 2:
        return None, overlap
    score = (count * sxy - sx * sy) / math.sqrt(vx * vy)
    return max(-1.0, min(1.0, score)), overlap


def _has_active_overlap(reference, capture, lag, count, required):
    # A long enough overlap is not sufficient if its score represents only a click
    # or a brief shared transient surrounded by silence.
    r_start, c_start = max(0, -lag), max(0, lag)
    r_baseline = median(reference[r_start:r_start + count])
    c_baseline = median(capture[c_start:c_start + count])
    active = 0
    for i in range(count):
        if (abs(reference[r_start + i] - r_baseline) > SILENCE_AC_RMS
                and abs(capture[c_start + i] - c_baseline) > SILENCE_AC_RMS):
            active += 1
            if active >= required:
                return True
    return False


def _alignment(reference, capture, rate, max_lag_ms, near_silence):
    shorter = min(len(reference), len(capture))
    minimum = max(rate * MIN_OVERLAP_MS // 1000, (shorter + 1) // 2)
    report = dict(status="undetermined", reason=None, requested_max_lag_ms=max_lag_ms,
                  minimum_overlap_samples=minimum, search_min_lag_samples=None,
                  search_max_lag_samples=None, lag_samples=None, lag_ms=None, overlap_samples=None,
                  correlation=None, screened_peak_abs_correlation=None, screened_rival_abs_correlation=None)
    if shorter < minimum:
        return dict(report, reason="too_short")
    if near_silence:
        return dict(report, reason="near_silence")
    limit = rate * max_lag_ms // 1000
    low = -min(limit, len(reference) - minimum)
    high = min(limit, len(capture) - minimum)
    report.update(search_min_lag_samples=low, search_max_lag_samples=high)
    scores = {}
    for lag in range(low, high + 1):
        score, _ = _lag_score(reference, capture, lag, screen=True)
        if score is not None:
            scores[lag] = abs(score)
    if not scores:
        return dict(report, reason="insufficient_variation")
    lag = max(scores, key=scores.__getitem__)
    best = scores[lag]
    report["screened_peak_abs_correlation"] = round(best, 6)
    if best < MIN_CORRELATION:
        return dict(report, reason="low_correlation")
    # Ignore the immediate shoulder of the best peak, but retain other local maxima
    # even within 0.5 ms, as well as all competitors outside that radius.
    radius = rate // 2000
    rival = max((other for other, score in scores.items()
                 if abs(other - lag) > radius or (
                     abs(other - lag) > 1
                     and score >= scores.get(other - 1, 0) and score >= scores.get(other + 1, 0)
                 )), key=scores.__getitem__, default=None)
    if rival is not None:
        report["screened_rival_abs_correlation"] = round(scores[rival], 6)
        if best - scores[rival] < MIN_PEAK_MARGIN:
            return dict(report, reason="ambiguous_peak")
    if lag in (low, high):
        return dict(report, reason="search_boundary")
    confirmed, overlap = _lag_score(reference, capture, lag, screen=False)
    if confirmed is None or abs(confirmed) < MIN_CORRELATION:
        return dict(report, reason="unconfirmed_peak")
    if not _has_active_overlap(reference, capture, lag, overlap, rate * MIN_ACTIVE_MS // 1000):
        return dict(report, reason="insufficient_activity")
    # Confirm the selected lag and inspect its nearest neighbors and best screened
    # competitor at full rate before publishing any lag.
    for other in (lag - 1, lag + 1, rival):
        if other is not None:
            score, _ = _lag_score(reference, capture, other, screen=False)
            if score is not None:
                gap = abs(confirmed) - abs(score)
                if gap < (MIN_PEAK_MARGIN if other == rival else 1e-9):
                    return dict(report, reason="ambiguous_peak")
    return dict(report, status="estimated", lag_samples=lag, lag_ms=round(lag * 1000 / rate, 6),
                overlap_samples=overlap, correlation=round(confirmed, 6))


def analyze_wavs(reference_path: str | Path, capture_path: str | Path, max_lag_ms: int = DEFAULT_MAX_LAG_MS) -> dict:
    """Summarize two supplied WAVs; a positive lag means the capture is later."""
    if type(max_lag_ms) is not int or not 1 <= max_lag_ms <= MAX_LAG_MS:
        raise ValueError(f"max lag must be an integer between 1 and {MAX_LAG_MS} ms")
    rate, reference = _read_input(reference_path, "reference")
    capture_rate, capture = _read_input(capture_path, "capture")
    if rate != capture_rate:
        raise ValueError("reference and capture sample rates must match")
    reference_levels = _levels(reference, rate)
    capture_levels = _levels(capture, rate)
    return {
        "schema_version": 1,
        "mode": "offline_wav_pair",
        "sample_rate_hz": rate,
        "reference": reference_levels,
        "capture": capture_levels,
        "alignment": _alignment(reference, capture, rate, max_lag_ms,
                                reference_levels["near_silence"] or capture_levels["near_silence"]),
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Offline PCM audio probe", allow_abbrev=False)
    commands = parser.add_subparsers(dest="command", required=True)
    offline = commands.add_parser("analyze-wav", help="analyze two local PCM WAV files", allow_abbrev=False)
    offline.add_argument("--reference", required=True, metavar="WAV")
    offline.add_argument("--capture", required=True, metavar="WAV")
    offline.add_argument("--max-lag-ms", type=int, default=DEFAULT_MAX_LAG_MS, metavar="MS",
                         help=f"search in both directions (1–{MAX_LAG_MS}, default {DEFAULT_MAX_LAG_MS})")
    args = parser.parse_args(argv)
    try:
        summary = analyze_wavs(args.reference, args.capture, args.max_lag_ms)
        status = 0
    except ValueError as error:
        summary = {"schema_version": 1, "mode": "offline_wav_pair", "error": str(error)}
        status = 2
    print(json.dumps(summary, sort_keys=True, separators=(",", ":"), allow_nan=False))
    return status


if __name__ == "__main__":
    raise SystemExit(main())
