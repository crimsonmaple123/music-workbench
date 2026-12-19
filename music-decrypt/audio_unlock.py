#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# SPDX-License-Identifier: GPL-3.0-only
# Research reference: AudioDecrypt (GPL-3.0), https://github.com/0x77fe/AudioDecrypt
"""AudioDecrypt / 音乐解锁的独立 Python 复现（仅解密与格式解析）。

支持：
  * 网易云 .ncm：AES-128-ECB 解出 RC4 密钥与 JSON；256 字节周期变种 RC4。
  * 酷狗 .kgm/.kgma：KGM 与 VPR 两种 16 字节魔数；逐字节非线性流密码。

只依赖 pycryptodome：python -m pip install pycryptodome
用法：python audio_unlock.py <输入文件> [输出目录]

注意：这里复现的是目标 EXE 的解密语义。TagLib 写入封面/标签由目标程序完成；
本模块只返回原始音频字节、解析出的元数据和推断的输出文件名。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
import argparse
import base64
import json
import os
import re
import sys

from Crypto.Cipher import AES


class UnlockError(ValueError):
    """输入不是本工具支持的有效加密音频。"""


NCM_HEADER = b"CTENFDAM\x01\x00"   # 目标 EXE 读 10 字节、比较前 9 字节；第 10 字节不参与判断
KGM_VPR_HEADER = bytes.fromhex("0528bc96e9e45a4391aabdd07af53631")
KGM_KGM_HEADER = bytes.fromhex("7cd532eb86027f4ba8afa68e0fff9914")
CORE_KEY = b"hzHRAmso5kInbaxW"
META_KEY = b"#14ljk_!\\]&0U<'("

# 从目标 EXE 的 .rdata 逐字节核对：0xC45B80 / 0xC45BA0 / 0xC45CB0 / 0xC45DC0。
VPR_MASK_DIFF = bytes.fromhex("25dfe8a6751e750e2f80f32db8b6e31100")

TABLE1 = bytes.fromhex(
    "000000000000000000000000000000000001210161012101"
    "e101210161012101d223020242420202c2c2020242420202"
    "d3d3020363436303e3c3e3036343630394b4946504040404"
    "84848484040404049595959504052505e585a585e5052505"
    "d6b696b6d6270606c6c68686c6c60606d7d79797d7d70607"
    "e7c7e787e7c7e70718381878183818e90808080808080808"
    "19191919191919190809290969092909da3a1a3a5a3a1a3a"
    "da2b0a0a4a4a0a0adbdb1b1b5b5b1b1bdbdb0a0b6b4b6b0b"
    "9cbc9c7c1c3c1c7c9cbc9c6d0c0c0c0c9d9d9d9d1d1d1d1d"
    "9d9d9d9d0c0d2d0ddebe9ebede3e1e3edebe9ebede2f0e0e"
    "dfdf9f9fdfdf1f1fdfdf9f9fdfdf0e0f00200060002000e0"
    "00200060002000f1"
)

TABLE2 = bytes.fromhex(
    "000000000000000000000000000000000001230167012301"
    "ef01230167012301df21020246460202cece020246460202"
    "dede020365476503edcfed03654765039dbf9d6304040404"
    "8c8c8c8c040404049c9c9c9c04052705eb8daf8deb052705"
    "dbbd9fbddb250606caca8e8ecaca0606dada9e9edada0607"
    "e9cbe98fe9cbe907193b197f193b19e70808080808080808"
    "181818181818181808092b096f092b09d7391b395f391b39"
    "d7290a0a4e4e0a0ad6d61a1a5e5e1a1ad6d60a0b6d4f6d0b"
    "95b7957b1d3f1d7b95b7956b0c0c0c0c949494941c1c1c1c"
    "949494940c0d2f0dd3b597b5d33d1f3dd3b597b5d32d0e0e"
    "d2d29696d2d21e1ed2d29696d2d20e0f00220066002200ee"
    "00220066002200fe"
)

MASK_V2_PREDEF = bytes.fromhex(
    "b8d53db2e9af788c8333715176a0cd372f3e358da9be98b7"
    "e78c22ce5a61df686989fea5b6dea977fcc8bdbde56d3e5a"
    "36ef694ebee1e9661cf3d902b6f2129b44d06fb93589b646"
    "6d73820669c1edd785c230dfa262be792d62623d0d7ebe48"
    "892302a0e4d57551320253fd163a213b160fc3b2bbb3e2ba"
    "3a3d13ecf6014584a5700f93490c64cd31d5cc4c07019e00"
    "1a2390bf881e3baba63ec47347107e3b5ebce30084ff09d4"
    "e0890f5b58704ffb65d85c531bd3c8c6bfef98b0504f0fea"
    "e583588c282c8467cdd09e47db2750caf46363e8977f1b4b"
    "0cc2c1214ccc58f59452a3f3d3e068f40023f35e0a7b93dd"
    "ab12b213e884d7a79f0f324c551d043652dc03f3f94e42e9"
    "3d61ef7cb6b39350"
)

assert tuple(map(len, (VPR_MASK_DIFF, TABLE1, TABLE2, MASK_V2_PREDEF))) == (17, 272, 272, 272)


def _aes128_ecb_decrypt(ciphertext: bytes, key: bytes) -> bytes:
    """OpenSSL EVP_aes_128_ecb 默认行为：PKCS#7 padding。"""
    if len(ciphertext) == 0 or len(ciphertext) % 16:
        raise UnlockError("AES 密文长度不是 16 的正整数倍")
    padded = AES.new(key, AES.MODE_ECB).decrypt(ciphertext)
    pad = padded[-1]
    if not 1 <= pad <= 16 or padded[-pad:] != bytes([pad]) * pad:
        raise UnlockError("AES 填充错误")
    return padded[:-pad]


def _u32le(data: bytes, pos: int) -> tuple[int, int]:
    if pos + 4 > len(data):
        raise UnlockError("文件在 32 位长度字段处截断")
    return int.from_bytes(data[pos:pos + 4], "little"), pos + 4


def _take_blob(data: bytes, pos: int) -> tuple[bytes, int]:
    size, pos = _u32le(data, pos)
    if pos + size > len(data):
        raise UnlockError("文件在变长字段处截断")
    return data[pos:pos + size], pos + size


def ncm_keystream(rc4_key: bytes) -> bytes:
    """复现 NCM 的 256 字节周期变种 RC4 密钥流（MSVC 有符号 char 的位运算）。"""
    if not rc4_key:
        raise UnlockError("NCM RC4 密钥为空")
    s = list(range(256))
    j = 0
    for i in range(256):
        j = (j + s[i] + rc4_key[i % len(rc4_key)]) & 0xFF
        s[i], s[j] = s[j], s[i]
    stream = bytearray(256)
    for i in range(256):
        a = (i + 1) & 0xFF
        b = s[(a + s[a]) & 0xFF]
        stream[i] = s[(s[a] + b) & 0xFF]
    return bytes(stream)


def _ncm_clean_name(name: str) -> str:
    table = str.maketrans({
        "?": "？", ":": "：", "*": "＊", '"': "＂", "<": "＜",
        ">": "＞", "|": "｜", "/": "／", "\\": "＼",
    })
    return name.translate(table)


def ncm_decrypt(blob: bytes) -> dict:
    """解出 NCM 的原始媒体数据与写标签所需字段。"""
    if blob[:9] != NCM_HEADER[:9]:
        raise UnlockError("不是 NCM：缺少 CTENFDAM 魔数")
    pos = 10
    enc_key, pos = _take_blob(blob, pos)
    key_plain = _aes128_ecb_decrypt(bytes(b ^ 0x64 for b in enc_key), CORE_KEY)
    if len(key_plain) < 17:
        raise UnlockError("NCM 密钥明文不足 17 字节")
    rc4_key = key_plain[17:]                       # 前 17 字节是干扰前缀
    if not rc4_key:
        raise UnlockError("NCM RC4 密钥长度为 0")

    enc_meta, pos = _take_blob(blob, pos)
    meta_xor = bytes(b ^ 0x63 for b in enc_meta)   # 目标程序把它整体写入 163Key
    if len(meta_xor) < 22:
        raise UnlockError("NCM 元数据前缀不足 22 字节")
    raw_json = _aes128_ecb_decrypt(base64.b64decode(meta_xor[22:]), META_KEY)
    if len(raw_json) < 6:
        raise UnlockError("NCM 元数据明文不足 6 字节")
    raw_json = raw_json[6:]                        # b"music:" 六字节前缀
    try:
        doc = json.loads(raw_json.decode("utf-8").rstrip("\x00"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise UnlockError(f"NCM 元数据 JSON 无法解析：{exc}") from exc

    title = str(doc.get("musicName", ""))
    fmt = str(doc.get("format", "")).lower()
    album = str(doc.get("album", ""))
    artists: list[str] = []
    for item in doc.get("artist", []) or []:
        if isinstance(item, list) and item:
            artists.append(str(item[0]))
        elif isinstance(item, str):
            artists.append(item)
    # 目标 EXE：最多保留 3 位艺人，以半角逗号连接。
    artist_join = ",".join(artists[:3])
    output_name = _ncm_clean_name(f"{title} - {artist_join}.{fmt}")

    pos += 4                                        # 跳过 CRC32（未使用）
    pos += 5                                        # 跳过 5 字节未知字段
    cover, pos = _take_blob(blob, pos)
    ciphertext = blob[pos:]
    stream = ncm_keystream(rc4_key)
    repeats, tail = divmod(len(ciphertext), 256)
    audio = bytearray(ciphertext)
    for i in range(256):
        # 只访问每一轮完整 256 字节块里的第 i 个字节，尾部循环留给切片。
        for base in range(i, repeats * 256, 256):
            audio[base] ^= stream[i]
    for i in range(tail):
        audio[repeats * 256 + i] ^= stream[i]
    return {
        "audio": bytes(audio),
        "kind": "ncm",
        "format": fmt,
        "meta": {"title": title, "artists": artists, "album": album},
        "cloudkey": meta_xor,
        "cover": cover,
        "output_name": output_name,
    }


def _kgm_mask(pos: int) -> int:
    """KGM 位置掩码；先做半字节扩散，再叠加 272 字节表。"""
    msk = 0
    offset = pos >> 4
    while offset >= 0x11:
        msk ^= TABLE1[offset % 272]
        offset >>= 4
        msk ^= TABLE2[offset % 272]
        offset >>= 4
    msk ^= MASK_V2_PREDEF[pos % 272]
    msk ^= (msk & 0x0F) << 4
    return msk


def _kgm_decode_byte(cipher: int, pos: int, key17: bytes, variant: int) -> int:
    med8 = key17[pos % 17] ^ cipher
    med8 ^= (med8 & 0x0F) << 4
    out = (med8 ^ _kgm_mask(pos)) & 0xFF
    if variant == 0:                               # VPR 魔数：额外一层 17 字节轮换掩码
        out ^= VPR_MASK_DIFF[pos % 17]
    return out


def _kgm_encode_byte(plain: int, pos: int, key17: bytes, variant: int) -> int:
    """解密变换的逆；半字节扩散 T(x)=x^((x&15)<<4) 是对合。"""
    target = (plain ^ (_kgm_mask(pos) & 0xFF)) & 0xFF
    if variant == 0:
        target ^= VPR_MASK_DIFF[pos % 17]
    target ^= (target & 0x0F) << 4
    return target ^ key17[pos % 17]


def kgm_crypt_audio(ciphertext: bytes, key16: bytes, variant: int, *, encrypt: bool = False) -> bytes:
    if len(key16) != 16:
        raise UnlockError("KGM 密钥必须为 16 字节")
    key17 = key16 + b"\x00"
    fn = _kgm_encode_byte if encrypt else _kgm_decode_byte
    return bytes(fn(b, pos, key17, variant) for pos, b in enumerate(ciphertext))


def kgm_decrypt(blob: bytes) -> dict:
    if len(blob) < 44:
        raise UnlockError("KGM 头部不足 44 字节")
    magic = blob[:16]
    if magic == KGM_KGM_HEADER:
        variant, label = 1, "kgm"
    elif magic == KGM_VPR_HEADER:
        variant, label = 0, "vpr"
    else:
        raise UnlockError("不是 KGM/VPR：缺少已知 16 字节魔数")
    header_len = int.from_bytes(blob[16:20], "little")
    key16 = blob[28:44]
    if header_len < 44 or header_len > len(blob):
        raise UnlockError(f"KGM header_len={header_len} 越界")
    audio = kgm_crypt_audio(blob[header_len:], key16, variant)
    # 与目标程序 judgeMusicType 一致：fLa 前三字节为 FLAC，ID3 为 MP3。
    if audio[:3] == b"fLa":
        ext = "flac"
    elif audio[:3] == b"ID3":
        ext = "mp3"
    else:
        ext = ""
    return {
        "audio": audio,
        "kind": "kgm-" + label,
        "format": ext,
        "header_len": header_len,
        "key16": key16,
        "output_name": "",                # 真正命名要读音频标签；目标 EXE 交给 TagLib
    }


def decrypt_bytes(blob: bytes) -> dict:
    if blob[:9] == NCM_HEADER[:9]:
        return ncm_decrypt(blob)
    if blob[:16] in (KGM_KGM_HEADER, KGM_VPR_HEADER):
        return kgm_decrypt(blob)
    raise UnlockError("未知文件头：既不是 NCM，也不是 KGM/VPR")


def decrypt_to_file(source: str | os.PathLike, output_dir: str | os.PathLike | None = None) -> Path:
    source = Path(source)
    result = decrypt_bytes(source.read_bytes())
    outdir = Path(output_dir) if output_dir else source.parent
    outdir.mkdir(parents=True, exist_ok=True)
    name = result.get("output_name") or (source.stem + ("." + result["format"] if result["format"] else ".dec"))
    out = outdir / name
    out.write_bytes(result["audio"])
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="复现 AudioDecrypt 的 NCM / KGM 解密")
    parser.add_argument("input", help=".ncm / .kgm / .kgma 文件")
    parser.add_argument("output_dir", nargs="?")
    args = parser.parse_args(argv)
    try:
        out = decrypt_to_file(args.input, args.output_dir)
    except (OSError, UnlockError) as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 1
    print(f"已输出：{out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
