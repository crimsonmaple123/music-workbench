#!/usr/bin/env node
/**
 * 自包含冒烟测试：只使用 FFmpeg 合成的正弦波与测试卡，不依赖任何真实歌曲。
 * 运行：node ALAC-Encoder/workbench/tests/smoke.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { convertToAlac, resolveTools } from '../alac-core.mjs';

const tools = resolveTools();
const root = await mkdtemp(path.join(os.tmpdir(), 'music-workbench-smoke-'));

function ff(args, label) {
  const r = spawnSync(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${label} failed: ${r.stderr || r.stdout}`);
}

function syncsafe(buf, offset) {
  return ((buf[offset] & 0x7f) << 21) | ((buf[offset + 1] & 0x7f) << 14) | ((buf[offset + 2] & 0x7f) << 7) | (buf[offset + 3] & 0x7f);
}

async function setApicPictureType(file, type) {
  const buf = await readFile(file);
  assert.equal(buf.toString('latin1', 0, 3), 'ID3');
  const version = buf[3];
  assert.ok(version === 3 || version === 4);
  const end = 10 + syncsafe(buf, 6);
  let p = 10;
  let changed = 0;
  while (p + 10 <= end && buf[p] !== 0) {
    const id = buf.toString('latin1', p, p + 4);
    const size = version === 4 ? syncsafe(buf, p + 4) : buf.readUInt32BE(p + 4);
    if (id === 'APIC') {
      const mimeEnd = buf.indexOf(0, p + 11);
      assert.ok(mimeEnd > p && mimeEnd < p + 10 + size);
      buf[mimeEnd + 1] = type;
      changed += 1;
    }
    p += 10 + size;
  }
  assert.ok(changed > 0, 'fixture has no APIC frame');
  await writeFile(file, buf);
}

async function firstApicHeader(file) {
  const buf = await readFile(file);
  const version = buf[3];
  const end = 10 + syncsafe(buf, 6);
  let p = 10;
  while (p + 10 <= end && buf[p] !== 0) {
    const id = buf.toString('latin1', p, p + 4);
    const size = version === 4 ? syncsafe(buf, p + 4) : buf.readUInt32BE(p + 4);
    if (id === 'APIC') {
      const d = buf.subarray(p + 10, p + 10 + size);
      const mimeEnd = d.indexOf(0, 1);
      return { encoding: d[0], mime: d.toString('latin1', 1, mimeEnd), type: d[mimeEnd + 1], descEnd: d[mimeEnd + 2] };
    }
    p += 10 + size;
  }
  throw new Error('APIC not found');
}

try {
  const inputDir = path.join(root, 'in');
  await mkdir(inputDir);
  const cover = path.join(root, 'cover.jpg');
  ff(['-f', 'lavfi', '-i', 'testsrc2=size=640x640:rate=1', '-frames:v', '1', '-q:v', '2', cover], 'cover fixture');

  const flac = path.join(inputDir, 'smoke.flac');
  ff(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.8', '-i', cover, '-map', '0:a', '-map', '1:v',
    '-c:a', 'flac', '-c:v', 'copy', '-disposition:v:0', 'attached_pic',
    '-metadata', 'title=Smoke FLAC', '-metadata', 'artist=Smoke Test', flac], 'FLAC fixture');

  const mp3 = path.join(inputDir, 'type0.mp3');
  ff(['-f', 'lavfi', '-i', 'sine=frequency=660:duration=0.8', '-i', cover, '-map', '0:a', '-map', '1:v',
    '-c:a', 'libmp3lame', '-b:a', '128k', '-c:v', 'copy', '-id3v2_version', '3',
    '-metadata', 'title=Smoke MP3 type0', '-metadata', 'artist=Smoke Test',
    '-metadata:s:v', 'title=Album cover', '-metadata:s:v', 'comment=Cover (front)', '-write_id3v1', '1', mp3], 'MP3 fixture');
  await setApicPictureType(mp3, 0);
  assert.equal((await firstApicHeader(mp3)).type, 0);

  // 1) 无损源 → ALAC；封面 640→600 JPEG；PCM 校验通过。
  const alac = await convertToAlac(flac, { workDir: path.join(root, 'out-alac') });
  assert.equal(alac.kind, 'alac');
  assert.equal(alac.output.audio.codec, 'alac');
  assert.equal(alac.verification.ok, true);
  assert.equal(alac.verification.pcmMatch, true);
  assert.equal(alac.cover.action, 'compressed');
  assert.equal(alac.cover.width, 600);
  assert.equal(alac.cover.height, 600);
  console.log('PASS  FLAC -> ALAC, 600x600 cover, PCM/tags verified');

  // 2) MP3 默认直通；APIC type 0 → Front Cover(3)，音频帧/PCM 不变。
  const passthrough = await convertToAlac(mp3, { workDir: path.join(root, 'out-mp3') });
  assert.equal(passthrough.kind, 'passthrough');
  assert.equal(passthrough.verification.method, 'id3v2-apic');
  assert.equal(passthrough.verification.frontCoverOk, true);
  assert.deepEqual(passthrough.verification.pictureTypes, [3]);
  assert.equal(passthrough.verification.rewrite.frontPromoted, true);
  assert.equal(passthrough.verification.pcmMatch, true);
  assert.equal(passthrough.verification.ok, true);
  const outHeader = await firstApicHeader(passthrough.outputPath);
  assert.deepEqual(outHeader, { encoding: 0, mime: 'image/jpeg', type: 3, descEnd: 0 });
  console.log('PASS  MP3 type0 -> Front Cover(3), Latin-1/empty description, audio verified');

  // 3) 封面无需重编码时也只规范 APIC 头，不重编码图片。
  const kept = await convertToAlac(mp3, {
    workDir: path.join(root, 'out-kept'),
    policy: { minWidth: 10000, minHeight: 10000 },
  });
  assert.equal(kept.verification.method, 'id3v2-apic');
  assert.equal(kept.verification.rewrite.replaced, 0);
  assert.equal(kept.verification.rewrite.frontPromoted, true);
  assert.equal(kept.verification.rewrite.headerNormalized, 1);
  assert.equal(kept.verification.frontCoverOk, true);
  assert.deepEqual(await firstApicHeader(kept.outputPath), { encoding: 0, mime: 'image/jpeg', type: 3, descEnd: 0 });
  console.log('PASS  kept cover: header normalized only, image not re-encoded');
  console.log('\nAll smoke tests passed.');
} finally {
  await rm(root, { recursive: true, force: true });
}
