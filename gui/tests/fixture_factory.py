"""在测试运行时合成小型音频夹具，仓库不提交任何真实/商业音频或封面。"""

from __future__ import annotations

import io
import subprocess
import tempfile
import wave
from pathlib import Path

from mutagen.flac import FLAC, Picture
from mutagen.id3 import ID3, TALB, TIT2, TPE1
from PIL import Image

APP_DIR = Path(__file__).resolve().parent.parent
FIXTURES = APP_DIR / "test_results" / "_fixtures"


def _cover_bytes(fmt: str) -> bytes:
    image = Image.effect_noise((800, 800), 38).convert("RGB")
    buffer = io.BytesIO()
    image.save(buffer, format=fmt)
    return buffer.getvalue()


def _write_silent_wav(path: Path, seconds: float = 0.45) -> None:
    rate = 44100
    frames = int(rate * seconds)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(b"\x00\x00" * frames)


def _ffmpeg(*args: str) -> None:
    process = subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args],
        capture_output=True, text=True, timeout=60,
    )
    if process.returncode != 0:
        raise RuntimeError("ffmpeg fixture generation failed: " + process.stderr[-500:])


def _musicex_tail(song_id: int, mid: str, filename: str) -> bytes:
    def fixed(text: str, width: int) -> bytes:
        raw = text.encode("utf-16le")
        return raw + b"\x00" * (width - len(raw))

    meta = (
        song_id.to_bytes(4, "little") + b"\x00" * 8 + fixed(mid, 60)
        + fixed(filename, 100) + b"\x00" * 4
    )
    return meta + (0xC0).to_bytes(4, "little") + (1).to_bytes(4, "little") + b"musicex\x00"


def ensure_fixtures(directory: Path | None = None) -> Path:
    """生成测试夹具：带标签无封面 MP3、带内嵌 PNG 的 FLAC、合成 musicex 尾部。"""
    target = Path(directory) if directory else FIXTURES
    target.mkdir(parents=True, exist_ok=True)
    flac_path = target / "embedded_cover.flac"
    tagged_path = target / "tagged_no_cover.mp3"
    musicex_path = target / "synthetic_musicex_only.mgg"
    if flac_path.is_file() and tagged_path.is_file() and musicex_path.is_file():
        return target
    with tempfile.TemporaryDirectory(prefix="mw-fixtures-") as tmp:
        wav = Path(tmp) / "silence.wav"
        _write_silent_wav(wav)
        _ffmpeg("-i", str(wav), "-c:a", "flac", str(flac_path))
        audio = FLAC(str(flac_path))
        picture = Picture()
        picture.data = _cover_bytes("PNG")
        picture.type = 3
        picture.mime = "image/png"
        picture.width = picture.height = 800
        picture.depth = 24
        audio.add_picture(picture)
        audio.save()

        tagged_tmp = Path(tmp) / "tagged.mp3"
        _ffmpeg("-i", str(wav), "-c:a", "libmp3lame", "-q:a", "6", str(tagged_tmp))
        tags = ID3()
        tags.add(TIT2(encoding=3, text=["稻香"]))
        tags.add(TPE1(encoding=3, text=["周杰伦"]))
        tags.add(TALB(encoding=3, text=["魔杰座"]))
        tags.save(str(tagged_tmp), v2_version=3)
        tagged_path.write_bytes(tagged_tmp.read_bytes())

    musicex_path.write_bytes(b"\x5a" * 4096 + _musicex_tail(123, "0039MnYb0qxYhV", "synthetic_musicex_only.mgg"))
    return target


if __name__ == "__main__":
    print(ensure_fixtures())
