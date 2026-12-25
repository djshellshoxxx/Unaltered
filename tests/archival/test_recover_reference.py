"""Tests for the independent archival QR recovery reference implementation."""
import hashlib
import importlib.util
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("archival_recovery", ROOT / "scripts/recover-archival-qr.py")
assert spec and spec.loader
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def make_frames(receipt: bytes, chunk_size: int = 53) -> list[bytes]:
    digest = hashlib.sha256(receipt).digest()
    proof_id = hashlib.sha256(b"UNALTERED-OTS-QR/1\x00" + receipt).digest()[:16]
    parts = [receipt[i:i + chunk_size] for i in range(0, len(receipt), chunk_size)]
    frames = []
    for index, part in enumerate(parts):
        header = bytearray(80)
        header[:8] = b"UOTSQR01"
        header[8] = 1
        header[12:28] = proof_id
        struct.pack_into(">IIII", header, 28, index, len(parts), len(receipt), len(receipt))
        header[44:76] = digest
        struct.pack_into(">I", header, 76, len(part))
        frames.append(bytes(header) + part)
    return frames


class RecoveryTests(unittest.TestCase):
    def test_cross_language_golden_vector(self):
        lines = (ROOT / 'tests/archival/golden-v1.hex').read_text().splitlines()
        frame = bytes.fromhex(''.join(line for line in lines if not line.startswith('#')))
        receipt = bytes([0, 255, 1, 128, 42, 10])
        self.assertEqual(make_frames(receipt), [frame])
        self.assertEqual(module.recover([frame]), receipt)

    def test_roundtrip_and_reordering(self):
        for length in (1, 80, 200, 1000):
            receipt = bytes((i * 31 + 7) % 256 for i in range(length))
            self.assertEqual(module.recover(make_frames(receipt)[::-1]), receipt)

    def test_corruption_and_missing_frames(self):
        frames = make_frames(bytes(range(200)))
        with self.assertRaises(ValueError):
            module.recover(frames[1:])
        corrupted = frames.copy()
        corrupted[0] = corrupted[0][:-1] + bytes([corrupted[0][-1] ^ 1])
        with self.assertRaises(ValueError):
            module.recover(corrupted)

    def test_invalid_version_and_duplicate(self):
        frames = make_frames(bytes(range(100)))
        broken = bytearray(frames[0])
        broken[8] = 2
        with self.assertRaises(ValueError):
            module.recover([bytes(broken), *frames[1:]])
        self.assertEqual(module.recover([frames[0], frames[0], *frames[1:]]), bytes(range(100)))

class CommandLineTests(unittest.TestCase):
    def run_cli(self, *args):
        return subprocess.run([sys.executable, str(ROOT / "scripts/recover-archival-qr.py"), *map(str, args)],
                              capture_output=True, text=True)

    def test_exit_codes_messages_and_no_overwrite(self):
        receipt = bytes(range(200))
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            paths = []
            for index, frame in enumerate(make_frames(receipt)):
                paths.append(root / f"frame-{index}.bin")
                paths[-1].write_bytes(frame)
            out = root / "out.ots"

            missing = self.run_cli(*paths[1:], "-o", out)
            self.assertEqual(missing.returncode, 1)
            self.assertIn("Missing frames", missing.stderr)
            self.assertFalse(out.exists())

            done = self.run_cli(*paths, "-o", out)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertEqual(out.read_bytes(), receipt)
            self.assertIn("not been verified", done.stdout)

            out.write_bytes(b"keep me")
            again = self.run_cli(*paths, "-o", out)
            self.assertEqual(again.returncode, 3)
            self.assertIn("already exists", again.stderr)
            self.assertEqual(out.read_bytes(), b"keep me")

            absent = self.run_cli(root / "absent.bin", "-o", root / "x.ots")
            self.assertEqual(absent.returncode, 2)
            (root / "big.bin").write_bytes(bytes(2954))
            big = self.run_cli(root / "big.bin", "-o", root / "x.ots")
            self.assertEqual(big.returncode, 2)
            unwritable = self.run_cli(*paths, "-o", root / "no-such-folder" / "x.ots")
            self.assertEqual(unwritable.returncode, 3)
            for result in (missing, again, absent, big, unwritable):
                self.assertNotIn("Traceback", result.stderr)

    def test_a_failed_write_leaves_no_partial_output(self):
        try:
            import resource
        except ImportError:
            self.skipTest("needs POSIX file size limits")
        receipt = bytes(range(200))
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            paths = []
            for index, frame in enumerate(make_frames(receipt)):
                paths.append(root / f"frame-{index}.bin")
                paths[-1].write_bytes(frame)
            out = root / "out.ots"
            limited = subprocess.run(
                [sys.executable, "-B", str(ROOT / "scripts/recover-archival-qr.py"), *map(str, paths), "-o", str(out)],
                capture_output=True, text=True,
                preexec_fn=lambda: resource.setrlimit(resource.RLIMIT_FSIZE, (100, 100)))
            self.assertEqual(limited.returncode, 3, limited.stderr)
            self.assertFalse(out.exists())
            self.assertNotIn("Traceback", limited.stderr)


if __name__ == "__main__":
    unittest.main()
