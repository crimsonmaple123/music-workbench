#!/usr/bin/env node
/*
 * 从原始解密工作台备份生成两个合并版 HTML：
 *   1) 音乐平台加密音频转换工具\音乐解密工作台.html  —— 默认进入原解密页
 *   2) 音乐工作台.html（工作区根目录）                 —— 默认进入 ALAC 红白页
 * 原解密 DOM / CSS / Worker 原样保留，仅在顶栏之外追加模式切换与 ALAC 模块，
 * 并给原全局拖放监听加一个“ALAC 模式直接返回”的保护，避免拖入 ALAC 的文件被解密脚本误处理。
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE = path.resolve(__dirname, '..', '..');
const FRONT = path.join(__dirname, 'frontend');
const ORIGINAL = path.join(FRONT, 'decrypt-original.html');
const OUT_NESTED = path.join(WORKSPACE, '音乐平台加密音频转换工具', '音乐解密工作台.html');
const OUT_ROOT = path.join(WORKSPACE, '音乐工作台.html');

const [original, css, js, markup] = await Promise.all([
  readFile(ORIGINAL, 'utf8'),
  readFile(path.join(FRONT, 'alac-style.css'), 'utf8'),
  readFile(path.join(FRONT, 'alac-app.js'), 'utf8'),
  readFile(path.join(FRONT, 'alac-markup.html'), 'utf8'),
]);

function replaceOnce(text, from, to, label) {
  const first = text.indexOf(from);
  if (first < 0) throw new Error(`构建失败：找不到注入点 ${label}`);
  if (text.indexOf(from, first + from.length) >= 0) throw new Error(`构建失败：注入点 ${label} 不唯一`);
  return text.slice(0, first) + to + text.slice(first + from.length);
}

function guardOriginalDrag(text) {
  let out = text;
  const guard = "if(document.body.classList.contains('wb-mode-alac'))return;";
  out = replaceOnce(out,
    "window.addEventListener('dragenter',e=>{if(!hasFiles(e))return;",
    `window.addEventListener('dragenter',e=>{${guard}if(!hasFiles(e))return;`,
    'dragenter');
  out = replaceOnce(out,
    "window.addEventListener('dragover',e=>{if(!hasFiles(e))return;",
    `window.addEventListener('dragover',e=>{${guard}if(!hasFiles(e))return;`,
    'dragover');
  out = replaceOnce(out,
    "window.addEventListener('dragleave',e=>{if(!hasFiles(e))return;",
    `window.addEventListener('dragleave',e=>{${guard}if(!hasFiles(e))return;`,
    'dragleave');
  out = replaceOnce(out,
    "window.addEventListener('drop',e=>{\n    if(!e.dataTransfer)return;",
    `window.addEventListener('drop',e=>{\n    ${guard}\n    if(!e.dataTransfer)return;`,
    'drop');
  return out;
}

function build(defaultMode) {
  let html = guardOriginalDrag(original);
  const bodyTag = defaultMode === 'alac'
    ? '<body class="wb-mode-alac" data-wb-default="alac">'
    : '<body data-wb-default="decrypt">';
  html = replaceOnce(html, '<body>', bodyTag, '<body>');
  html = replaceOnce(html, '</head>', `<style id="wb-unified-style">\n${css}\n</style>\n</head>`, '</head>');
  html = replaceOnce(html, '</body>', `\n${markup}\n<script id="wb-alac-app">\n${js}\n</script>\n</body>`, '</body>');
  return html;
}

const nested = build('decrypt');
const root = build('alac');
await writeFile(OUT_NESTED, nested, 'utf8');
await writeFile(OUT_ROOT, root, 'utf8');

const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
console.log(`✓ ${OUT_NESTED}  ${Buffer.byteLength(nested)} bytes  sha256:${hash(nested)}`);
console.log(`✓ ${OUT_ROOT}  ${Buffer.byteLength(root)} bytes  sha256:${hash(root)}`);
