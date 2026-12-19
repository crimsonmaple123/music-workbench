#!/usr/bin/env node
/*
 * 音乐工作台 · 音频处理核心（ALAC 编码 + 有损源原格式直通）
 * ------------------------------------------------------------
 * 设计目标：
 *   1. 只调用本机 FFmpeg / FFprobe，不联网、不上传。
 *   2. 保留音轨参数、标签、歌词、章节、内嵌封面。
 *   3. 封面规则：原图小于 600×600 完全不动（不缩放/不转格式/不限体积）；
 *      >=600×600 的统一整理为 600×600 JPEG 且 <=300 KiB；正好 600×600 的 JPEG 若已 <=300 KiB 则原样保留。
 *   4. 有损源（MP3/AAC/OGG/Opus…）默认不转 ALAC：音轨保持原样，只按同一封面策略
 *      优化过大封面并输出原格式；仅当 allowLossy:true 时才解码转 ALAC（仅统一格式）。
 *   5. 封面整理固定输出 600×600，只对 JPEG 质量档 -q:v 2..31 做二分，
 *      找不超过 300 KiB 的最高画质；只反复编码小封面，不反复编码整首音频。
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_DIR = path.resolve(__dirname, '..');
export const WORKSPACE_DIR = path.resolve(PROJECT_DIR, '..');

export const KiB = 1024;
export const COVER_POLICY = Object.freeze({
  minWidth: 600,             // 原图宽或高小于 600 → 完全不动
  minHeight: 600,
  targetWidth: 600,          // 达到 600×600 及以上的封面统一整理为该尺寸
  targetHeight: 600,
  maxBytes: 300 * KiB,       // 300 KiB = 307,200 字节
  qBest: 2,                  // FFmpeg MJPEG：数值越小画质越高
  qWorst: 31,
});

const LOSSLESS_CODECS = new Set([
  'alac', 'flac', 'wavpack', 'ape', 'apev2', 'tta', 'tak', 'mlp', 'truehd',
  'shorten', 'als', 'mp4als', 'dst', 'dsd_lsbf', 'dsd_msbf', 'dsd_lsbf_planar',
  'dsd_msbf_planar', 'pcm_s8', 'pcm_u8', 'pcm_s16le', 'pcm_s16be', 'pcm_u16le',
  'pcm_u16be', 'pcm_s24le', 'pcm_s24be', 'pcm_u24le', 'pcm_u24be', 'pcm_s32le',
  'pcm_s32be', 'pcm_u32le', 'pcm_u32be', 'pcm_f32le', 'pcm_f32be', 'pcm_f64le',
  'pcm_f64be', 'pcm_s64le', 'pcm_s64be', 'pcm_alaw', 'pcm_mulaw', 'adpcm_ima_wav',
  'adpcm_ms', 'adpcm_ima_qt',
]);

const LOSSY_CODECS = new Set([
  'mp3', 'mp3float', 'mp2', 'mp1', 'mp3adu', 'mp3adufloat', 'mp3on4', 'mp3on4float',
  'mpegaudio', 'aac', 'aac_latm', 'vorbis', 'opus', 'wmav1', 'wmav2', 'wmapro',
  'ac3', 'eac3', 'dts', 'atrac3', 'atrac3plus', 'atrac3plusal', 'atrac9', 'cook',
  'nellymoser', 'qdm2', 'mace3', 'mace6', 'gsm', 'gsm_ms', 'amrnb', 'amrwb', 'ilbc',
  'g722', 'g723_1', 'g726', 'g726le', 'adpcm_ima_amv', 'adpcm_ima_mtf', 'adpcm_thp',
]);

const CODEC_DISPLAY = {
  mp3: 'MP3', mp3float: 'MP3', mp2: 'MP2', aac: 'AAC', aac_latm: 'AAC', vorbis: 'OGG Vorbis',
  opus: 'Opus', wmav1: 'WMA', wmav2: 'WMA', wmapro: 'WMA Pro', ac3: 'AC-3', eac3: 'E-AC-3',
  dts: 'DTS', flac: 'FLAC', alac: 'ALAC', wavpack: 'WavPack', ape: 'APE', tta: 'TTA', tak: 'TAK',
  truehd: 'TrueHD', mlp: 'MLP', mp4als: 'MPEG-4 ALS',
};

/** 根据 FFprobe 的实际音频编码（不是扩展名）判断音源类型。 */
export function classifyAudioCodec(codec) {
  const c = String(codec || '').toLowerCase();
  if (LOSSLESS_CODECS.has(c)) {
    const label = CODEC_DISPLAY[c] || (c.startsWith('pcm_') ? 'PCM' : c.toUpperCase());
    return { kind: 'lossless', lossless: true, codec: c, label };
  }
  const label = CODEC_DISPLAY[c] || (c ? c.toUpperCase() : '未知编码');
  if (LOSSY_CODECS.has(c)) return { kind: 'lossy', lossless: false, codec: c, label };
  return { kind: 'unknown', lossless: false, codec: c, label };
}

function exeNames(base) {
  return process.platform === 'win32' ? [`${base}.exe`, base] : [base];
}

function findOnPath(names) {
  const dirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir.replace(/^"|"$/g, ''), name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function executableInDir(dir, base) {
  if (!dir) return null;
  for (const name of exeNames(base)) {
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** 环境变量既可以指向可执行文件，也可以指向 FFmpeg 安装目录。 */
function fromEnvDirOrFile(value, base) {
  if (!value) return null;
  const clean = String(value).trim().replace(/^"|"$/g, '');
  if (!clean) return null;
  try {
    if (existsSync(clean) && statSync(clean).isDirectory()) {
      return executableInDir(path.join(clean, 'bin'), base) || executableInDir(clean, base);
    }
  } catch { /* 继续按路径候选处理 */ }
  return existsSync(clean) ? clean : null;
}

/**
 * 定位本机引擎，优先级：
 *   调用方显式路径 → MW_FFMPEG / MUSIC_WORKBENCH_FFMPEG → FFMPEG_PATH / FFMPEG_HOME
 *   → 系统 PATH → 项目 libs（首次自动下载的兜底）→ 命令名 ffmpeg。
 * 不再写死任何机器上的 D:\... 路径。FFprobe 优先使用最终选中 FFmpeg 的同目录版本。
 */
export function resolveTools(overrides = {}) {
  const localDir = path.join(PROJECT_DIR, 'libs');
  const explicitFfmpeg = overrides.ffmpeg || null;
  let ffmpeg = explicitFfmpeg || null;
  if (!ffmpeg) {
    for (const value of [process.env.MW_FFMPEG, process.env.MUSIC_WORKBENCH_FFMPEG, process.env.FFMPEG_PATH, process.env.FFMPEG_HOME]) {
      ffmpeg = fromEnvDirOrFile(value, 'ffmpeg');
      if (ffmpeg) break;
    }
  }
  if (!ffmpeg) ffmpeg = findOnPath(exeNames('ffmpeg'));
  if (!ffmpeg) ffmpeg = executableInDir(localDir, 'ffmpeg');
  if (!ffmpeg) ffmpeg = 'ffmpeg';

  let ffprobe = overrides.ffprobe || null;
  if (!ffprobe) {
    for (const value of [process.env.MW_FFPROBE, process.env.MUSIC_WORKBENCH_FFPROBE, process.env.FFPROBE_PATH]) {
      ffprobe = fromEnvDirOrFile(value, 'ffprobe');
      if (ffprobe) break;
    }
  }
  if (!ffprobe && (path.isAbsolute(ffmpeg) || ffmpeg.includes(path.sep))) {
    ffprobe = executableInDir(path.dirname(ffmpeg), 'ffprobe');
  }
  if (!ffprobe) ffprobe = findOnPath(exeNames('ffprobe'));
  if (!ffprobe) ffprobe = executableInDir(localDir, 'ffprobe');
  if (!ffprobe) ffprobe = 'ffprobe';
  return { ffmpeg, ffprobe };
}

function run(bin, args, { maxOut = 64 * 1024 * 1024, maxErr = 2 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      reject(err);
      return;
    }
    const out = [];
    const err = [];
    let outLen = 0;
    let errLen = 0;
    child.stdout.on('data', (chunk) => {
      outLen += chunk.length;
      if (outLen <= maxOut) out.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      errLen += chunk.length;
      if (errLen <= maxErr) err.push(chunk);
      else if (err.length && errLen - chunk.length <= maxErr) err.push(chunk.subarray(0, Math.max(0, maxErr - (errLen - chunk.length))));
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({
        code,
        stdout: Buffer.concat(out),
        stderr: Buffer.concat(err).toString('utf8'),
        truncated: outLen > maxOut,
      });
    });
  });
}

function tail(text, n = 700) {
  const s = String(text || '').trim();
  return s.length > n ? s.slice(-n) : s;
}

async function mustRun(bin, args, label, opts) {
  const result = await run(bin, args, opts);
  if (result.code !== 0) {
    const err = new Error(`${label}失败（退出码 ${result.code}）：${tail(result.stderr) || 'FFmpeg 未返回错误信息'}`);
    err.code = 'FFMPEG_FAILED';
    err.stderr = result.stderr;
    throw err;
  }
  return result;
}

export async function engineStatus(overrides = {}) {
  const tools = resolveTools(overrides);
  try {
    const r = await run(tools.ffmpeg, ['-hide_banner', '-version']);
    if (r.code !== 0) throw new Error(tail(r.stderr) || 'ffmpeg -version failed');
    const first = r.stdout.toString('utf8').split(/\r?\n/)[0] || '';
    const version = (first.match(/ffmpeg version (\S+)/i) || [])[1] || first.trim();
    return {
      ok: true,
      tools,
      version,
      firstLine: first.trim(),
      full: /full_build/i.test(first),
    };
  } catch (err) {
    return { ok: false, tools, error: err.message || String(err) };
  }
}

export async function probeFile(file, tools = resolveTools()) {
  const r = await mustRun(tools.ffprobe, [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-show_chapters', file,
  ], 'FFprobe 探测', { maxOut: 32 * 1024 * 1024 });
  return JSON.parse(r.stdout.toString('utf8'));
}

function normalizeTags(tags) {
  const out = {};
  if (!tags) return out;
  for (const [k, v] of Object.entries(tags)) {
    if (v === undefined || v === null) continue;
    out[String(k)] = typeof v === 'string' ? v : JSON.stringify(v);
  }
  return out;
}

function bitDepthOf(stream) {
  const raw = Number(stream.bits_per_raw_sample || 0);
  if (raw > 0) return raw;
  const bits = Number(stream.bits_per_sample || 0);
  if (bits > 0) return bits;
  const fmt = String(stream.sample_fmt || '');
  const m = fmt.match(/(\d+)/);
  return m ? Number(m[1]) : null;
}

function describeStream(stream) {
  return {
    index: stream.index,
    codec: stream.codec_name,
    codecLong: stream.codec_long_name || '',
    profile: stream.profile || '',
    sampleRate: Number(stream.sample_rate) || null,
    channels: Number(stream.channels) || null,
    channelLayout: stream.channel_layout || '',
    bitDepth: bitDepthOf(stream),
    sampleFmt: stream.sample_fmt || '',
    bitRate: Number(stream.bit_rate) || null,
    duration: Number(stream.duration ?? 0) || null,
    width: Number(stream.width) || null,
    height: Number(stream.height) || null,
    pixFmt: stream.pix_fmt || '',
    attachedPic: Number(stream.disposition?.attached_pic || 0) === 1,
    tags: normalizeTags(stream.tags),
  };
}

export function summarizeProbe(probe) {
  const streams = probe.streams || [];
  const audioStreams = streams.filter((s) => s.codec_type === 'audio' && Number(s.disposition?.attached_pic || 0) !== 1);
  const audio = audioStreams[0] ? describeStream(audioStreams[0]) : null;
  const pictures = streams.filter((s) => Number(s.disposition?.attached_pic || 0) === 1).map(describeStream);
  const fmt = probe.format || {};
  return {
    format: {
      name: fmt.format_name || '',
      longName: fmt.format_long_name || '',
      duration: Number(fmt.duration) || 0,
      size: Number(fmt.size) || 0,
      bitRate: Number(fmt.bit_rate) || 0,
      tags: normalizeTags(fmt.tags),
    },
    audio,
    audioCount: audioStreams.length,
    pictures,
    chapters: (probe.chapters || []).length,
  };
}

async function attachedPictureBytes(file, tools) {
  const r = await run(tools.ffprobe, [
    '-v', 'error', '-select_streams', 'v', '-show_entries', 'packet=stream_index,size', '-of', 'csv=p=0', file,
  ], { maxOut: 16 * 1024 * 1024 });
  const sums = new Map();
  if (r.code !== 0) return sums;
  for (const line of r.stdout.toString('utf8').split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+),(\d+)$/);
    if (!m) continue;
    const idx = Number(m[1]);
    sums.set(idx, (sums.get(idx) || 0) + Number(m[2]));
  }
  return sums;
}

/**
 * 是否需要对封面做整理：
 *   - 原图宽或高 < 600：完全不动（即使体积 >300 KiB）；
 *   - 正好 600×600 的 JPEG 且 <=300 KiB：已经合格，原样保留；
 *   - 其它 >=600×600 的封面：统一整理为 600×600 JPEG 且 <=300 KiB。
 */
export function coverNeedsProcessing(pic, policy = COVER_POLICY) {
  const w = Number(pic.width) || 0;
  const h = Number(pic.height) || 0;
  if (w < policy.minWidth || h < policy.minHeight) return false;
  const codec = String(pic.codec || '').toLowerCase();
  if (w === policy.targetWidth && h === policy.targetHeight && (codec === 'mjpeg' || codec === 'jpeg') && pic.bytes <= policy.maxBytes) return false;
  return true;
}

/**
 * 把 >=600×600 的封面整理为固定 600×600 的 JPEG，并保证体积 <=300 KiB。
 * 非正方形先按比例放大到可覆盖 600×600，再居中裁切；不拉伸变形。
 * 分辨率固定后只搜索 JPEG 质量档：先试最高画质 q:v=2，超出 300 KiB 才二分 2..31。
 * @returns {Promise<object>} 最佳候选（file 为临时 JPEG 路径）与搜索统计。
 */
export async function compressCoverJpeg(sourceImage, srcW, srcH, workDir, tools = resolveTools(), policy = COVER_POLICY) {
  const started = performance.now();
  const dir = path.join(workDir, 'cover-trials');
  await mkdir(dir, { recursive: true });
  const width = policy.targetWidth;
  const height = policy.targetHeight;
  const cap = policy.maxBytes;
  let trials = 0;
  let bytesWritten = 0;
  const cache = new Map();

  async function trial(q) {
    if (cache.has(q)) return cache.get(q);
    const file = path.join(dir, `c_${width}x${height}_q${q}.jpg`);
    // 保持原图比例放大到能覆盖 600×600，再居中裁切为正方形；Lanczos 缩放。
    // 不强行指定 4:2:0，MJPEG 编码器按源自动选择兼容的 yuvj 色度格式。
    const vf = `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${height}:(iw-${width})/2:(ih-${height})/2`;
    await mustRun(tools.ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', sourceImage,
      '-vf', vf, '-frames:v', '1', '-an', '-c:v', 'mjpeg', '-q:v', String(q),
      '-f', 'image2', file,
    ], '封面试编码');
    const info = await stat(file);
    const entry = { file, width, height, q, size: info.size };
    trials += 1;
    bytesWritten += info.size;
    cache.set(q, entry);
    return entry;
  }

  // 1) 最高画质档一次到位：600×600 的 q:v=2 通常远小于 300 KiB。
  let best = await trial(policy.qBest);
  let chosenQ = policy.qBest;
  if (best.size > cap) {
    // 2) 只有最高画质超限时才二分质量档，找不超过上限的最高画质（最小 q 值）。
    let lo = policy.qBest;
    let hi = policy.qWorst;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const t = await trial(mid);
      if (t.size <= cap) hi = mid;
      else lo = mid + 1;
    }
    chosenQ = lo;
    best = await trial(chosenQ);
  }
  return {
    file: best.file,
    width: best.width,
    height: best.height,
    quality: chosenQ,
    size: best.size,
    format: 'jpeg',
    sourceWidth: srcW,
    sourceHeight: srcH,
    resized: best.width !== srcW || best.height !== srcH,
    withinLimit: best.size <= cap,
    trials,
    bytesWritten,
    elapsedMs: Math.round(performance.now() - started),
    policy: { ...policy },
  };
}

const COVER_COPY_EXT = {
  mjpeg: 'jpg', jpeg: 'jpg', png: 'png', webp: 'webp', bmp: 'bmp', gif: 'gif', tiff: 'tif', tif: 'tif',
};

/**
 * 优先把原始封面流原样复制出来作为编码源：不解码成 PNG 再重编码，既快又能保留原始像素格式。
 * 遇到 image2 不能直接承载的编码时退回 PNG 无损中间图。
 */
async function extractCoverForEncoding(input, streamIndex, codec, workDir, seq, tools) {
  const ext = COVER_COPY_EXT[String(codec || '').toLowerCase()];
  if (ext) {
    const nativeFile = path.join(workDir, `source-cover-${seq}.${ext}`);
    try {
      await mustRun(tools.ffmpeg, [
        '-hide_banner', '-loglevel', 'error', '-y', '-i', input,
        '-map', `0:${streamIndex}`, '-frames:v', '1', '-an', '-c:v', 'copy',
        '-f', 'image2', nativeFile,
      ], '抽取原始封面');
      const info = await stat(nativeFile);
      if (info.size > 0) return nativeFile;
    } catch {
      // fall through to lossless PNG intermediate
    }
  }
  const png = path.join(workDir, `source-cover-${seq}.png`);
  await mustRun(tools.ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y', '-i', input,
    '-map', `0:${streamIndex}`, '-frames:v', '1', '-an', '-c:v', 'png', '-pix_fmt', 'rgba',
    '-f', 'image2', png,
  ], '抽取封面');
  return png;
}

async function pcmMd5(file, tools) {
  try {
    const r = await run(tools.ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:a:0', '-vn',
      '-c:a', 'pcm_s32le', '-f', 'hash', '-hash', 'md5', '-',
    ], { maxOut: 4096, maxErr: 64 * 1024 });
    if (r.code !== 0) return null;
    const m = r.stdout.toString('utf8').match(/MD5=([0-9a-f]{32})/i);
    return m ? m[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

function sameTags(a, b, ignoreKeys = new Set(['encoder'])) {
  const norm = (o) => {
    const m = new Map();
    for (const [k, v] of Object.entries(o || {})) {
      const key = k.toLowerCase();
      if (ignoreKeys.has(key)) continue;
      m.set(key, String(v));
    }
    return m;
  };
  const A = norm(a);
  const B = norm(b);
  const missing = [];
  const changed = [];
  for (const [k, v] of A) {
    if (!B.has(k)) missing.push(k);
    else if (B.get(k) !== v) changed.push(k);
  }
  return { missing, changed, ok: missing.length === 0 && changed.length === 0 };
}

/* ———————————————————————— MP4 自定义标签补写 ————————————————————————
 * FFmpeg 的 mov muxer 默认只把常见字段写进 iTunes ilst 原子，ReplayGain、
 * MusicBrainz ID、自定义键等会被丢弃。而 +use_metadata_tags 虽然能保留任意键，
 * 却会改用 mdta/keys 布局并导致内嵌封面丢失。
 * 因此这里保留默认的 iTunes 原子 + 封面，再把缺失标签以标准 freeform 原子
 * `----`（mean=com.apple.iTunes, name=键名, data=UTF-8）补进 ilst；
 * 若 moov 在 mdat 之前（faststart），同步修正所有 stco/co64 块偏移。
 */
function readBoxes(buf, start, end) {
  const boxes = [];
  let p = start;
  while (p + 8 <= end) {
    let size = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    let hdr = 8;
    if (size === 1) {
      if (p + 16 > end) break;
      size = Number(buf.readBigUInt64BE(p + 8));
      hdr = 16;
    } else if (size === 0) {
      size = end - p;
    }
    if (size < hdr || p + size > end) break;
    boxes.push({ type, start: p, size, hdr });
    p += size;
  }
  return boxes;
}

function mp4Box(type, payload) {
  const h = Buffer.alloc(8);
  h.writeUInt32BE(8 + payload.length, 0);
  h.write(type, 4, 'latin1');
  return Buffer.concat([h, payload]);
}

function mp4FreeformAtom(key, value) {
  const vf = Buffer.from([0, 0, 0, 0]);
  const mean = mp4Box('mean', Buffer.concat([vf, Buffer.from('com.apple.iTunes', 'utf8')]));
  const name = mp4Box('name', Buffer.concat([vf, Buffer.from(key, 'utf8')]));
  // data：type indicator 1 = UTF-8，locale 0
  const data = mp4Box('data', Buffer.concat([Buffer.from([0, 0, 0, 1]), Buffer.from([0, 0, 0, 0]), Buffer.from(value, 'utf8')]));
  return mp4Box('----', Buffer.concat([mean, name, data]));
}

function collectChunkOffsetBoxes(buf, start, end, out = []) {
  for (const b of readBoxes(buf, start, end)) {
    if (b.type === 'stco' || b.type === 'co64') { out.push(b); continue; }
    const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);
    if (containers.has(b.type)) collectChunkOffsetBoxes(buf, b.start + b.hdr, b.start + b.size, out);
  }
  return out;
}

async function injectMissingTags(outputPath, inputTags, outputTags) {
  const existing = new Set(Object.keys(outputTags || {}).map((k) => k.toLowerCase()));
  const entries = Object.entries(inputTags || {}).filter(([k]) => {
    const lk = k.toLowerCase();
    return lk !== 'encoder' && !existing.has(lk);
  });
  if (!entries.length) return [];
  const buf = await readFile(outputPath);
  const top = readBoxes(buf, 0, buf.length);
  const moov = top.find((b) => b.type === 'moov');
  if (!moov) throw new Error('输出 MP4 缺少 moov 原子');
  const moovKids = readBoxes(buf, moov.start + moov.hdr, moov.start + moov.size);
  const udta = moovKids.find((b) => b.type === 'udta');
  if (!udta) throw new Error('输出 MP4 缺少 udta 原子');
  const udtaKids = readBoxes(buf, udta.start + udta.hdr, udta.start + udta.size);
  const meta = udtaKids.find((b) => b.type === 'meta');
  if (!meta) throw new Error('输出 MP4 缺少 meta 原子');
  const metaKids = readBoxes(buf, meta.start + meta.hdr + 4, meta.start + meta.size);
  const ilst = metaKids.find((b) => b.type === 'ilst');
  if (!ilst) throw new Error('输出 MP4 缺少 ilst 原子');

  const atoms = [];
  const injected = [];
  for (const [key, value] of entries) {
    const text = String(value);
    if (!key || /[\u0000-\u001f]/.test(key)) continue;
    atoms.push(mp4FreeformAtom(key, text));
    injected.push(key);
  }
  if (!atoms.length) return [];
  const extra = Buffer.concat(atoms);
  const delta = extra.length;
  const insertAt = ilst.start + ilst.size;
  const out = Buffer.concat([buf.subarray(0, insertAt), extra, buf.subarray(insertAt)]);
  for (const [box, oldSize] of [[ilst, ilst.size], [meta, meta.size], [udta, udta.size], [moov, moov.size]]) {
    out.writeUInt32BE(oldSize + delta, box.start);
  }
  // faststart：moov 在 mdat 之前时，插入字节使所有媒体块向后平移 delta。
  const firstMdatAfterInsert = top.find((b) => b.type === 'mdat' && b.start >= insertAt);
  if (firstMdatAfterInsert) {
    for (const b of collectChunkOffsetBoxes(buf, moov.start + moov.hdr, moov.start + moov.size)) {
      const is64 = b.type === 'co64';
      const count = buf.readUInt32BE(b.start + b.hdr + 4);
      for (let i = 0; i < count; i += 1) {
        const p = b.start + b.hdr + 8 + i * (is64 ? 8 : 4);
        if (is64) out.writeBigUInt64BE(out.readBigUInt64BE(p) + BigInt(delta), p);
        else out.writeUInt32BE(out.readUInt32BE(p) + delta, p);
      }
    }
  }
  await writeFile(outputPath, out);
  return injected;
}

function cleanNameForOutput(inputPath) {
  const ext = path.extname(inputPath);
  const base = path.basename(inputPath, ext);
  return /\.m4a$/i.test(inputPath) ? `${base} (ALAC).m4a` : `${base}.m4a`;
}

/**
 * 完整转换一首音频。调用方负责在返回后读取 outputPath；workDir 的清理由调用方负责。
 */
async function encodeAlac(inputPath, options = {}) {
  const tools = options.tools || resolveTools();
  const policy = { ...COVER_POLICY, ...(options.policy || {}) };
  const startedAll = performance.now();
  const displayName = options.originalName || path.basename(inputPath);
  const suggestedName = cleanNameForOutput(displayName);
  const workDir = options.workDir || await mkdtemp(path.join(os.tmpdir(), 'music-workbench-'));
  await mkdir(workDir, { recursive: true });
  const outputPath = options.outputPath || path.join(workDir, suggestedName);
  const log = [];
  let coverReport = null;
  try {
    log.push('probe');
    const inputProbe = await probeFile(inputPath, tools);
    const inputInfo = summarizeProbe(inputProbe);
    if (!inputInfo.audio) {
      const err = new Error('输入文件中没有可转换的音频流');
      err.code = 'NO_AUDIO';
      throw err;
    }
    const picBytes = await attachedPictureBytes(inputPath, tools);
    const pictures = inputInfo.pictures.map((p) => ({ ...p, bytes: picBytes.get(p.index) || 0 }));

    // —— 封面决策 ——
    const coverDecisions = [];
    const warnings = [];
    let replacementSeq = 0;
    for (const pic of pictures) {
      if (!coverNeedsProcessing(pic, policy)) {
        const small = Number(pic.width) < policy.minWidth || Number(pic.height) < policy.minHeight;
        coverDecisions.push({ ...pic, action: 'kept', keepReason: small ? 'small' : 'already-optimal', originalBytes: pic.bytes, finalBytes: pic.bytes, format: pic.codec === 'mjpeg' ? 'jpeg' : pic.codec });
        continue;
      }
      try {
        log.push(`cover-${pic.index}`);
        const coverSource = await extractCoverForEncoding(inputPath, pic.index, pic.codec, workDir, replacementSeq, tools);
        const best = await compressCoverJpeg(coverSource, pic.width, pic.height, workDir, tools, policy);
        const replacementFile = path.join(workDir, `chosen-cover-${replacementSeq}.jpg`);
        await writeCopy(best.file, replacementFile);
        coverDecisions.push({
          ...pic,
          action: 'compressed',
          originalBytes: pic.bytes,
          finalBytes: best.size,
          format: 'jpeg',
          originalFormat: pic.codec === 'mjpeg' ? 'jpeg' : pic.codec,
          replacementFile,
          result: best,
        });
        replacementSeq += 1;
      } catch (err) {
        warnings.push(`封面 #${pic.index + 1} 压缩失败，已保留原封面：${err.message || err}`);
        coverDecisions.push({ ...pic, action: 'kept', originalBytes: pic.bytes, finalBytes: pic.bytes, format: pic.codec === 'mjpeg' ? 'jpeg' : pic.codec, warning: String(err.message || err) });
      }
    }
    coverReport = coverDecisions.map((d) => {
      const out = {
        streamIndex: d.index, action: d.action, format: d.format, originalFormat: d.originalFormat || d.format,
        originalBytes: d.originalBytes, finalBytes: d.finalBytes,
        originalWidth: d.width, originalHeight: d.height,
        width: d.result ? d.result.width : d.width, height: d.result ? d.result.height : d.height,
        codec: d.codec,
      };
      if (d.result) {
        out.quality = d.result.quality;
        out.trials = d.result.trials;
        out.elapsedMs = d.result.elapsedMs;
        out.resized = d.result.resized;
        out.withinLimit = d.result.withinLimit;
      }
      if (d.keepReason) out.keepReason = d.keepReason;
      if (d.warning) out.warning = d.warning;
      return out;
    });

    // —— 最终封装：音频 -> ALAC；未压缩封面原流复制，压缩封面用选中的 JPEG ——
    log.push('mux');
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', inputPath];
    const replacementInputs = [];
    for (const d of coverDecisions) {
      if (d.action === 'compressed' && d.replacementFile) replacementInputs.push(d.replacementFile);
    }
    for (const f of replacementInputs) args.push('-i', f);

    args.push('-map', `0:${inputInfo.audio.index}`);
    const videoCodecArgs = [];
    const videoMetaArgs = [];
    const videoDispArgs = [];
    let vOut = 0;
    let nextReplacementInput = 1;
    for (const d of coverDecisions) {
      if (d.action === 'compressed' && d.replacementFile) {
        const inIdx = nextReplacementInput++;
        args.push('-map', `${inIdx}:v:0`);
      } else {
        args.push('-map', `0:${d.index}`);
      }
      videoCodecArgs.push(`-c:v:${vOut}`, 'copy');
      videoDispArgs.push(`-disposition:v:${vOut}`, 'attached_pic');
      videoMetaArgs.push(`-map_metadata:s:v:${vOut}`, `0:s:${d.index}`);
      vOut += 1;
    }
    args.push(
      '-map_metadata', '0', '-map_chapters', '0',
      '-c:a', 'alac', ...videoCodecArgs, ...videoDispArgs, ...videoMetaArgs,
      '-movflags', '+faststart', '-f', 'ipod', outputPath,
    );
    await mustRun(tools.ffmpeg, args, 'ALAC 封装');

    // —— 输出探测与校验 ——
    log.push('verify');
    let outputProbe = await probeFile(outputPath, tools);
    let outputInfo = summarizeProbe(outputProbe);
    if (!outputInfo.audio || outputInfo.audio.codec !== 'alac') {
      throw new Error('校验失败：输出音轨不是 ALAC');
    }
    // 把 FFmpeg 默认 muxer 丢掉的自定义标签（ReplayGain / MusicBrainz / 用户键）补写进 ilst。
    let injectedTags = [];
    const preCheck = sameTags(inputInfo.format.tags, outputInfo.format.tags);
    if (preCheck.missing.length) {
      try {
        injectedTags = await injectMissingTags(outputPath, inputInfo.format.tags, outputInfo.format.tags);
        if (injectedTags.length) {
          outputProbe = await probeFile(outputPath, tools);
          outputInfo = summarizeProbe(outputProbe);
        }
      } catch (err) {
        warnings.push(`自定义标签补写失败：${err.message || err}`);
      }
    }
    const outPicBytes = await attachedPictureBytes(outputPath, tools);
    outputInfo.pictures = outputInfo.pictures.map((p) => ({ ...p, bytes: outPicBytes.get(p.index) || 0 }));
    const outputStat = await stat(outputPath);
    const tagCheck = sameTags(inputInfo.format.tags, outputInfo.format.tags);
    // MP4 的 covr 原子没有描述字段，无法承载 FLAC PICTURE 的 “Cover (front)” comment；
    // 这是容器格式差异，不属于可保留标签的丢失。
    const streamTagCheck = pictures.length
      ? sameTags(pictures[0].tags, (outputInfo.pictures[0] || {}).tags || {}, new Set(['language', 'handler_name', 'vendor_id', 'comment']))
      : { ok: true, missing: [], changed: [] };
    const pcmIn = await pcmMd5(inputPath, tools);
    const pcmOut = await pcmMd5(outputPath, tools);
    const pcmMatch = pcmIn && pcmOut ? pcmIn === pcmOut : null;
    const sourceClass = classifyAudioCodec(inputInfo.audio.codec);
    const sourceLossless = sourceClass.lossless;
    const coverCountOk = pictures.length === outputInfo.pictures.length;
    const formatOk = outputInfo.audio.sampleRate === inputInfo.audio.sampleRate
      && outputInfo.audio.channels === inputInfo.audio.channels;
    const bitDepthOk = !inputInfo.audio.bitDepth || !outputInfo.audio.bitDepth || inputInfo.audio.bitDepth === outputInfo.audio.bitDepth;
    const verification = {
      codecOk: true,
      formatOk,
      bitDepthOk,
      coverCountOk,
      tagsOk: tagCheck.ok,
      streamTagsOk: streamTagCheck.ok,
      tagMissing: tagCheck.missing,
      tagChanged: tagCheck.changed,
      streamTagMissing: streamTagCheck.missing,
      streamTagChanged: streamTagCheck.changed,
      pcmIn,
      pcmOut,
      pcmMatch,
      pcmMatchApplicable: sourceLossless,
      losslessRoundTrip: sourceLossless && pcmMatch === true,
      decodedOk: !!pcmOut,
      sourceLossless,
      injectedTags,
      // 无损源必须做到 PCM 逐位一致；有损源被显式允许转 ALAC 时，只需输出可正常解码且其余校验通过。
      ok: formatOk && bitDepthOk && coverCountOk && tagCheck.ok && !!pcmOut && (sourceLossless ? pcmMatch === true : true),
    };
    if (warnings.length === 0 && verification.tagMissing.length) {
      warnings.push(`部分标签未被 MP4 封装识别：${verification.tagMissing.join(', ')}`);
    }
    return {
      ok: true,
      kind: 'alac',
      mode: 'alac',
      mime: 'audio/mp4',
      source: { ...sourceClass, convertedToAlac: true },
      inputPath,
      outputPath,
      suggestedName,
      input: inputInfo,
      inputPictures: pictures,
      output: { ...outputInfo, size: outputStat.size },
      cover: coverReport[0] || null,
      covers: coverReport,
      verification,
      warnings,
      timings: { totalMs: Math.round(performance.now() - startedAll) },
    };
  } catch (err) {
    err.workDir = workDir;
    err.stage = log[log.length - 1] || 'init';
    throw err;
  }
}

/* ———————————————————————— 有损源：原格式直通 ————————————————————————
 * 默认不把 MP3/AAC/OGG/Opus… 解码成 ALAC。音频码流保持原样，只处理封面：
 *   - 所有封面都无需整理（<600×600，或正好 600×600 的 JPEG 且 <=300 KiB）：整个文件逐字节复制；
 *   - 有封面 >=600×600 且需要整理：MP3 做 ID3v2 APIC 帧级替换（其余帧、音频帧、ID3v1 原样），
 *     其它容器尝试 FFmpeg 流复制重封装（-c:a copy）；无法安全改写时原样输出并警告。
 */
function syncsafeDecode(buf, offset = 0) {
  return ((buf[offset] & 0x7f) << 21) | ((buf[offset + 1] & 0x7f) << 14) | ((buf[offset + 2] & 0x7f) << 7) | (buf[offset + 3] & 0x7f);
}

function syncsafeEncode(n) {
  const b = Buffer.alloc(4);
  b[0] = (n >>> 21) & 0x7f;
  b[1] = (n >>> 14) & 0x7f;
  b[2] = (n >>> 7) & 0x7f;
  b[3] = n & 0x7f;
  return b;
}

function parseId3v2Tag(buf) {
  if (buf.length < 10 || buf.toString('latin1', 0, 3) !== 'ID3') return { present: false, supported: false, reason: '未找到 ID3v2 标签' };
  const version = buf[3];
  const revision = buf[4];
  const flags = buf[5];
  const size = syncsafeDecode(buf, 6);
  const tagEnd = 10 + size;
  if (tagEnd > buf.length) return { present: true, supported: false, reason: 'ID3v2 标签长度异常' };
  if (version !== 3 && version !== 4) return { present: true, supported: false, reason: `仅支持 ID3v2.3 / 2.4（当前为 2.${version}）` };
  if (flags & 0x80) return { present: true, supported: false, reason: '标签启用了 unsynchronisation' };
  if (flags & 0x40) return { present: true, supported: false, reason: '标签含扩展头' };
  if (flags & 0x10) return { present: true, supported: false, reason: '标签含 footer' };
  const frames = [];
  let p = 10;
  while (p + 10 <= tagEnd) {
    if (buf[p] === 0) break;
    const id = buf.toString('latin1', p, p + 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) return { present: true, supported: false, reason: 'ID3v2 帧头异常' };
    const rawSize = buf.readUInt32BE(p + 4);
    const frameSize = version === 4 ? syncsafeDecode(buf, p + 4) : rawSize;
    if (frameSize <= 0 || p + 10 + frameSize > tagEnd) return { present: true, supported: false, reason: 'ID3v2 帧长度异常' };
    frames.push({ id, start: p, headerEnd: p + 10, end: p + 10 + frameSize, size: frameSize, flagsHi: buf[p + 8], flagsLo: buf[p + 9] });
    p += 10 + frameSize;
  }
  return { present: true, supported: true, version, revision, flags, size, tagEnd, frames, paddingStart: p, padding: buf.subarray(p, tagEnd) };
}

function parseApicFrame(buf, frame) {
  const start = frame.headerEnd;
  const end = frame.end;
  if (end - start < 4) return null;
  const encoding = buf[start];
  if (![0, 1, 2, 3].includes(encoding)) return null;
  const mimeStart = start + 1;
  const mimeEnd = buf.indexOf(0, mimeStart);
  if (mimeEnd < 0 || mimeEnd >= end) return null;
  const mime = buf.toString('latin1', mimeStart, mimeEnd);
  const picTypePos = mimeEnd + 1;
  if (picTypePos >= end) return null;
  const picType = buf[picTypePos];
  const descStart = picTypePos + 1;
  let descEnd = -1;
  if (encoding === 1 || encoding === 2) {
    for (let d = descStart; d + 1 < end; d += 2) {
      if (buf[d] === 0 && buf[d + 1] === 0) { descEnd = d + 2; break; }
    }
  } else {
    const z = buf.indexOf(0, descStart);
    if (z >= 0 && z < end) descEnd = z + 1;
  }
  if (descEnd < 0 || descEnd >= end) return null;
  return { encoding, mime, picType, picTypePos, descStart, descEnd, imageStart: descEnd, imageBytes: end - descEnd };
}

/**
 * 构造 Apple Music/消费者兼容的 APIC 帧：
 *   encoding=0(Latin-1)、MIME 规范、picture type、空描述(单个 0 结束符)、原始 JPEG 字节。
 * 不再沿用源帧的 UTF-16 空描述（encoding=1 + FF FE 00 00）等非规范头。
 */
function buildCanonicalApicFrame(version, frame, imageBytes, picType, mime) {
  const payload = Buffer.concat([
    Buffer.from([0]),
    Buffer.from(`${mime}\0`, 'latin1'),
    Buffer.from([picType]),
    Buffer.from([0]),
    imageBytes,
  ]);
  const header = Buffer.alloc(10);
  header.write('APIC', 0, 'latin1');
  if (version === 4) syncsafeEncode(payload.length).copy(header, 4);
  else header.writeUInt32BE(payload.length, 4);
  header[8] = frame.flagsHi;
  header[9] = frame.flagsLo;
  return Buffer.concat([header, payload]);
}

/**
 * 解析 MP3 的 ID3v2 / APIC，并判断主封面是否已是 Front Cover(3)。
 * Apple Music 不把 picture type=0(Other) 当专辑封面；若一组 APIC 中没有 3，
 * 把第一张提升为 3（有 3 时保持原样，不改变任何帧）。
 */
function analyzeMp3ApicBuffer(buf) {
  const tag = parseId3v2Tag(buf);
  if (!tag.present || !tag.supported) return { ok: false, reason: tag.reason || '不支持的 ID3v2 标签' };
  const apicFrames = tag.frames.filter((f) => f.id === 'APIC');
  const apics = apicFrames.map((f) => parseApicFrame(buf, f));
  if (apics.some((a) => !a)) return { ok: false, reason: 'APIC 帧结构无法安全解析' };
  const frontIndex = apics.findIndex((a) => a.picType === 3);
  const primaryIndex = frontIndex >= 0 ? frontIndex : (apics.length > 0 ? 0 : -1);
  const primaryNeedsHeader = primaryIndex >= 0 && (
    apics[primaryIndex].picType !== 3 ||
    apics[primaryIndex].encoding !== 0 ||
    apics[primaryIndex].descEnd - apics[primaryIndex].descStart !== 1 ||
    buf[apics[primaryIndex].descStart] !== 0
  );
  return {
    ok: true, tag, apicFrames, apics,
    hasFront: frontIndex >= 0,
    frontIndex,
    primaryIndex,
    primaryNeedsHeader,
    promoteIndex: apics.length > 0 && frontIndex < 0 ? 0 : -1,
  };
}

async function inspectMp3ApicFront(inputPath) {
  try {
    const analysis = analyzeMp3ApicBuffer(await readFile(inputPath));
    if (!analysis.ok) return analysis;
    return {
      ok: true,
      count: analysis.apics.length,
      pictureTypes: analysis.apics.map((a) => a.picType),
      hasFront: analysis.hasFront,
      needsPromotion: analysis.promoteIndex >= 0,
      needsNormalization: analysis.primaryIndex >= 0 && (analysis.promoteIndex >= 0 || analysis.primaryNeedsHeader),
    };
  } catch (err) {
    return { ok: false, reason: String(err.message || err) };
  }
}

async function rewriteMp3Id3Apic(inputPath, outputPath, coverDecisions) {
  const buf = await readFile(inputPath);
  const analysis = analyzeMp3ApicBuffer(buf);
  if (!analysis.ok) return { ok: false, reason: analysis.reason };
  const { tag, apics, promoteIndex } = analysis;
  if (apics.length !== coverDecisions.length) return { ok: false, reason: 'APIC 帧数量与探测到的内嵌图片数量不一致' };
  for (let i = 0; i < apics.length; i += 1) {
    if (apics[i].imageBytes !== coverDecisions[i].originalBytes) return { ok: false, reason: 'APIC 图片与探测流无法一一对应' };
  }
  let apicIdx = 0;
  let replaced = 0;
  let frontPromoted = false;
  let headerNormalized = 0;
  const pieces = [];
  for (const frame of tag.frames) {
    if (frame.id !== 'APIC') { pieces.push(buf.subarray(frame.start, frame.end)); continue; }
    const apic = apics[apicIdx];
    const decision = coverDecisions[apicIdx];
    const thisIdx = apicIdx;
    const isPrimary = thisIdx === analysis.primaryIndex;
    const promoteThis = thisIdx === promoteIndex;
    apicIdx += 1;
    if (decision.action === 'compressed' && decision.replacementFile) {
      const jpeg = await readFile(decision.replacementFile);
      pieces.push(buildCanonicalApicFrame(tag.version, frame, jpeg, promoteThis ? 3 : apic.picType, 'image/jpeg'));
      replaced += 1;
      if (promoteThis) frontPromoted = true;
      if (isPrimary && (apic.picType !== 3 || apic.encoding !== 0 || apic.descEnd - apic.descStart !== 1 || buf[apic.descStart] !== 0)) headerNormalized += 1;
    } else if (isPrimary && (promoteThis || analysis.primaryNeedsHeader)) {
      // 图像无需重编码：保留原始图片字节，只把主 APIC 头规范为
      // encoding=0 / 空描述(单个 0) / picture type=3；MIME 按实际图片格式规范化。
      const imageBytes = buf.subarray(apic.imageStart, frame.end);
      const mime = decision.format === 'jpeg' ? 'image/jpeg'
        : decision.format === 'png' ? 'image/png'
          : decision.format === 'webp' ? 'image/webp'
            : (apic.mime || 'image/jpeg');
      pieces.push(buildCanonicalApicFrame(tag.version, frame, imageBytes, 3, mime));
      if (promoteThis) frontPromoted = true;
      headerNormalized += 1;
    } else {
      pieces.push(buf.subarray(frame.start, frame.end));
    }
  }
  pieces.push(tag.padding);
  const body = Buffer.concat(pieces);
  const header = Buffer.from(buf.subarray(0, 10));
  syncsafeEncode(body.length).copy(header, 6);
  const out = Buffer.concat([header, body, buf.subarray(tag.tagEnd)]);
  await writeFile(outputPath, out);
  return {
    ok: true, replaced, frontPromoted, headerNormalized,
    inputPictureTypes: apics.map((a) => a.picType),
    inputPrimaryEncoding: analysis.primaryIndex >= 0 ? apics[analysis.primaryIndex].encoding : null,
    primaryPictureType: apics.length ? 3 : null,
    version: tag.version, newTagSize: body.length, audioTailUnchanged: true,
  };
}

function lossyMimeInfo(inputInfo, inputPath) {
  const fmt = String(inputInfo.format.name || '').toLowerCase();
  const ext = path.extname(inputPath).toLowerCase();
  if (fmt.split(',').includes('mp3') || ext === '.mp3') return { mime: 'audio/mpeg', ext: '.mp3' };
  if (fmt.includes('mp4') || fmt.includes('mov') || ['.m4a', '.m4b', '.mp4', '.m4r'].includes(ext)) return { mime: 'audio/mp4', ext: ext || '.m4a' };
  if (fmt.includes('ogg')) return { mime: 'audio/ogg', ext: ext || '.ogg' };
  if (fmt.includes('asf') || ext === '.wma') return { mime: 'audio/x-ms-wma', ext: ext || '.wma' };
  if (fmt === 'aac' || ext === '.aac') return { mime: 'audio/aac', ext: ext || '.aac' };
  return { mime: 'application/octet-stream', ext: ext || '.bin' };
}

async function remuxLossyWithCovers(inputPath, outputPath, inputInfo, coverDecisions, tools) {
  const fmt = String(inputInfo.format.name || '').toLowerCase();
  let formatArgs;
  if (fmt.includes('mp4') || fmt.includes('mov')) formatArgs = ['-movflags', '+faststart', '-f', 'ipod'];
  else if (fmt.split(',').includes('mp3')) formatArgs = ['-id3v2_version', '3', '-write_id3v1', '1', '-f', 'mp3'];
  else if (fmt.includes('ogg')) formatArgs = ['-f', 'ogg'];
  else if (fmt.includes('asf')) formatArgs = ['-f', 'asf'];
  else throw new Error(`容器 ${fmt || '未知'} 暂不支持流复制重封装`);

  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', inputPath];
  const replacementFiles = [];
  for (const d of coverDecisions) if (d.action === 'compressed' && d.replacementFile) replacementFiles.push(d.replacementFile);
  for (const f of replacementFiles) args.push('-i', f);
  args.push('-map', `0:${inputInfo.audio.index}`);
  const videoCodecArgs = [];
  const videoDispArgs = [];
  const videoMetaArgs = [];
  let vOut = 0;
  let nextReplacement = 1;
  for (const d of coverDecisions) {
    if (d.action === 'compressed' && d.replacementFile) args.push('-map', `${nextReplacement++}:v:0`);
    else args.push('-map', `0:${d.index}`);
    videoCodecArgs.push(`-c:v:${vOut}`, 'copy');
    videoDispArgs.push(`-disposition:v:${vOut}`, 'attached_pic');
    videoMetaArgs.push(`-map_metadata:s:v:${vOut}`, `0:s:${d.index}`);
    vOut += 1;
  }
  args.push('-map_metadata', '0', '-map_chapters', '0', '-c:a', 'copy', ...videoCodecArgs, ...videoDispArgs, ...videoMetaArgs, ...formatArgs, outputPath);
  await mustRun(tools.ffmpeg, args, '有损源封面重封装');
  return { format: fmt };
}

function coverReportFromDecisions(coverDecisions) {
  return coverDecisions.map((d) => {
    const out = {
      streamIndex: d.index, action: d.action, format: d.format, originalFormat: d.originalFormat || d.format,
      originalBytes: d.originalBytes, finalBytes: d.finalBytes,
      originalWidth: d.width, originalHeight: d.height,
      width: d.result ? d.result.width : d.width, height: d.result ? d.result.height : d.height,
      codec: d.codec,
    };
    if (d.result) {
      out.quality = d.result.quality;
      out.trials = d.result.trials;
      out.elapsedMs = d.result.elapsedMs;
      out.resized = d.result.resized;
      out.withinLimit = d.result.withinLimit;
    }
    if (d.keepReason) out.keepReason = d.keepReason;
    if (d.warning) out.warning = d.warning;
    return out;
  });
}

async function passThroughLossy(inputPath, options = {}, preInfo = null) {
  const tools = options.tools || resolveTools();
  const policy = { ...COVER_POLICY, ...(options.policy || {}) };
  const startedAll = performance.now();
  const displayName = options.originalName || path.basename(inputPath);
  const suggestedName = displayName;
  const workDir = options.workDir || await mkdtemp(path.join(os.tmpdir(), 'music-workbench-'));
  await mkdir(workDir, { recursive: true });
  const outputPath = options.outputPath || path.join(workDir, suggestedName);
  const log = [];
  try {
    log.push('probe');
    const inputInfo = preInfo || summarizeProbe(await probeFile(inputPath, tools));
    if (!inputInfo.audio) {
      const err = new Error('输入文件中没有可处理的音频流');
      err.code = 'NO_AUDIO';
      throw err;
    }
    const picBytes = await attachedPictureBytes(inputPath, tools);
    const pictures = inputInfo.pictures.map((p) => ({ ...p, bytes: picBytes.get(p.index) || 0 }));
    const fmt = String(inputInfo.format.name || '').toLowerCase();
    const isMp3 = fmt.split(',').includes('mp3');
    const mp3FrontIn = isMp3 ? await inspectMp3ApicFront(inputPath) : null;
    const coverDecisions = [];
    const warnings = [];
    let replacementSeq = 0;
    for (const pic of pictures) {
      if (!coverNeedsProcessing(pic, policy)) {
        const small = Number(pic.width) < policy.minWidth || Number(pic.height) < policy.minHeight;
        coverDecisions.push({ ...pic, action: 'kept', keepReason: small ? 'small' : 'already-optimal', originalBytes: pic.bytes, finalBytes: pic.bytes, format: pic.codec === 'mjpeg' ? 'jpeg' : pic.codec });
        continue;
      }
      try {
        log.push(`cover-${pic.index}`);
        const coverSource = await extractCoverForEncoding(inputPath, pic.index, pic.codec, workDir, replacementSeq, tools);
        const best = await compressCoverJpeg(coverSource, pic.width, pic.height, workDir, tools, policy);
        const replacementFile = path.join(workDir, `chosen-cover-${replacementSeq}.jpg`);
        await writeCopy(best.file, replacementFile);
        coverDecisions.push({
          ...pic, action: 'compressed', originalBytes: pic.bytes, finalBytes: best.size, format: 'jpeg',
          originalFormat: pic.codec === 'mjpeg' ? 'jpeg' : pic.codec, replacementFile, result: best,
        });
        replacementSeq += 1;
      } catch (err) {
        warnings.push(`封面 #${pic.index + 1} 压缩失败，已保留原封面：${err.message || err}`);
        coverDecisions.push({ ...pic, action: 'kept', originalBytes: pic.bytes, finalBytes: pic.bytes, format: pic.codec === 'mjpeg' ? 'jpeg' : pic.codec, warning: String(err.message || err) });
      }
    }
    let coverReport = coverReportFromDecisions(coverDecisions);
    const needsCompressedRewrite = coverDecisions.some((d) => d.action === 'compressed' && d.replacementFile);
    const needsApicNormalization = !!(isMp3 && mp3FrontIn && mp3FrontIn.ok && mp3FrontIn.needsNormalization);
    const needsRewrite = needsCompressedRewrite || needsApicNormalization;
    let method = 'copy';
    let rewriteInfo = null;
    let fallbackCopy = false;
    log.push('passthrough');
    if (!needsRewrite) {
      await copyFile(inputPath, outputPath);
    } else if (isMp3) {
      const r = await rewriteMp3Id3Apic(inputPath, outputPath, coverDecisions);
      if (r.ok) { method = 'id3v2-apic'; rewriteInfo = r; }
      else {
        try {
          await remuxLossyWithCovers(inputPath, outputPath, inputInfo, coverDecisions, tools);
          method = 'remux-copy';
          warnings.push(`MP3 标签采用流复制重封装：${r.reason}`);
        } catch (err) {
          fallbackCopy = true; method = 'copy-fallback';
          warnings.push(`无法安全改写 MP3 标签（${r.reason}），已原样输出原文件：${err.message || err}`);
        }
      }
    } else {
      try {
        await remuxLossyWithCovers(inputPath, outputPath, inputInfo, coverDecisions, tools);
        method = 'remux-copy';
      } catch (err) {
        fallbackCopy = true; method = 'copy-fallback';
        warnings.push(`该容器无法安全调整封面，已原样输出原文件：${err.message || err}`);
      }
    }
    if (fallbackCopy) {
      await copyFile(inputPath, outputPath);
      coverReport = coverDecisions.map((d) => ({
        streamIndex: d.index, action: 'kept', format: d.codec === 'mjpeg' ? 'jpeg' : d.codec, originalFormat: d.codec === 'mjpeg' ? 'jpeg' : d.codec,
        originalBytes: d.originalBytes, finalBytes: d.originalBytes, originalWidth: d.width, originalHeight: d.height,
        width: d.width, height: d.height, codec: d.codec, warning: '容器不支持安全改写，已原样保留',
      }));
    }

    log.push('verify');
    let outputProbe = await probeFile(outputPath, tools);
    let outputInfo = summarizeProbe(outputProbe);
    let injectedTags = [];
    if (method === 'remux-copy' && (fmt.includes('mp4') || fmt.includes('mov'))) {
      const pre = sameTags(inputInfo.format.tags, outputInfo.format.tags);
      if (pre.missing.length) {
        try {
          injectedTags = await injectMissingTags(outputPath, inputInfo.format.tags, outputInfo.format.tags);
          if (injectedTags.length) { outputProbe = await probeFile(outputPath, tools); outputInfo = summarizeProbe(outputProbe); }
        } catch (err) { warnings.push(`自定义标签补写失败：${err.message || err}`); }
      }
    }
    const outPicBytes = await attachedPictureBytes(outputPath, tools);
    outputInfo.pictures = outputInfo.pictures.map((p) => ({ ...p, bytes: outPicBytes.get(p.index) || 0 }));
    const outputStat = await stat(outputPath);
    const tagCheck = sameTags(inputInfo.format.tags, outputInfo.format.tags);
    const audioCodecSame = outputInfo.audio && outputInfo.audio.codec === inputInfo.audio.codec;
    const formatOk = outputInfo.audio && outputInfo.audio.sampleRate === inputInfo.audio.sampleRate && outputInfo.audio.channels === inputInfo.audio.channels;
    const coverCountOk = pictures.length === outputInfo.pictures.length;
    let frontCoverOk = null;
    let outputPictureTypes = null;
    if (isMp3) {
      const mp3FrontOut = await inspectMp3ApicFront(outputPath);
      if (mp3FrontOut.ok) {
        outputPictureTypes = mp3FrontOut.pictureTypes;
        frontCoverOk = mp3FrontOut.count > 0 ? mp3FrontOut.hasFront : null;
      } else if (pictures.length > 0) {
        frontCoverOk = false;
        warnings.push(`MP3 封面类型校验失败：${mp3FrontOut.reason}`);
      }
      if (frontCoverOk === false) warnings.push('MP3 主封面不是 Front Cover(3)，Apple Music 可能不显示封面');
    }
    let pcmIn = null; let pcmOut = null; let pcmMatch = true;
    if (method !== 'copy' && method !== 'copy-fallback') {
      pcmIn = await pcmMd5(inputPath, tools);
      pcmOut = await pcmMd5(outputPath, tools);
      pcmMatch = pcmIn && pcmOut ? pcmIn === pcmOut : null;
    }
    const source = classifyAudioCodec(inputInfo.audio.codec);
    const verification = {
      mode: 'passthrough',
      method,
      exactCopy: method === 'copy' || method === 'copy-fallback',
      audioUnchanged: audioCodecSame && pcmMatch !== false,
      audioCodecSame,
      formatOk: !!formatOk,
      coverCountOk,
      tagsOk: tagCheck.ok,
      tagMissing: tagCheck.missing,
      tagChanged: tagCheck.changed,
      injectedTags,
      pcmIn, pcmOut, pcmMatch,
      sourceLossless: source.lossless,
      rewrite: rewriteInfo,
      ...(isMp3 ? { frontCoverOk, pictureTypes: outputPictureTypes } : {}),
      ok: audioCodecSame && !!formatOk && coverCountOk && tagCheck.ok && pcmMatch !== false && frontCoverOk !== false,
    };
    if (!tagCheck.ok) warnings.push(`直通输出后部分标签有差异：${[...tagCheck.missing, ...tagCheck.changed].join(', ')}`);
    return {
      ok: true,
      kind: 'passthrough',
      mode: 'passthrough',
      mime: lossyMimeInfo(inputInfo, displayName).mime,
      source: { ...source, convertedToAlac: false },
      inputPath, outputPath, suggestedName,
      input: inputInfo,
      inputPictures: pictures,
      output: { ...outputInfo, size: outputStat.size },
      cover: coverReport[0] || null,
      covers: coverReport,
      verification,
      warnings,
      timings: { totalMs: Math.round(performance.now() - startedAll) },
    };
  } catch (err) {
    err.workDir = workDir;
    err.stage = log[log.length - 1] || 'init';
    throw err;
  }
}

/**
 * 对外统一入口：
 *   - 无损源 → 始终编码为 ALAC；
 *   - 有损/未知源 → 默认原格式直通（仅整理过大封面），allowLossy:true 时才转 ALAC（仅统一格式）。
 */
export async function convertToAlac(inputPath, options = {}) {
  const tools = options.tools || resolveTools();
  const probe = await probeFile(inputPath, tools);
  const info = summarizeProbe(probe);
  if (!info.audio) {
    const err = new Error('输入文件中没有可转换的音频流');
    err.code = 'NO_AUDIO';
    throw err;
  }
  const source = classifyAudioCodec(info.audio.codec);
  if (source.lossless || options.allowLossy === true) return encodeAlac(inputPath, options);
  return passThroughLossy(inputPath, options, info);
}

async function writeCopy(src, dst) {
  const data = await readFile(src);
  const handle = await open(dst, 'w');
  try {
    await handle.writeFile(data);
  } finally {
    await handle.close();
  }
}

/** 供 UI 展示的轻量元数据（不携带整段歌词/二进制）。 */
export function publicSummary(result) {
  const tags = result.input.format.tags || {};
  const titleKey = Object.keys(tags).find((k) => k.toLowerCase() === 'title');
  const artistKey = Object.keys(tags).find((k) => k.toLowerCase() === 'artist');
  const albumKey = Object.keys(tags).find((k) => k.toLowerCase() === 'album');
  return {
    ok: true,
    kind: result.kind || 'alac',
    mode: result.mode || result.kind || 'alac',
    mime: result.mime || 'audio/mp4',
    source: result.source || { kind: result.verification && result.verification.sourceLossless ? 'lossless' : 'unknown', lossless: !!(result.verification && result.verification.sourceLossless), convertedToAlac: (result.kind || 'alac') === 'alac' },
    suggestedName: result.suggestedName,
    input: {
      formatName: result.input.format.name,
      duration: result.input.format.duration,
      size: result.input.format.size,
      bitRate: result.input.format.bitRate,
      audio: result.input.audio,
      tagCount: Object.keys(tags).length,
      tagKeys: Object.keys(tags),
      title: titleKey ? tags[titleKey] : '',
      artist: artistKey ? tags[artistKey] : '',
      album: albumKey ? tags[albumKey] : '',
      coverCount: result.inputPictures.length,
    },
    output: {
      size: result.output.size,
      duration: result.output.format.duration,
      bitRate: result.output.format.bitRate,
      audio: result.output.audio,
      tagCount: Object.keys(result.output.format.tags || {}).length,
    },
    cover: result.cover,
    covers: result.covers,
    verification: result.verification,
    warnings: result.warnings,
    timings: result.timings,
  };
}

export { cleanNameForOutput };
