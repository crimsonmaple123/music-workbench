#!/usr/bin/env python3
"""QQ / 网易云 / 酷狗 封面获取器 · 独立版核心（v0.2）。

特性：
  * 三来源公开接口搜索，不改写、不上传音频，不需要登录；
  * 默认取每首歌真正可得的最高原生清晰度：
      - QQ：1500→1200→800→500→300，记录实际像素（1500 档可能实际为 1477）；
      - 网易云：picUrl 裸原图，实测不同歌曲 730～5000 不等，格式以 Pillow 为准；
      - 酷狗：union_cover 去掉 {size}/ 取原始路径；明确不把 CDN 插值放大当“更高清”；
  * 用户可选最大边上限；上限处理始终从原图本地 Lanczos 缩小，不放大；
  * 已存在低清封面时，新封面像素更高会自动升级；相同或更低则幂等跳过；
  * 网络封面按 来源/资源原图 缓存到 cache/covers_v2，并保存实际尺寸/格式元数据。

依赖：Python 3.10+、Pillow、mutagen；GUI 额外依赖 tkinterdnd2。
"""

from __future__ import annotations

import base64
import concurrent.futures
import hashlib
import html
import io
import json
import os
import re
import tempfile
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Iterable

from PIL import Image, UnidentifiedImageError
from mutagen import File as MutagenFile
from mutagen.flac import Picture as FlacPicture

APP_NAME = "QQ 音乐封面获取器"
APP_VERSION = "0.2.0-test"

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
PROVIDER_ORDER = ("qq", "netease", "kugou")
PROVIDER_NAMES = {"qq": "QQ音乐", "netease": "网易云", "kugou": "酷狗"}

QQ_DETAIL_URL = "https://c.y.qq.com/v8/fcg-bin/fcg_play_single_song.fcg"
QQ_SEARCH_URL = "https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg"
QQ_COVER_URL = "https://y.gtimg.cn/music/photo_new/T002R{size}x{size}M000{album_mid}.jpg"
QQ_TIERS = (1500, 1200, 800, 500, 300)

NETEASE_SEARCH_URL = "https://music.163.com/api/cloudsearch/pc"
NETEASE_DETAIL_URL = "https://music.163.com/api/song/detail"

KUGOU_SEARCH_URLS = (
    "https://mobiles.kugou.com/api/v3/search/song",
    "https://mobileservice.kugou.com/api/v3/search/song",
)
KUGOU_FALLBACK_TIERS = (800, 480, 400, 240)

PLAIN_AUDIO_EXTS = {".mp3", ".flac", ".m4a", ".ogg", ".oga"}
MUSICEX_EXTS = {
    ".mgg", ".mgg0", ".mgg1", ".mggl", ".mflac", ".mflac0", ".mflac1",
    ".mflach", ".mflacl", ".mflacm", ".mmp4",
}
SUPPORTED_EXTS = PLAIN_AUDIO_EXTS | MUSICEX_EXTS

ORIGINAL = "original"
QUALITY_CHOICES: tuple[str | int, ...] = (ORIGINAL, 1500, 1200, 800, 500, 300)
DEFAULT_QUALITY: str | int = ORIGINAL
MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024


class CoverError(Exception):
    """可直接展示给用户的封面获取错误。"""


@dataclass
class ImageInfo:
    width: int
    height: int
    format: str
    mime: str
    size_bytes: int


@dataclass
class SongCandidate:
    provider: str
    track_id: str
    name: str
    singer: str
    album: str = ""
    duration_ms: int = 0
    cover_ref: str = ""             # 网易云原始 picUrl / 酷狗 union_cover 模板；QQ为空

    @property
    def song_mid(self) -> str:
        """兼容旧代码：仅 QQ 的 track_id 是 songmid。"""
        return self.track_id if self.provider == "qq" else ""

    @property
    def provider_name(self) -> str:
        return PROVIDER_NAMES.get(self.provider, self.provider)


@dataclass
class SearchBatch:
    keyword: str
    providers: list[str]
    results: list[SongCandidate]
    errors: dict[str, str] = field(default_factory=dict)

    def counts(self) -> dict[str, int]:
        out = {p: 0 for p in self.providers}
        for item in self.results:
            out[item.provider] = out.get(item.provider, 0) + 1
        return out


@dataclass
class SongInfo:
    song_mid: str
    title: str
    artists: str
    album_mid: str
    album_name: str


@dataclass
class ResolvedTrack:
    provider: str
    track_id: str
    title: str
    artists: str
    album_name: str = ""
    cover_ref: str = ""             # QQ=album_mid；网易云=picUrl；酷狗=union_cover模板

    @property
    def asset_id(self) -> str:
        if self.provider == "qq":
            return self.cover_ref
        return sha256_text(normalize_provider_ref(self.provider, self.cover_ref))[:24]


@dataclass
class CoverImage:
    data: bytes
    width: int
    height: int
    format: str
    mime: str
    url: str
    source: str                     # network / cache / derived / embedded
    actual_tier: int | None = None
    provider: str = ""
    asset_id: str = ""
    native_width: int = 0
    native_height: int = 0

    @property
    def size_bytes(self) -> int:
        return len(self.data)


@dataclass
class LocalAudioInfo:
    title: str = ""
    artist: str = ""
    album: str = ""
    pictures: list[tuple[bytes, int]] = field(default_factory=list)


@dataclass
class FetchResult:
    ok: bool
    outcome: str                   # online / upgraded / embedded / existing / review / error
    message: str
    provider: str = ""
    track_id: str = ""
    title: str = ""
    artists: str = ""
    album_name: str = ""
    song_mid: str = ""
    album_mid: str = ""
    output_path: str = ""
    source: str = ""
    width: int = 0
    height: int = 0
    actual_tier: int | None = None
    url: str = ""
    upgraded: bool = False
    candidates: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


# ---------------------------------------------------------------------------
# 文本、图片与文件名工具
# ---------------------------------------------------------------------------

def sha256_text(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def normalize_text(value: str) -> str:
    text = unicodedata.normalize("NFKC", str(value or "")).casefold()
    return re.sub(r"[\s\u3000]+", "", text)


def _artist_parts(value: str) -> set[str]:
    raw = unicodedata.normalize("NFKC", str(value or "")).casefold()
    parts = re.split(r"[、,/&;；，]+|\s+(?:feat\.?|ft\.?|x)\s+", raw)
    return {normalize_text(p) for p in parts if normalize_text(p)}


def artist_matches(tag_artist: str, candidate_singer: str) -> bool:
    a, b = normalize_text(tag_artist), normalize_text(candidate_singer)
    if not a or not b:
        return False
    if a == b:
        return True
    if min(len(a), len(b)) >= 2 and (a in b or b in a):
        return True
    return bool(_artist_parts(tag_artist) & _artist_parts(candidate_singer))


def choose_candidate(
    candidates: list[SongCandidate], title: str, artist: str
) -> SongCandidate | None:
    """按文件标签严选搜索候选；宁可不选，也不把同名版本封面配错。"""
    tn, an = normalize_text(title), normalize_text(artist)
    best: tuple[int, int, SongCandidate] | None = None
    for order, candidate in enumerate(candidates):
        nn = normalize_text(candidate.name)
        title_score = 0
        if tn:
            if nn == tn:
                title_score = 6
            elif min(len(tn), len(nn)) >= 2 and (tn in nn or nn in tn) and abs(len(tn) - len(nn)) <= 6:
                title_score = 3
            else:
                continue
        if an:
            if not artist_matches(artist, candidate.singer):
                continue
            title_score += 4
        if title_score or not tn:
            candidate_key = (title_score, -order, candidate)
            if best is None or candidate_key[:2] > best[:2]:
                best = candidate_key
    return best[2] if best else None


def inspect_image(data: bytes, *, min_bytes: int = 1024, min_side: int = 100) -> ImageInfo:
    """Pillow 真正解码；以内容而不是 URL 后缀或 Content-Type 判断格式。"""
    if not data or len(data) < min_bytes:
        raise CoverError(f"图片数据过小（{len(data) if data else 0} 字节）")
    try:
        with Image.open(io.BytesIO(data)) as image:
            fmt = (image.format or "").upper()
            image.load()
            width, height = image.size
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError, Image.DecompressionBombError) as exc:
        raise CoverError(f"不是有效图片：{exc}") from exc
    if fmt not in {"JPEG", "PNG", "WEBP"}:
        raise CoverError(f"不支持的图片格式：{fmt or '未知'}")
    if width < min_side or height < min_side:
        raise CoverError(f"图片分辨率过低：{width}×{height}")
    mime = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}[fmt]
    return ImageInfo(width=width, height=height, format=fmt, mime=mime, size_bytes=len(data))


def sanitize_component(value: str, max_len: int = 100) -> str:
    text = unicodedata.normalize("NFC", str(value or ""))
    text = re.sub(r"[\x00-\x1f\x7f]", "", text)
    text = re.sub(r'[<>:"/\\|?*]', "_", text)
    text = re.sub(r"\s+", " ", text).strip(" .")
    if len(text) > max_len:
        text = text[:max_len].rstrip(" .")
    if not text:
        return "未命名"
    if text.upper() in {
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5",
        "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4",
        "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    }:
        text = "_" + text
    return text


def _format_extension(fmt: str) -> str:
    return {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp"}.get(fmt.upper(), ".jpg")


def _format_size(num: int) -> str:
    if num >= 1024 * 1024:
        return f"{num / 1024 / 1024:.2f} MB"
    return f"{num // 1024} KB"


# ---------------------------------------------------------------------------
# QQ musicex footer 与本地内嵌封面
# ---------------------------------------------------------------------------

def _read_utf16le_z(raw: bytes) -> str:
    usable = raw[: len(raw) - (len(raw) % 2)]
    chars: list[str] = []
    for i in range(0, len(usable), 2):
        unit = usable[i] | (usable[i + 1] << 8)
        if unit == 0:
            break
        chars.append(chr(unit))
    return "".join(chars).strip()


def read_musicex_footer(path: str | Path) -> dict[str, Any] | None:
    p = Path(path)
    try:
        with p.open("rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            if size < 16:
                return None
            f.seek(size - 4096 if size > 4096 else 0)
            tail = f.read(4096)
    except OSError:
        return None
    if not tail.endswith(b"musicex\x00") or len(tail) < 16:
        return None
    footer_size = int.from_bytes(tail[-16:-12], "little")
    version = int.from_bytes(tail[-12:-8], "little")
    if version != 1 or footer_size < 16 or footer_size > len(tail):
        return None
    meta = tail[len(tail) - footer_size : len(tail) - 16]
    if len(meta) < 0x48 + 100:
        return None
    song_mid = _read_utf16le_z(meta[0x0C : 0x0C + 60])
    media_filename = _read_utf16le_z(meta[0x48 : 0x48 + 100])
    if not song_mid or not re.fullmatch(r"[A-Za-z0-9]+", song_mid):
        return None
    return {"song_mid": song_mid, "media_filename": media_filename, "footer_size": footer_size}


def normalize_provider_ref(provider: str, ref: str) -> str:
    """规范化原图 URL（也用作缓存身份）；不请求网络。"""
    value = html.unescape(str(ref or "").strip()).replace("\\/", "/")
    if value.startswith("//"):
        value = "https:" + value
    if value.startswith("http://"):
        value = "https://" + value[len("http://"):]
    if provider == "netease":
        parts = urllib.parse.urlsplit(value)
        return urllib.parse.urlunsplit(("https", parts.netloc, parts.path, "", ""))
    if provider == "kugou":
        # {size}/ 整段删除才是原图；请求 2048/4096 可能只是服务端插值放大。
        value = re.sub(r"\{size\}/", "", value, count=1)
        value = value.replace("{size}", "")
        parts = urllib.parse.urlsplit(value)
        path = re.sub(r"/{2,}", "/", parts.path)
        return urllib.parse.urlunsplit(("https", parts.netloc, path, "", ""))
    return value


# ---------------------------------------------------------------------------
# 核心服务
# ---------------------------------------------------------------------------

class CoverService:
    def __init__(
        self,
        cache_dir: str | Path | None = None,
        output_dir: str | Path | None = None,
        *,
        timeout: float = 15.0,
        providers: Iterable[str] | None = None,
        overrides: dict[str, Any] | None = None,
    ) -> None:
        here = Path(__file__).resolve().parent
        self.cache_dir = Path(cache_dir) if cache_dir else here / "cache"
        self.output_dir = Path(output_dir) if output_dir else here / "封面下载"
        self.timeout = float(timeout)
        chosen = [p for p in (providers or PROVIDER_ORDER) if p in PROVIDER_ORDER]
        self.providers = chosen or list(PROVIDER_ORDER)
        self._song_cache: dict[str, SongInfo] = {}
        self._lock = threading.Lock()

    # ------------------------------------------------------------------ HTTP
    def _http_get(
        self,
        url: str,
        *,
        timeout: float | None = None,
        max_bytes: int = MAX_DOWNLOAD_BYTES,
        referer: str = "https://y.qq.com/",
    ) -> tuple[bytes, dict[str, str], str]:
        request = urllib.request.Request(
            url,
            headers={
                "User-Agent": USER_AGENT,
                "Referer": referer,
                "Accept": "*/*",
                "Accept-Language": "zh-CN,zh;q=0.9",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout or self.timeout) as response:
                status = getattr(response, "status", 200)
                if status != 200:
                    raise CoverError(f"HTTP {status}")
                data = response.read(max_bytes + 1)
                if len(data) > max_bytes:
                    raise CoverError("响应超过大小上限")
                headers = {k.lower(): v for k, v in response.headers.items()}
                return data, headers, response.geturl()
        except urllib.error.HTTPError as exc:
            code = exc.code
            exc.close()
            raise CoverError(f"HTTP {code}") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            reason = getattr(exc, "reason", exc)
            raise CoverError(f"网络请求失败：{reason}") from exc

    def _get_json(self, url: str, referer: str) -> dict[str, Any]:
        data, _headers, _final = self._http_get(url, max_bytes=8 * 1024 * 1024, referer=referer)
        try:
            value = json.loads(data.decode("utf-8", "replace"))
        except json.JSONDecodeError as exc:
            raise CoverError("曲库返回了无法解析的数据") from exc
        if not isinstance(value, dict):
            raise CoverError("曲库返回结构异常")
        return value

    # ------------------------------------------------------------ QQ 音乐
    def search_qq(self, keyword: str) -> list[SongCandidate]:
        params = {
            "format": "json", "inCharset": "utf8", "outCharset": "utf-8",
            "notice": "0", "platform": "yqq.json", "needNewCode": "0", "key": keyword,
        }
        payload = self._get_json(QQ_SEARCH_URL + "?" + urllib.parse.urlencode(params), "https://y.qq.com/")
        if payload.get("code") != 0:
            raise CoverError("QQ 音乐搜索接口返回异常")
        items = (((payload.get("data") or {}).get("song") or {}).get("itemlist") or [])
        result: list[SongCandidate] = []
        for item in items:
            mid = str(item.get("mid") or "").strip()
            if not mid or not re.fullmatch(r"[A-Za-z0-9]+", mid):
                continue
            result.append(SongCandidate(
                provider="qq", track_id=mid,
                name=html.unescape(str(item.get("name") or "").strip()),
                singer=html.unescape(str(item.get("singer") or "").strip()),
            ))
        return result

    # 兼容旧名称
    def search_suggestions(self, keyword: str) -> list[SongCandidate]:
        return self.search_qq(keyword)

    def resolve_qq_song(self, song_mid: str) -> SongInfo:
        song_mid = str(song_mid or "").strip()
        if not re.fullmatch(r"[A-Za-z0-9]+", song_mid):
            raise CoverError("QQ 歌曲 MID 格式无效")
        with self._lock:
            if song_mid in self._song_cache:
                return self._song_cache[song_mid]
        params = {
            "songmid": song_mid, "platform": "yqq", "format": "json",
            "needNewCode": "0", "new_json": "1",
        }
        payload = self._get_json(QQ_DETAIL_URL + "?" + urllib.parse.urlencode(params), "https://y.qq.com/")
        items = payload.get("data") if payload.get("code") == 0 else None
        if not isinstance(items, list) or not items:
            raise CoverError("QQ 曲库未返回该歌曲的信息")
        item = items[0] or {}
        album = item.get("album") or {}
        album_mid = str(album.get("mid") or "").strip()
        if not album_mid or not re.fullmatch(r"[A-Za-z0-9]+", album_mid):
            raise CoverError("QQ 曲库未返回有效的专辑 MID")
        singers = item.get("singer") or []
        artists = "、".join(
            str(s.get("name") or "").strip() for s in singers if isinstance(s, dict) and s.get("name")
        )
        info = SongInfo(
            song_mid=song_mid,
            title=html.unescape(str(item.get("title") or item.get("name") or "未命名").strip()),
            artists=html.unescape(artists) or "未知歌手",
            album_mid=album_mid,
            album_name=html.unescape(str(album.get("name") or "").strip()),
        )
        with self._lock:
            self._song_cache[song_mid] = info
        return info

    # 兼容旧名称
    def resolve_song(self, song_mid: str) -> SongInfo:
        return self.resolve_qq_song(song_mid)

    def _fetch_qq_original(self, album_mid: str) -> CoverImage:
        if not re.fullmatch(r"[A-Za-z0-9]+", str(album_mid or "")):
            raise CoverError("QQ 专辑 MID 格式无效")
        cached = self._load_cache("qq", album_mid, ORIGINAL)
        if cached is not None:
            return cached
        errors: list[str] = []
        for tier in QQ_TIERS:
            url = QQ_COVER_URL.format(size=tier, album_mid=album_mid)
            try:
                data, _headers, final_url = self._http_get(url, referer="https://y.qq.com/")
                info = inspect_image(data)
                cover = CoverImage(
                    data=data, width=info.width, height=info.height, format=info.format,
                    mime=info.mime, url=final_url or url, source="network",
                    actual_tier=tier, provider="qq", asset_id=album_mid,
                    native_width=info.width, native_height=info.height,
                )
                self._save_cache("qq", album_mid, ORIGINAL, cover)
                return cover
            except CoverError as exc:
                errors.append(f"{tier}px: {exc}")
        raise CoverError("QQ 封面获取失败（" + "；".join(errors) + "）")

    # ------------------------------------------------------------ 网易云
    def search_netease(self, keyword: str, limit: int = 10) -> list[SongCandidate]:
        limit = max(1, min(int(limit), 30))
        params = {"csrf_token": "", "s": keyword, "type": "1", "offset": "0", "limit": str(limit)}
        payload = self._get_json(
            NETEASE_SEARCH_URL + "?" + urllib.parse.urlencode(params), "https://music.163.com/"
        )
        songs = ((payload.get("result") or {}).get("songs") or [])
        result: list[SongCandidate] = []
        for song in songs[:limit]:
            track_id = str(song.get("id") or "").strip()
            if not track_id.isdigit():
                continue
            album = song.get("al") or {}
            artists = "、".join(
                str(a.get("name") or "").strip() for a in (song.get("ar") or []) if isinstance(a, dict) and a.get("name")
            )
            result.append(SongCandidate(
                provider="netease", track_id=track_id,
                name=html.unescape(str(song.get("name") or "").strip()),
                singer=html.unescape(artists) or "未知歌手",
                album=html.unescape(str(album.get("name") or "").strip()),
                duration_ms=int(song.get("dt") or 0),
                cover_ref=str(album.get("picUrl") or "").strip(),
            ))
        return result

    def _resolve_netease_ref(self, track_id: str, ref: str) -> str:
        if ref and str(ref).strip():
            return str(ref).strip()
        payload = self._get_json(
            NETEASE_DETAIL_URL + "?" + urllib.parse.urlencode({"ids": f"[{track_id}]"}),
            "https://music.163.com/",
        )
        songs = payload.get("songs") or []
        if not songs:
            raise CoverError("网易云未返回该歌曲详情")
        pic = ((songs[0] or {}).get("album") or {}).get("picUrl") or ""
        if not pic:
            raise CoverError("网易云该歌曲没有可用封面地址")
        return str(pic)

    def _fetch_netease_original(self, cover_ref: str) -> CoverImage:
        original_url = normalize_provider_ref("netease", cover_ref)
        if not original_url.startswith("https://"):
            raise CoverError("网易云封面地址无效")
        asset_id = sha256_text(original_url)[:24]
        cached = self._load_cache("netease", asset_id, ORIGINAL)
        if cached is not None:
            return cached
        data, _headers, final_url = self._http_get(original_url, referer="https://music.163.com/", timeout=max(self.timeout, 25))
        info = inspect_image(data)
        cover = CoverImage(
            data=data, width=info.width, height=info.height, format=info.format,
            mime=info.mime, url=final_url or original_url, source="network",
            actual_tier=None, provider="netease", asset_id=asset_id,
            native_width=info.width, native_height=info.height,
        )
        self._save_cache("netease", asset_id, ORIGINAL, cover)
        return cover

    # ------------------------------------------------------------ 酷狗
    def search_kugou(self, keyword: str, limit: int = 10) -> list[SongCandidate]:
        limit = max(1, min(int(limit), 30))
        params = {"format": "json", "keyword": keyword, "page": "1", "pagesize": str(limit), "showtype": "1"}
        payload: dict[str, Any] | None = None
        errors: list[str] = []
        for base in KUGOU_SEARCH_URLS:
            try:
                candidate_payload = self._get_json(base + "?" + urllib.parse.urlencode(params), "https://www.kugou.com/")
                if candidate_payload.get("status") == 1 and isinstance(candidate_payload.get("data"), dict):
                    payload = candidate_payload
                    break
                errors.append(f"{urllib.parse.urlsplit(base).netloc}: status={candidate_payload.get('status')}")
            except CoverError as exc:
                errors.append(f"{urllib.parse.urlsplit(base).netloc}: {exc}")
        if payload is None:
            raise CoverError("酷狗搜索失败（" + "；".join(errors) + "）")
        infos = ((payload.get("data") or {}).get("info") or [])
        result: list[SongCandidate] = []
        for item in infos[:limit]:
            track_id = str(item.get("hash") or "").strip()
            if not track_id:
                continue
            trans = item.get("trans_param") or {}
            template = str(trans.get("union_cover") or "").strip()
            result.append(SongCandidate(
                provider="kugou", track_id=track_id,
                name=html.unescape(str(item.get("songname") or "").strip()),
                singer=html.unescape(str(item.get("singername") or "").strip()) or "未知歌手",
                album=html.unescape(str(item.get("album_name") or "").strip()),
                duration_ms=int(item.get("duration") or 0) * 1000,
                cover_ref=template,
            ))
        return result

    def _fetch_kugou_original(self, template: str) -> CoverImage:
        template = html.unescape(str(template or "").strip()).replace("\\/", "/")
        if not template:
            raise CoverError("酷狗该候选没有封面地址")
        if template.startswith("//"):
            template = "https:" + template
        if template.startswith("http://"):
            template = "https://" + template[len("http://"):]
        original_url = normalize_provider_ref("kugou", template)
        asset_id = sha256_text(original_url)[:24]
        cached = self._load_cache("kugou", asset_id, ORIGINAL)
        if cached is not None:
            return cached
        errors: list[str] = []
        attempts: list[tuple[str, int | None]] = [(original_url, None)]
        if "{size}" in template:
            for tier in KUGOU_FALLBACK_TIERS:
                attempts.append((normalize_provider_ref("kugou", template.replace("{size}", str(tier))), tier))
        for url, tier in attempts:
            try:
                data, _headers, final_url = self._http_get(url, referer="https://www.kugou.com/", timeout=max(self.timeout, 25))
                info = inspect_image(data)
                cover = CoverImage(
                    data=data, width=info.width, height=info.height, format=info.format,
                    mime=info.mime, url=final_url or url, source="network",
                    actual_tier=tier, provider="kugou", asset_id=asset_id,
                    native_width=info.width, native_height=info.height,
                )
                self._save_cache("kugou", asset_id, ORIGINAL, cover)
                return cover
            except CoverError as exc:
                errors.append(f"{'原始路径' if tier is None else str(tier) + 'px'}: {exc}")
        raise CoverError("酷狗封面获取失败（" + "；".join(errors) + "）")

    # -------------------------------------------------------- v2 原图缓存
    def _cache_folder(self, provider: str, asset_id: str) -> Path:
        return self.cache_dir / "covers_v2" / provider / asset_id

    def _load_cache(self, provider: str, asset_id: str, tag: str) -> CoverImage | None:
        folder = self._cache_folder(provider, asset_id)
        image_path, meta_path = folder / f"{tag}.img", folder / f"{tag}.json"
        if not image_path.is_file() or not meta_path.is_file():
            return None
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            data = image_path.read_bytes()
            info = inspect_image(data)
            return CoverImage(
                data=data, width=info.width, height=info.height, format=info.format,
                mime=info.mime, url=str(meta.get("url") or ""), source="cache",
                actual_tier=meta.get("actual_tier"), provider=provider, asset_id=asset_id,
                native_width=int(meta.get("native_width") or info.width),
                native_height=int(meta.get("native_height") or info.height),
            )
        except Exception:
            for path in (image_path, meta_path):
                try:
                    path.unlink()
                except OSError:
                    pass
            return None

    def _save_cache(self, provider: str, asset_id: str, tag: str, cover: CoverImage) -> None:
        folder = self._cache_folder(provider, asset_id)
        folder.mkdir(parents=True, exist_ok=True)
        meta = {
            "provider": provider, "asset_id": asset_id, "tag": tag, "url": cover.url,
            "actual_tier": cover.actual_tier, "source": cover.source,
            "width": cover.width, "height": cover.height, "format": cover.format,
            "mime": cover.mime, "size_bytes": len(cover.data),
            "native_width": cover.native_width or cover.width,
            "native_height": cover.native_height or cover.height,
            "fetched_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        }
        image_path, meta_path = folder / f"{tag}.img", folder / f"{tag}.json"
        image_fd, image_tmp_name = tempfile.mkstemp(prefix=f"{tag}.", suffix=".img.tmp", dir=str(folder))
        meta_fd, meta_tmp_name = tempfile.mkstemp(prefix=f"{tag}.", suffix=".json.tmp", dir=str(folder))
        try:
            with os.fdopen(image_fd, "wb") as image_handle:
                image_handle.write(cover.data)
            with os.fdopen(meta_fd, "w", encoding="utf-8") as meta_handle:
                meta_handle.write(json.dumps(meta, ensure_ascii=False, indent=2) + "\n")
            os.replace(image_tmp_name, image_path)
            os.replace(meta_tmp_name, meta_path)
        finally:
            for leftover in (image_tmp_name, meta_tmp_name):
                try:
                    if os.path.exists(leftover):
                        os.remove(leftover)
                except OSError:
                    pass

    def _derive_capped(self, original: CoverImage, cap: int) -> CoverImage:
        cap = int(cap)
        if max(original.width, original.height) <= cap:
            return original
        tag = f"max{cap}"
        cached = self._load_cache(original.provider, original.asset_id, tag)
        if cached is not None:
            return cached
        with Image.open(io.BytesIO(original.data)) as source:
            source.load()
            image = source.copy()
        image.thumbnail((cap, cap), Image.Resampling.LANCZOS)
        fmt = original.format.upper()
        buffer = io.BytesIO()
        if fmt == "JPEG":
            if image.mode not in {"RGB", "L"}:
                image = image.convert("RGB")
            image.save(buffer, format="JPEG", quality=95, subsampling=0, optimize=True)
        elif fmt == "PNG":
            if image.mode not in {"RGB", "RGBA", "L", "LA", "P"}:
                image = image.convert("RGBA")
            image.save(buffer, format="PNG", optimize=True)
        else:
            if image.mode not in {"RGB", "RGBA"}:
                image = image.convert("RGBA")
            image.save(buffer, format="WEBP", quality=95, method=6)
        data = buffer.getvalue()
        info = inspect_image(data)
        derived = CoverImage(
            data=data, width=info.width, height=info.height, format=info.format,
            mime=info.mime, url=original.url, source="derived", actual_tier=cap,
            provider=original.provider, asset_id=original.asset_id,
            native_width=original.width, native_height=original.height,
        )
        self._save_cache(original.provider, original.asset_id, tag, derived)
        return derived

    def apply_quality(self, original: CoverImage, preferred: str | int = DEFAULT_QUALITY) -> CoverImage:
        if preferred is None or str(preferred).lower() == ORIGINAL:
            return original
        try:
            cap = int(preferred)
        except (TypeError, ValueError) as exc:
            raise CoverError(f"无效的封面档位：{preferred}") from exc
        if cap < 100:
            raise CoverError("封面最大边不能小于 100")
        return self._derive_capped(original, cap)

    # -------------------------------------------------------- 统一搜索/解析
    def search_provider(self, provider: str, keyword: str, limit: int = 10) -> list[SongCandidate]:
        if provider == "qq":
            return self.search_qq(keyword)
        if provider == "netease":
            return self.search_netease(keyword, limit)
        if provider == "kugou":
            return self.search_kugou(keyword, limit)
        raise CoverError(f"未知来源：{provider}")

    def search_all(
        self, keyword: str, providers: Iterable[str] | None = None, limit: int = 10
    ) -> SearchBatch:
        keyword = str(keyword or "").strip()
        if not keyword:
            raise CoverError("请输入歌名、歌手或“歌手 歌名”")
        selected = [p for p in (providers or self.providers) if p in PROVIDER_ORDER]
        if not selected:
            selected = list(PROVIDER_ORDER)
        by_provider: dict[str, list[SongCandidate]] = {}
        errors: dict[str, str] = {}
        with concurrent.futures.ThreadPoolExecutor(max_workers=len(selected), thread_name_prefix="cover-search") as pool:
            future_map = {pool.submit(self.search_provider, p, keyword, limit): p for p in selected}
            for future in concurrent.futures.as_completed(future_map):
                provider = future_map[future]
                try:
                    by_provider[provider] = future.result()
                except Exception as exc:
                    errors[provider] = str(exc) or type(exc).__name__
        results: list[SongCandidate] = []
        for provider in selected:
            results.extend(by_provider.get(provider, []))
        return SearchBatch(keyword=keyword, providers=selected, results=results, errors=errors)

    def resolve_candidate(self, candidate: SongCandidate) -> ResolvedTrack:
        if candidate.provider == "qq":
            info = self.resolve_qq_song(candidate.track_id)
            return ResolvedTrack(
                provider="qq", track_id=candidate.track_id, title=info.title,
                artists=info.artists, album_name=info.album_name, cover_ref=info.album_mid,
            )
        if candidate.provider == "netease":
            ref = self._resolve_netease_ref(candidate.track_id, candidate.cover_ref)
            return ResolvedTrack(
                provider="netease", track_id=candidate.track_id, title=candidate.name,
                artists=candidate.singer, album_name=candidate.album, cover_ref=ref,
            )
        if candidate.provider == "kugou":
            return ResolvedTrack(
                provider="kugou", track_id=candidate.track_id, title=candidate.name,
                artists=candidate.singer, album_name=candidate.album, cover_ref=candidate.cover_ref,
            )
        raise CoverError(f"未知来源：{candidate.provider}")

    def original_cover(self, provider: str, asset_id: str, cover_ref: str = "") -> CoverImage:
        if provider == "qq":
            return self._fetch_qq_original(asset_id)
        if provider == "netease":
            return self._fetch_netease_original(cover_ref)
        if provider == "kugou":
            return self._fetch_kugou_original(cover_ref)
        raise CoverError(f"未知来源：{provider}")

    def fetch_for_track(self, track: ResolvedTrack, preferred: str | int = DEFAULT_QUALITY) -> CoverImage:
        original = self.original_cover(track.provider, track.asset_id, track.cover_ref)
        return self.apply_quality(original, preferred)

    # 兼容旧接口：传 QQ album_mid
    def fetch_cover(self, album_mid: str, preferred: str | int = DEFAULT_QUALITY) -> CoverImage:
        return self.apply_quality(self._fetch_qq_original(album_mid), preferred)

    # -------------------------------------------------------- 本地封面读取
    def read_local_audio(self, path: str | Path) -> LocalAudioInfo:
        p = Path(path)
        try:
            easy = MutagenFile(str(p), easy=True)
        except Exception as exc:
            raise CoverError(f"无法读取音频标签：{exc}") from exc
        if easy is None:
            raise CoverError("不是可识别的普通音频文件；若为旧 QQ 加密格式，请先解密")
        tags = easy.tags or {}

        def first(key: str) -> str:
            try:
                value = tags.get(key)
            except Exception:
                value = None
            if isinstance(value, (list, tuple)):
                return str(value[0]).strip() if value else ""
            return str(value).strip() if value is not None else ""

        local = LocalAudioInfo(title=first("title"), artist=first("artist"), album=first("album"))
        try:
            raw = MutagenFile(str(p))
        except Exception:
            raw = None
        pictures: list[tuple[bytes, int]] = []
        if raw is not None:
            for picture in getattr(raw, "pictures", []) or []:
                try:
                    pictures.append((bytes(picture.data), int(getattr(picture, "type", 0) or 0)))
                except Exception:
                    pass
            raw_tags = getattr(raw, "tags", None)
            if raw_tags is not None:
                getall = getattr(raw_tags, "getall", None)
                if callable(getall):
                    try:
                        for frame in getall("APIC"):
                            pictures.append((bytes(frame.data), int(getattr(frame, "type", 0) or 0)))
                    except Exception:
                        pass
                try:
                    for cover in raw_tags.get("covr", []) or []:
                        pictures.append((bytes(cover), 3))
                except Exception:
                    pass
                try:
                    values = None
                    for key in ("metadata_block_picture", "METADATA_BLOCK_PICTURE"):
                        try:
                            values = raw_tags.get(key)
                        except Exception:
                            values = None
                        if values:
                            break
                    for encoded in values or []:
                        try:
                            if isinstance(encoded, str):
                                encoded = encoded.encode("ascii")
                            picture = FlacPicture(base64.b64decode(encoded))
                            pictures.append((bytes(picture.data), int(picture.type or 0)))
                        except Exception:
                            continue
                except Exception:
                    pass
        local.pictures = pictures
        return local

    def pick_best_picture(self, pictures: list[tuple[bytes, int]]) -> CoverImage | None:
        valid: list[tuple[bool, int, bytes, ImageInfo]] = []
        for data, picture_type in pictures:
            try:
                info = inspect_image(data)
            except CoverError:
                continue
            valid.append((picture_type == 3, info.width * info.height, data, info))
        if not valid:
            return None
        valid.sort(key=lambda item: (item[0], item[1]), reverse=True)
        _front, _area, data, info = valid[0]
        return CoverImage(
            data=data, width=info.width, height=info.height, format=info.format,
            mime=info.mime, url="embedded", source="embedded", actual_tier=None,
            provider="local", asset_id="embedded", native_width=info.width, native_height=info.height,
        )

    # -------------------------------------------------------------- 导出/升级
    def expected_output_path(self, title: str, artists: str, fmt: str = "JPEG") -> Path:
        base = sanitize_component(title or "未命名")
        artists_clean = sanitize_component(artists, 60) if artists and artists != "未知歌手" else ""
        if artists_clean:
            base = f"{base} - {artists_clean}"
        return self.output_dir / f"{base[:150]}.cover{_format_extension(fmt)}"

    def export_cover(
        self, cover: CoverImage, title: str, artists: str, *, overwrite: bool = False
    ) -> tuple[Path, bool]:
        target = self.expected_output_path(title, artists, cover.format)
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.is_file() and target.stat().st_size > 0 and not overwrite:
            return target, True
        fd, tmp_name = tempfile.mkstemp(prefix="cover_", suffix=".tmp", dir=str(target.parent))
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(cover.data)
            os.replace(tmp_name, target)
        finally:
            try:
                if os.path.exists(tmp_name):
                    os.remove(tmp_name)
            except OSError:
                pass
        return target, False

    @staticmethod
    def _existing_image_info(path: Path) -> ImageInfo | None:
        try:
            return inspect_image(path.read_bytes(), min_bytes=100)
        except Exception:
            return None

    # -------------------------------------------------------------- 业务入口
    def _online_result(
        self, track: ResolvedTrack, preferred: str | int, overwrite: bool, origin: str
    ) -> FetchResult:
        cover = self.fetch_for_track(track, preferred)
        target = self.expected_output_path(track.title, track.artists, cover.format)
        existing_info = self._existing_image_info(target) if target.is_file() else None
        upgrade = False
        if existing_info is not None and not overwrite:
            old_area = existing_info.width * existing_info.height
            new_area = cover.width * cover.height
            if new_area <= old_area:
                return FetchResult(
                    ok=True, outcome="existing",
                    message=f"已有 {existing_info.width}×{existing_info.height} {existing_info.format}，不低于本次结果，跳过",
                    provider=track.provider, track_id=track.track_id,
                    title=track.title, artists=track.artists, album_name=track.album_name,
                    output_path=str(target), source=origin, width=existing_info.width,
                    height=existing_info.height, url=cover.url,
                )
            upgrade = True
        output, existed = self.export_cover(cover, track.title, track.artists, overwrite=True)
        if upgrade and existing_info is not None:
            outcome = "upgraded"
            message = (
                f"已自动升级封面：{existing_info.width}×{existing_info.height} → "
                f"{cover.width}×{cover.height} {cover.format}，{_format_size(cover.size_bytes)}"
            )
        elif existed:
            outcome = "existing"
            message = f"封面已存在且本次选择未要求覆盖（{cover.width}×{cover.height}）"
        else:
            outcome = "online"
            if cover.source == "cache":
                prefix = "已从缓存读取原图"
            elif cover.source == "derived":
                prefix = f"已用原图本地缩小到最大边 {preferred}"
            else:
                prefix = "已在线获取最高清原图"
            message = f"{prefix}：{cover.width}×{cover.height} {cover.format}，{_format_size(cover.size_bytes)}"
        return FetchResult(
            ok=True, outcome=outcome, message=message, provider=track.provider, track_id=track.track_id,
            title=track.title, artists=track.artists, album_name=track.album_name,
            song_mid=track.track_id if track.provider == "qq" else "",
            album_mid=track.cover_ref if track.provider == "qq" else "",
            output_path=str(output), source=origin, width=cover.width, height=cover.height,
            actual_tier=cover.actual_tier, url=cover.url, upgraded=upgrade,
        )

    def fetch_candidate(
        self, candidate: SongCandidate, preferred: str | int = DEFAULT_QUALITY, *, overwrite: bool = False
    ) -> FetchResult:
        pname = candidate.provider_name
        try:
            track = self.resolve_candidate(candidate)
            return self._online_result(track, preferred, overwrite, f"{pname} · {'详情解析' if candidate.provider == 'qq' else '搜索选中'}")
        except CoverError as exc:
            return FetchResult(ok=False, outcome="error", message=str(exc), provider=candidate.provider, track_id=candidate.track_id)
        except Exception as exc:
            return FetchResult(ok=False, outcome="error", message=f"{type(exc).__name__}: {exc}", provider=candidate.provider, track_id=candidate.track_id)

    def fetch_preview_cover(self, candidate: SongCandidate, preferred: str | int = DEFAULT_QUALITY) -> CoverImage:
        """候选窗单击预览：与最终下载共用原图缓存/最高清逻辑。失败抛 CoverError。"""
        track = self.resolve_candidate(candidate)
        return self.fetch_for_track(track, preferred)

    def fetch_by_keyword(
        self, keyword: str, preferred: str | int = DEFAULT_QUALITY, *, overwrite: bool = False
    ) -> FetchResult:
        """兼容旧调用：快速取 QQ 首个候选；新 GUI 使用 search_all + 选择窗。"""
        try:
            candidates = self.search_qq(keyword)
            if not candidates:
                return FetchResult(ok=False, outcome="error", message="QQ 音乐搜索未返回歌曲候选")
            return self.fetch_candidate(candidates[0], preferred, overwrite=overwrite)
        except CoverError as exc:
            return FetchResult(ok=False, outcome="error", message=str(exc))
        except Exception as exc:
            return FetchResult(ok=False, outcome="error", message=f"{type(exc).__name__}: {exc}")

    def process_file(
        self, path: str | Path, preferred: str | int = DEFAULT_QUALITY, *, overwrite: bool = False,
        providers: Iterable[str] | None = None, limit: int = 10,
    ) -> FetchResult:
        p = Path(path)
        if not p.is_file():
            return FetchResult(ok=False, outcome="error", message="文件不存在或不可读")
        ext = p.suffix.lower()
        if ext not in SUPPORTED_EXTS:
            return FetchResult(ok=False, outcome="error", message=f"暂不支持的文件类型：{ext or '(无扩展名)'}")
        try:
            footer = read_musicex_footer(p)
            if footer:
                info = self.resolve_qq_song(footer["song_mid"])
                track = ResolvedTrack(
                    provider="qq", track_id=footer["song_mid"], title=info.title,
                    artists=info.artists, album_name=info.album_name, cover_ref=info.album_mid,
                )
                return self._online_result(track, preferred, overwrite, "musicex footer MID · QQ音乐最高清")
            if ext in MUSICEX_EXTS:
                return FetchResult(
                    ok=False, outcome="error",
                    message="未检测到 musicex V1 尾部；旧版加密文件请先解密，或把解密后的普通音频加入本工具",
                )
            local = self.read_local_audio(p)
            embedded = self.pick_best_picture(local.pictures)
            if embedded is not None:
                title = local.title or p.stem
                artists = local.artist
                output, existed = self.export_cover(embedded, title, artists, overwrite=overwrite)
                return FetchResult(
                    ok=True, outcome="existing" if existed else "embedded",
                    message=(
                        f"封面文件已存在（{embedded.width}×{embedded.height} {embedded.format}）"
                        if existed else
                        f"已从音频内嵌封面导出 {embedded.width}×{embedded.height} {embedded.format}，无需联网"
                    ),
                    provider="local", track_id="embedded", title=title, artists=artists,
                    album_name=local.album, output_path=str(output), source="音频内嵌封面",
                    width=embedded.width, height=embedded.height, url="embedded",
                )

            title = local.title.strip()
            artist = local.artist.strip()
            query = " ".join(part for part in (title, artist) if part).strip()
            if not query:
                query = re.sub(r"[_\s]+", " ", p.stem).strip()
            batch = self.search_all(query, providers=providers or self.providers, limit=limit)
            candidates = batch.results
            if not candidates:
                detail = "；".join(f"{PROVIDER_NAMES.get(k, k)}：{v}" for k, v in batch.errors.items())
                return FetchResult(ok=False, outcome="error", message=f"曲库搜索无结果：{query}" + (f"（{detail}）" if detail else ""))
            if title or artist:
                picked = choose_candidate(candidates, title, artist)
                if picked is None:
                    listing = [f"[{c.provider_name}] {c.name} - {c.singer}" for c in candidates[:10]]
                    return FetchResult(
                        ok=False, outcome="review",
                        message="曲库候选与文件标签不匹配，未自动套用封面；请点“选择匹配”人工挑选",
                        title=title, artists=artist, album_name=local.album, candidates=listing,
                    )
                confidence_note = "按标签严格匹配"
            else:
                picked = candidates[0]
                confidence_note = "无标签，取所选来源首个候选"
            result = self.fetch_candidate(picked, preferred, overwrite=overwrite)
            return self._replace_source(result, f"{picked.provider_name} · 标签搜索 · {confidence_note}")
        except CoverError as exc:
            return FetchResult(ok=False, outcome="error", message=str(exc))
        except Exception as exc:
            return FetchResult(ok=False, outcome="error", message=f"{type(exc).__name__}: {exc}")

    @staticmethod
    def _replace_source(result: FetchResult, source: str) -> FetchResult:
        result.source = source
        return result


def collect_supported_files(folder: str | Path) -> list[Path]:
    root = Path(folder)
    if not root.is_dir():
        return []
    files: list[Path] = []
    for path in root.rglob("*"):
        try:
            if path.is_file() and path.suffix.lower() in SUPPORTED_EXTS:
                files.append(path)
        except OSError:
            continue
    return sorted(files, key=lambda x: str(x).lower())
