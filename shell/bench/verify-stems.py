"""Check generated ZIPs with Python's standard library, independent of the JS reader."""

import hashlib
import struct
import subprocess
import tempfile
import zipfile
import zlib
from pathlib import Path

SCRIPT = Path(__file__).with_name("stems-zip.js")
RATE = 24_000


def timestamp(ms):
    return f"{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02},{ms % 1000:03}"


def pcm(index, length):
    cycle = b"".join(struct.pack("<h", (i - 60) * 200) for i in range(120 + index))
    return (cycle * (length // len(cycle) + 1))[:length]


def verify(archive, long):
    names = ["旁白", "林夏", "安娜·李"] if long else [f"角色{i}" for i in range(10)]
    wavs = [f"{i:02}-{name}.wav" for i, name in enumerate(names, 1)]
    count, step = (60, 7000) if long else (10, 12000)
    slots = []
    cues = []
    for i in range(count):
        gap = 250 if long and i < count - 1 else 0
        speaker = i % len(names)
        slots.append((speaker, (step - gap) * 48, gap * 48))
        text = (names[speaker] + "：" if long else "") + f"第{i + 1}段。"
        cues.append(f"{i + 1}\r\n{timestamp(i * step)} --> {timestamp((i + 1) * step - gap)}\r\n{text}")
    subtitles = ("\r\n\r\n".join(cues) + "\r\n").encode()
    size = count * step * 48
    header = struct.pack("<4sI8sIHHIIHH4sI", b"RIFF", size + 36, b"WAVEfmt ", 16,
                         1, 1, RATE, RATE * 2, 2, 16, b"data", size)
    with zipfile.ZipFile(archive) as z:
        assert z.namelist() == wavs + ["chapter.srt"]
        for role, info in enumerate(z.infolist()):
            assert info.compress_type == zipfile.ZIP_STORED and info.flag_bits & 0x800
            if role == len(names):
                assert z.read(info) == subtitles and info.CRC == zlib.crc32(subtitles)
                continue
            assert info.file_size == len(header) + size
            with z.open(info) as member:
                assert member.read(len(header)) == header
                crc = zlib.crc32(header)
                for i, (speaker, length, gap) in enumerate(slots):
                    expected = (pcm(i, length) if speaker == role else bytes(length)) + bytes(gap)
                    assert member.read(len(expected)) == expected, (info.filename, i)
                    crc = zlib.crc32(expected, crc)
                assert not member.read(1) and crc == info.CRC


def run(long):
    hashes = []
    for mode in ("--blob", "--direct"):
        args = ["node", str(SCRIPT), "--emit", mode] + (["--long"] if long else [])
        with tempfile.TemporaryFile() as archive:
            subprocess.run(args, check=True, stdout=archive, timeout=60)
            size = archive.tell()
            archive.seek(0)
            hashes.append(hashlib.file_digest(archive, "sha256").hexdigest())
            archive.seek(0)
            verify(archive, long)
    assert hashes[0] == hashes[1]
    print(f"PASS {420 if long else 120}s / {size} bytes / ZIP, CRC, WAV, PCM & SRT / {hashes[0]}")


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run without -O so all verification assertions remain active.")
    run(False)
    run(True)
