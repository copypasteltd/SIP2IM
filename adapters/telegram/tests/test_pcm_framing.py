import struct
import unittest

from voipgw_tg.pcm_framing import finish_pcm, split_pcm


class PcmFramingTests(unittest.TestCase):
    def test_frame_sizes_and_little_endian_bytes(self):
        samples = [-32768, -1, 0, 1, 32767] * 384
        pcm = struct.pack("<1920h", *samples)
        self.assertEqual(pcm[:10], b"\x00\x80\xff\xff\x00\x00\x01\x00\xff\x7f")
        for duration, size, count in ((10, 960, 4), (20, 1920, 2)):
            frames, pending = split_pcm(b"", pcm, duration)
            self.assertEqual([len(frame) for frame in frames], [size] * count)
            self.assertEqual(b"".join(frames), pcm)
            finish_pcm(pending)

    def test_arbitrary_chunk_boundaries_preserve_all_bytes(self):
        pcm = bytes(range(256)) * 12 + b"\xaa"
        for duration in (10, 20):
            for step in (1, 7, 959, 960, 961, 1921):
                frames, pending = [], b""
                for start in range(0, len(pcm), step):
                    ready, pending = split_pcm(pending, pcm[start:start + step], duration)
                    frames.extend(ready)
                self.assertEqual(b"".join(frames) + pending, pcm)
                self.assertLess(len(pending), 96 * duration)
                with self.assertRaises(ValueError):
                    finish_pcm(pending)

    def test_partial_sample_and_frame_are_not_silently_lost(self):
        for tail in (b"\x7f", b"\x01\x80", b"x" * 1919):
            frames, pending = split_pcm(b"", tail, 20)
            self.assertEqual(frames, ())
            self.assertEqual(pending, tail)
            with self.assertRaises(ValueError):
                finish_pcm(pending)
        frames, pending = split_pcm(b"\x34", b"\x12" + b"\x00" * 1918, 20)
        self.assertEqual(frames[0][:2], b"\x34\x12")
        finish_pcm(pending)

    def test_invalid_inputs_and_empty_stream(self):
        self.assertEqual(split_pcm(b"", b"", 10), ((), b""))
        finish_pcm(b"")
        for duration in (0, 11, 30, True, 10.0):
            with self.assertRaises(ValueError):
                split_pcm(b"", b"", duration)
        with self.assertRaises(ValueError):
            split_pcm(b"x" * 960, b"", 10)
        with self.assertRaises(TypeError):
            split_pcm(b"", bytearray(b"x"), 10)
        with self.assertRaises(TypeError):
            finish_pcm(None)


if __name__ == "__main__":
    unittest.main()
