#!/usr/bin/env node
/*
 * 音乐工作台 · 本地服务
 * ------------------------------------------------------------
 * - 仅监听 127.0.0.1，不对外网开放。
 * - 静态托管工作区里的 HTML；POST /api/convert 在本机调用 FFmpeg 转 ALAC。
 * - 无任何 npm 依赖，Node.js 18+ 即可。
 */
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';

import {
  COVER_POLICY, WORKSPACE_DIR, convertToAlac, engineStatus, publicSummary, resolveTools,
} from './alac-core.mjs';

const HOST = process.env.MUSIC_WORKBENCH_HOST || '127.0.0.1';
const argv = process.argv.slice(2);
const argPort = (() => {
  const i = argv.indexOf('--port');
  return i >= 0 ? argv[i + 1] : null;
})();
const PORT = Number(argPort || process.env.MUSIC_WORKBENCH_PORT || process.env.PORT || 8765);
const OPEN_BROWSER = argv.includes('--open') && !process.env.MUSIC_WORKBENCH_NO_OPEN;
const MAX_UPLOAD = 8 * 1024 * 1024 * 1024; // 8 GiB 安全上限
const TMP_ROOT = path.join(os.tmpdir(), 'music-workbench-jobs');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function commonHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,HEAD,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Expose-Headers', 'X-Workbench-Meta, Content-Disposition, Content-Length');
  res.setHeader('Cache-Control', 'no-store');
}

function sendJson(res, status, obj) {
  commonHeaders(res);
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length });
  res.end(body);
}

async function handleStatus(res) {
  const status = await engineStatus();
  sendJson(res, 200, {
    ok: true,
    app: 'music-workbench',
    name: '音乐工作台',
    version: '1.0.0',
    engine: {
      ok: status.ok,
      version: status.version || null,
      firstLine: status.firstLine || null,
      full: !!status.full,
      error: status.error || null,
    },
    policy: { ...COVER_POLICY, allowLossyDefault: false },
    platform: process.platform,
  });
}

function sanitizeBaseName(raw) {
  let name = String(raw || '').trim();
  try { name = decodeURIComponent(name); } catch { /* already decoded by URLSearchParams */ }
  name = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim();
  if (!name) name = 'audio.bin';
  if (name.length > 160) {
    const ext = path.extname(name).slice(0, 16);
    name = name.slice(0, 160 - ext.length) + ext;
  }
  return name;
}

async function receiveUpload(req, filePath) {
  let size = 0;
  const out = createWriteStream(filePath);
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_UPLOAD) {
        const err = new Error('文件超过 8 GiB 上限');
        err.statusCode = 413;
        throw err;
      }
      if (!out.write(chunk)) await once(out, 'drain');
    }
    out.end();
    await once(out, 'finish');
    return size;
  } catch (err) {
    out.destroy();
    try { await rm(filePath, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

async function handleConvert(req, res, url) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: '仅支持 POST' });
    return;
  }
  await mkdir(TMP_ROOT, { recursive: true });
  const jobDir = await mkdtemp(path.join(TMP_ROOT, 'job-'));
  const originalName = sanitizeBaseName(url.searchParams.get('name') || '');
  const inputPath = path.join(jobDir, `input-${originalName}`);
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    try { await rm(jobDir, { recursive: true, force: true }); } catch { /* ignore */ }
  };
  try {
    const started = performance.now();
    const uploaded = await receiveUpload(req, inputPath);
    if (!uploaded) {
      const err = new Error('收到空文件');
      err.statusCode = 400;
      throw err;
    }
    const tools = resolveTools();
    const allowLossy = url.searchParams.get('allowLossy') === '1';
    const result = await convertToAlac(inputPath, { workDir: jobDir, tools, originalName, allowLossy });
    const outputPath = result.outputPath;
    const summary = publicSummary(result);
    summary.uploadBytes = uploaded;
    summary.timings.networkRoundTripMs = Math.round(performance.now() - started);
    const outStat = await stat(outputPath);
    const meta = Buffer.from(JSON.stringify(summary), 'utf8').toString('base64url');
    const outExt = path.extname(result.suggestedName) || (result.kind === 'passthrough' ? '.bin' : '.m4a');
    const fallbackName = result.kind === 'passthrough' ? `output${outExt}` : 'alac-output.m4a';
    commonHeaders(res);
    res.writeHead(200, {
      'Content-Type': result.mime || 'audio/mp4',
      'Content-Length': outStat.size,
      'Content-Disposition': `attachment; filename="${fallbackName}"; filename*=UTF-8''${encodeURIComponent(result.suggestedName)}`,
      'X-Workbench-Meta': meta,
    });
    await pipeline(createReadStream(outputPath), res);
    await cleanup();
  } catch (err) {
    await cleanup();
    if (!res.headersSent) {
      const status = err.statusCode || (err.code === 'NO_AUDIO' ? 422 : 500);
      const message = err.code === 'FFMPEG_FAILED'
        ? err.message
        : (err.message || String(err));
      sendJson(res, status, { ok: false, error: message, stage: err.stage || null });
    } else {
      try { res.destroy(); } catch { /* ignore */ }
    }
  }
}

async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
    return;
  }
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/音乐工作台.html';
  const full = path.resolve(WORKSPACE_DIR, '.' + rel);
  const rootWithSep = WORKSPACE_DIR.endsWith(path.sep) ? WORKSPACE_DIR : WORKSPACE_DIR + path.sep;
  if (!full.startsWith(rootWithSep)) {
    sendJson(res, 403, { ok: false, error: 'Forbidden' });
    return;
  }
  let info;
  try {
    info = await stat(full);
    if (!info.isFile()) throw new Error('not file');
  } catch {
    sendJson(res, 404, { ok: false, error: 'Not Found' });
    return;
  }
  commonHeaders(res);
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
    'Content-Length': info.size,
  });
  if (req.method === 'HEAD') { res.end(); return; }
  await pipeline(createReadStream(full), res);
}

async function requestHandler(req, res) {
  try {
    const url = new URL(req.url || '/', `http://${HOST}`);
    if (req.method === 'OPTIONS') {
      commonHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }
    if (url.pathname === '/api/status') {
      await handleStatus(res);
      return;
    }
    if (url.pathname === '/api/convert') {
      await handleConvert(req, res, url);
      return;
    }
    await serveStatic(req, res, url);
  } catch (err) {
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: err.message || String(err) });
    else { try { res.destroy(); } catch { /* ignore */ } }
  }
}

let server = null;
let activePort = PORT;

function appUrl(port = PORT) {
  return `http://${HOST}:${port}/`;
}

function openBrowser(url) {
  if (process.platform === 'win32') {
    try {
      const child = spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
      return;
    } catch { /* fall through */ }
  }
  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  try {
    const child = spawn(cmd, [url], { detached: true, stdio: 'ignore' });
    child.unref();
  } catch { /* ignore */ }
}

function listenOn(port) {
  return new Promise((resolve, reject) => {
    const candidate = http.createServer(requestHandler);
    const onError = (err) => { candidate.removeListener('listening', onListening); reject(err); };
    const onListening = () => { candidate.removeListener('error', onError); resolve(candidate); };
    candidate.once('error', onError);
    candidate.once('listening', onListening);
    candidate.listen(port, HOST);
  });
}

async function existingWorkbench(port) {
  try {
    const r = await fetch(`http://${HOST}:${port}/api/status`, { signal: AbortSignal.timeout(1200) });
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.app === 'music-workbench' ? j : null;
  } catch { return null; }
}

async function startServer() {
  // 首选端口被别的程序占用时，自动顺延尝试后续端口；不要求用户手动配置环境变量。
  const maxTries = Math.max(1, Math.min(100, Number(process.env.MUSIC_WORKBENCH_PORT_TRIES) || 20));
  const lastPort = Math.min(65535, PORT + maxTries - 1);
  const skipped = [];
  for (let port = PORT; port <= lastPort; port += 1) {
    try {
      server = await listenOn(port);
      activePort = port;
      break;
    } catch (err) {
      if (err && err.code === 'EADDRINUSE') {
        // 如果占用者就是已经运行的音乐工作台，直接复用并打开它。
        const existing = await existingWorkbench(port);
        if (existing) {
          console.log(`音乐工作台服务已在运行：${appUrl(port)}`);
          if (OPEN_BROWSER) openBrowser(appUrl(port));
          // 不用 process.exit：让 Node 正常收尾 fetch 的 keep-alive 句柄，避免 Windows/libuv 退出断言。
          return;
        }
        skipped.push(port);
        continue;
      }
      console.error(`本地服务启动失败（端口 ${port}）：`, (err && err.message) || err);
      process.exitCode = 1;
      return;
    }
  }
  if (!server) {
    console.error(`端口 ${PORT}–${lastPort} 均被占用，无法启动本地服务。`);
    process.exitCode = 1;
    return;
  }
  server.on('error', (err) => console.error('本地服务运行错误：', (err && err.message) || err));
  if (skipped.length) {
    console.log(`提示：端口 ${skipped.join('、')} 已被其他程序占用，已自动改用 ${activePort}。`);
  }
  const status = await engineStatus();
  console.log('┌──────────────────────────────────────────────┐');
  console.log('│              音乐工作台 · 本地服务           │');
  console.log('└──────────────────────────────────────────────┘');
  console.log(`  页面地址 : ${appUrl(activePort)}`);
  console.log(`  引擎     : ${status.ok ? status.firstLine : '未找到 FFmpeg：' + status.error}`);
  console.log(`  封面策略 : 原图 < ${COVER_POLICY.minWidth}×${COVER_POLICY.minHeight} 原样保留；≥600×600 统一整理为 ${COVER_POLICY.targetWidth}×${COVER_POLICY.targetHeight} JPEG，≤${(COVER_POLICY.maxBytes / 1024).toFixed(0)} KiB，质量档搜索`);
  console.log('  仅监听本机 127.0.0.1；关闭此窗口或按 Ctrl+C 即可停止服务。');
  if (OPEN_BROWSER) openBrowser(appUrl(activePort));
}

startServer();

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (server) server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 800).unref();
  });
}
