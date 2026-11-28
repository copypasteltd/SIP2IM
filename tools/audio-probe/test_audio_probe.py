import contextlib
import io
import json
from pathlib import Path
import random
import struct
import tempfile
import unittest
import wave

from audio_probe import analyze_wavs, main, rms, sine_frame


class OfflineAudioProbeTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent)
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        rng = random.Random(4367)
        self.signal = [2 * rng.randint(-5000, 5000) for _ in range(1200)]

    def wav(self, name, samples, *, rate=8000, channels=1):
        path = self.root / name
        with wave.open(str(path), "wb") as stream:
            stream.setnchannels(channels)
            stream.setsampwidth(2)
            stream.setframerate(rate)
            stream.writeframes(struct.pack(f"<{len(samples)}h", *samples))
        return path

    def test_delayed_scaled_dc_offset_and_inverted_signal(self):
        for rate in (8000, 16000, 48000):
            with self.subTest(rate=rate):
                rng = random.Random(4367 + rate)
                signal = [2 * rng.randint(-5000, 5000) for _ in range(1200 * rate // 8000)]
                delay = 117 * rate // 8000
                reference = self.wav("reference.wav", signal, rate=rate)
                capture = self.wav("capture.wav", [0] * delay + [250 - sample // 2 for sample in signal], rate=rate)
                forward = analyze_wavs(reference, capture, 35)
                self.assertEqual(forward, analyze_wavs(reference, capture, 35))
                self.assertEqual(forward["sample_rate_hz"], rate)
                self.assertEqual(forward["alignment"]["status"], "estimated")
                self.assertEqual(forward["alignment"]["lag_samples"], delay)
                self.assertEqual(forward["alignment"]["lag_ms"], 14.625)
                self.assertEqual(forward["alignment"]["correlation"], -1.0)
                self.assertLess(forward["capture"]["rms"], forward["reference"]["rms"])
                reverse = analyze_wavs(capture, reference, 35)["alignment"]
                self.assertEqual(reverse["status"], "estimated")
                self.assertEqual(reverse["lag_samples"], -delay)

    def test_silence_short_periodic_unrelated_and_boundary_remain_undetermined(self):
        reference = self.wav("reference.wav", self.signal)
        periodic = self.wav("periodic.wav", [0, 3000, 5000, 3000, 0, -3000, -5000, -3000] * 150)
        rng = random.Random(9251)
        cases = [
            (reference, self.wav("short.wav", self.signal[:639]), 35, "too_short"),
            (reference, self.wav("empty.wav", []), 35, "too_short"),
            (reference, self.wav("silent.wav", [0] * 1200), 35, "near_silence"),
            (reference, self.wav("dc.wav", [2000] * 1200), 35, "near_silence"),
            (reference, self.wav("near.wav", [32668, 32732] * 600), 35, "near_silence"),
            (periodic, self.wav("periodic-copy.wav", [0, 3000, 5000, 3000, 0, -3000, -5000, -3000] * 150),
             35, "ambiguous_peak"),
            (reference, self.wav("other.wav", [rng.randint(-5000, 5000) for _ in self.signal]), 35,
             "low_correlation"),
            (reference, self.wav("edge.wav", [0] * 80 + self.signal), 10, "search_boundary"),
        ]
        for ref, cap, limit, reason in cases:
            with self.subTest(reason=reason, capture=cap.name):
                result = analyze_wavs(ref, cap, limit)["alignment"]
                self.assertEqual(result["status"], "undetermined")
                self.assertEqual(result["reason"], reason)
                self.assertIsNone(result["lag_samples"])
                self.assertIsNone(result["lag_ms"])
                self.assertIsNone(result["correlation"])

    def test_short_active_burst_with_long_silent_padding_is_not_a_delay_estimate(self):
        signal = [0] * 550 + self.signal[:96] + [0] * 554
        reference = self.wav("reference.wav", signal)
        capture = self.wav("capture.wav", signal)
        result = analyze_wavs(reference, capture, 1)
        self.assertFalse(result["reference"]["near_silence"])
        self.assertEqual(result["alignment"]["status"], "undetermined")
        self.assertEqual(result["alignment"]["reason"], "insufficient_activity")
        self.assertIsNone(result["alignment"]["lag_samples"])

    def test_rails_and_existing_pcm_helpers(self):
        reference = self.wav("reference.wav", self.signal)
        capture = self.wav("clip.wav", [-32768, 32767, -32767, 32766] * 300)
        levels = analyze_wavs(reference, capture, 35)["capture"]
        self.assertEqual(levels["rail_samples"], 600)
        self.assertEqual(levels["rail_fraction"], 0.5)
        self.assertEqual(levels["peak_abs"], 32768)
        self.assertFalse(levels["near_silence"])
        self.assertEqual(len(sine_frame()), 1920)
        self.assertAlmostEqual(rms(sine_frame()), 7071, delta=2)
        self.assertEqual(rms(b""), 0.0)
        with self.assertRaises(ValueError):
            rms(b"x")

    def test_rejects_invalid_wav_format_mismatch_length_and_path(self):
        reference = self.wav("reference.wav", self.signal)
        valid = reference.read_bytes()
        cases = [
            (self.wav("stereo.wav", self.signal, channels=2), "mono signed 16-bit PCM"),
            (self.wav("unsupported.wav", self.signal, rate=44100), "supported WAV sample rates"),
            (self.wav("mismatch.wav", self.signal, rate=16000), "sample rates must match"),
            (self.wav("too-long.wav", [0] * 80001), "10-second limit"),
            ("https://example.invalid/audio.wav", "local regular WAV"),
            (r"\\example.invalid\share\audio.wav", "local regular WAV"),
        ]
        truncated = self.root / "truncated.wav"
        truncated.write_bytes(valid[:-1])
        cases.append((truncated, "RIFF/WAVE"))
        malformed_bytes = bytearray(valid)
        struct.pack_into("<I", malformed_bytes, 40, len(valid) - 45)  # Odd data length, same total including pad.
        odd = self.root / "odd.wav"
        odd.write_bytes(malformed_bytes)
        cases.append((odd, "whole-sample"))
        malformed_bytes = bytearray(valid)
        struct.pack_into("<I", malformed_bytes, 28, 1)  # Invalid byte rate.
        invalid_rate = self.root / "invalid-byte-rate.wav"
        invalid_rate.write_bytes(malformed_bytes)
        cases.append((invalid_rate, "mono signed 16-bit PCM"))
        compressed = self.root / "not-pcm.wav"
        compressed.write_bytes(valid[:20] + b"\x03\x00" + valid[22:])
        cases.append((compressed, "mono signed 16-bit PCM"))
        oversized = self.root / "oversized.wav"
        oversized.write_bytes(bytes(1_025_537))
        cases.append((oversized, "WAV file exceeds the byte limit"))
        overhead = self.root / "oversized-metadata.wav"
        metadata = b"JUNK" + struct.pack("<I", 65536) + bytes(65536)
        overhead.write_bytes(valid[:4] + struct.pack("<I", len(valid) + len(metadata) - 8) + valid[8:] + metadata)
        cases.append((overhead, "WAV container overhead exceeds the byte limit"))
        for path, message in cases:
            with self.subTest(path=path):
                with self.assertRaisesRegex(ValueError, message):
                    analyze_wavs(reference, path)
        for limit in (False, 0, 501):
            with self.subTest(limit=limit):
                with self.assertRaisesRegex(ValueError, "max lag"):
                    analyze_wavs(reference, reference, limit)

    def test_cli_emits_repeatable_json_without_input_paths_or_samples(self):
        reference = self.wav("reference-name-not-in-summary.wav", self.signal)
        capture = self.wav("capture-name-not-in-summary.wav", [0] * 117 + self.signal)
        args = ["analyze-wav", "--reference", str(reference), "--capture", str(capture), "--max-lag-ms", "35"]
        outputs = []
        for _ in range(2):
            with contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(main(args), 0)
            outputs.append(out.getvalue())
        self.assertEqual(outputs[0], outputs[1])
        payload = json.loads(outputs[0])
        self.assertEqual(payload["mode"], "offline_wav_pair")
        self.assertEqual(payload["schema_version"], 1)
        self.assertEqual(payload["alignment"]["lag_samples"], 117)
        for channel in ("reference", "capture"):
            self.assertEqual(set(payload[channel]), {
                "samples", "duration_ms", "rms", "ac_rms", "peak_abs", "near_silence", "rail_samples", "rail_fraction",
            })
            self.assertIsInstance(payload[channel]["samples"], int)
        for path in (reference, capture):
            self.assertNotIn(path.name, outputs[0])
        args[4] = str(self.root / "missing-private-name.wav")
        with contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(main(args), 2)
        self.assertEqual(json.loads(out.getvalue()), {
            "schema_version": 1, "mode": "offline_wav_pair", "error": "capture: could not read local WAV file",
        })


if __name__ == "__main__":
    unittest.main()
