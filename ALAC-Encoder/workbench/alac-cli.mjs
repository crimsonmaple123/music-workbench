#!/usr/bin/env node
/*
 * 音乐工作台 · 命令行处理入口（拖拽 bat 的共享核心）
 * 用法：node alac-cli.mjs [--allow-lossy] "文件1" "文件2" ...
 *
 * 默认策略与网页一致：
 *   - 无损源（FLAC/WAV/AIFF/APE…）→ 编码为 ALAC .m4a
 *   - 有损源（MP3/AAC/OGG/Opus…）→ 不转 ALAC：原音轨直通，仅按 600×600 / ≤300 KiB 规则整理封面；输出同格式文件
 *   - 加 --allow-lossy：有损源才解码转 ALAC（仅统一格式，不提升音质）
 * 输出写在源文件同目录；永不覆盖已有文件。
 */
import path from 'node:path';
import os from 'node:os';
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';

import { convertToAlac, resolveTools } from './alac-core.mjs';

function uniquePath(dir, suggestedName) {
  const ext = path.extname(suggestedName);
  const base = suggestedName.slice(0, -ext.length);
  let candidate = path.join(dir, suggestedName);
  let n = 1;
  while (existsSync(candidate)) {
    candidate = path.join(dir, `${base} (${n})${ext}`);
    n += 1;
  }
  return candidate;
}

function fmtBytes(n) {
  if (!Number.isFinite(n)) return '?';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / 1024 / 1024).toFixed(2)} MiB`;
}

const rawArgs = process.argv.slice(2).filter(Boolean);
const allowLossy = rawArgs.includes('--allow-lossy');
const files = rawArgs.filter((a) => a !== '--allow-lossy');
if (!files.length) {
  console.log('用法：把一个或多个音频文件拖到“把一个或多个文件拖到这里.bat”上。');
  console.log('      有损源默认原格式直通（不转 ALAC）；如需统一转成 ALAC，可运行：');
  console.log('      node workbench\\alac-cli.mjs --allow-lossy "歌曲.mp3"');
  process.exit(0);
}

const tools = resolveTools();
console.log('音乐工作台 · 音频处理核心（ALAC / 有损源原格式直通）');
console.log(`FFmpeg: ${tools.ffmpeg}`);
if (allowLossy) console.log('高级选项：已允许有损源转为 ALAC（仅统一格式，不会提升音质）');
console.log('');

let okCount = 0;
let unchangedCount = 0;
let failCount = 0;

for (let i = 0; i < files.length; i += 1) {
  const input = path.resolve(files[i]);
  const label = `[${i + 1}/${files.length}] ${path.basename(input)}`;
  if (!existsSync(input)) {
    console.error(`${label}\n  ✗ 文件不存在`);
    failCount += 1;
    continue;
  }
  const dir = path.dirname(input);
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'music-workbench-cli-'));
  let finalOut = '';
  try {
    console.log(label);
    const result = await convertToAlac(input, { workDir, tools, allowLossy, originalName: path.basename(input) });

    if (result.kind === 'passthrough' && result.verification.exactCopy) {
      // 有损源 + 封面不需要调整：原文件本身就是最终结果，同目录无需复制一份。
      console.log(`  ↷ ${result.source.label} 原音轨直通（不转 ALAC）· 封面无需调整 · 原文件保持不变，无需重复输出`);
      console.log(`    音频：${result.output.audio.codec} ${result.output.audio.sampleRate} Hz / ${result.output.audio.channels} ch，文件逐字节未改动`);
      console.log('');
      unchangedCount += 1;
      okCount += 1;
      continue;
    }

    let suggested = result.suggestedName;
    if (result.kind === 'passthrough') {
      // 封面被优化：另存一个带说明的新文件，绝不覆盖原文件。
      const ext = path.extname(suggested);
      suggested = `${suggested.slice(0, -ext.length)} (封面优化)${ext}`;
    }
    finalOut = uniquePath(dir, suggested);
    await copyFile(result.outputPath, finalOut);

    if (result.kind === 'passthrough') {
      console.log(`  ✓ ${path.basename(finalOut)}  ${fmtBytes(result.output.size)}  ${result.source.label} 原音轨直通（不转 ALAC）· 音频码流未重新编码`);
      if (result.verification.method === 'id3v2-apic') {
        const rw = result.verification.rewrite || {};
        console.log(rw.replaced ? '    处理方式：ID3v2 APIC 封面帧级替换（主封面头规范为 Latin-1 / Front Cover(3)），其余标签帧 / 音频帧 / ID3v1 原样保留' : '    处理方式：仅规范主 APIC 头为 Latin-1 / 空描述 / Front Cover(3)，图像字节及其余字节原样保留');
      }
      else if (result.verification.method === 'remux-copy') console.log('    处理方式：FFmpeg 流复制重封装（-c:a copy），未重新编码音频');
      if (result.verification.pcmMatch === true) console.log('    音频校验：源与输出解码 PCM 一致（原码流直通）');
    } else {
      console.log(`  ✓ ${path.basename(finalOut)}  ${fmtBytes(result.output.size)}  ALAC ${result.output.audio.sampleRate} Hz / ${result.output.audio.bitDepth || '?'} bit / ${result.output.audio.channels} ch`);
      if (result.source && result.source.lossless === false) {
        console.log('    注意：源为有损格式，转为 ALAC 仅统一封装格式，不会提升音质；文件体积通常会增大');
      }
    }

    if (result.cover) {
      const c = result.cover;
      const how = c.action === 'compressed'
        ? `压缩 ${fmtBytes(c.originalBytes)} → ${fmtBytes(c.finalBytes)} · JPEG · ${c.width}×${c.height} · q:v ${c.quality} · ${c.trials} 次试编码`
        : `原样保留 ${fmtBytes(c.finalBytes)} · ${c.format} · ${c.width}×${c.height}`;
      console.log(`    封面：${how}`);
      if (result.verification.frontCoverOk === true) console.log(`    主封面类型：Front Cover(3)，APIC 文本编码 Latin-1 / 空描述${result.verification.rewrite && result.verification.rewrite.headerNormalized ? '（已规范）' : ''}`);
    } else {
      console.log('    封面：无内嵌封面');
    }
    console.log(`    标签：${result.verification.tagsOk ? '全部保留' : '有差异 ' + [...(result.verification.tagMissing || []), ...(result.verification.tagChanged || [])].join(', ')}`);
    if (result.kind === 'alac') {
      const v = result.verification;
      if (v.sourceLossless) console.log(`    PCM 校验：${v.pcmMatch ? '一致（无损）' : '不一致'}`);
      else console.log(`    ALAC 解码：${v.decodedOk ? '正常' : '异常'}（源本身有损，不承诺音质提升）`);
    }
    for (const w of result.warnings || []) console.log(`    ⚠ ${w}`);
    okCount += 1;
  } catch (err) {
    console.error(`  ✗ 处理失败：${err.message || err}`);
    if (finalOut) { try { await rm(finalOut, { force: true }); } catch { /* ignore */ } }
    failCount += 1;
  } finally {
    try { await rm(workDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  console.log('');
}

console.log(`完成：成功 ${okCount} 个${unchangedCount ? `（其中 ${unchangedCount} 个有损源原文件保持不变、无需输出）` : ''}，失败 ${failCount} 个。`);
process.exitCode = failCount ? 1 : 0;
