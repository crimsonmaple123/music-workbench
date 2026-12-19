/* ==========================================================================
   音乐工作台 · ALAC 前端模块（独立 IIFE，不触碰原解密脚本的变量与状态）
   ========================================================================== */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const body = document.body;
  const alacApp = $('#alacApp');
  const switchBtn = $('#wbModeSwitch');
  if (!alacApp || !switchBtn) return;

  /* ———————————————————————— 模式切换 ———————————————————————— */
  const originalTitle = document.title;
  const iconLink = $('link[rel="icon"]');
  const originalIcon = iconLink ? iconLink.getAttribute('href') : '';
  const redIcon = 'data:image/svg+xml,' + encodeURIComponent(
    "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='9' fill='#e3001b'/><path d='M13.2 22V9.4l10-2v11' fill='none' stroke='#fff' stroke-width='2.4' stroke-linejoin='round'/><ellipse cx='10.6' cy='22' rx='3' ry='2.4' fill='#fff'/><ellipse cx='20.6' cy='20' rx='3' ry='2.4' fill='#fff'/></svg>"
  );
  const defaultMode = body.dataset.wbDefault === 'alac' ? 'alac' : 'decrypt';
  let mode = defaultMode;

  function applyMode(next, { updateHash = true, scroll = true } = {}) {
    mode = next === 'alac' ? 'alac' : 'decrypt';
    const isAlac = mode === 'alac';
    body.classList.toggle('wb-mode-alac', isAlac);
    alacApp.hidden = !isAlac;
    switchBtn.setAttribute('aria-pressed', String(isAlac));
    const label = isAlac ? '切换到音乐解密工作台' : '切换到 ALAC 无损转换';
    switchBtn.setAttribute('aria-label', label);
    switchBtn.title = label;
    document.title = isAlac ? '音乐工作台 · ALAC 无损转换' : originalTitle;
    if (iconLink) iconLink.setAttribute('href', isAlac ? redIcon : originalIcon);
    if (updateHash) {
      try { history.replaceState(null, '', isAlac ? '#alac' : '#decrypt'); } catch { /* file:// may restrict */ }
    }
    if (scroll) window.scrollTo(0, 0);
    if (isAlac) ensureEngine();
  }

  switchBtn.addEventListener('click', () => applyMode(mode === 'alac' ? 'decrypt' : 'alac'));
  window.addEventListener('hashchange', () => {
    const h = location.hash.replace(/^#/, '').toLowerCase();
    if ((h === 'alac' && mode !== 'alac') || (h === 'decrypt' && mode !== 'decrypt')) applyMode(h, { updateHash: false });
  });

  /* ———————————————————————— 小工具 ———————————————————————— */
  const NOTE_SVG = '<svg viewBox="0 0 64 64" fill="none" aria-hidden="true"><path d="M25 44V18.5c0-1.1.8-2 1.8-2.2l21-4.6c1.4-.3 2.7.7 2.7 2.1V39" stroke="currentColor" stroke-width="5.8" stroke-linecap="round" stroke-linejoin="round"/><ellipse cx="18.2" cy="44.6" rx="8.2" ry="6.3" transform="rotate(-14 18.2 44.6)" fill="currentColor"/><ellipse cx="43.8" cy="39.4" rx="8.2" ry="6.3" transform="rotate(-14 43.8 39.4)" fill="currentColor"/></svg>';
  const CHECK_SVG = '<svg viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="m2.6 7.3 2.8 2.8 6-6.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const X_SVG = '<svg viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="m3.2 3.2 7.6 7.6m0-7.6-7.6 7.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

  const AUDIO_EXT = new Set(['flac', 'wav', 'wave', 'aif', 'aiff', 'aifc', 'm4a', 'm4b', 'mp4', 'mp3', 'aac', 'ogg', 'oga', 'opus', 'ape', 'wv', 'wma', 'ac3', 'dts', 'dsf', 'dff', 'mka', 'caf', 'tta', 'tak', 'm4r']);
  function extOf(name) {
    const m = /\.([^.]+)$/.exec(String(name || ''));
    return m ? m[1].toLowerCase() : '';
  }
  function isAudioName(name) { return AUDIO_EXT.has(extOf(name)); }
  function fmtBytes(n) {
    if (!Number.isFinite(Number(n))) return '—';
    n = Number(n);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 102400 ? 1 : 0)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  }
  function fmtKB(bytes) { return `${Math.round(Number(bytes || 0) / 1024)} KB`; }
  function fmtDuration(sec) {
    if (!Number.isFinite(Number(sec)) || Number(sec) <= 0) return '';
    const total = Math.round(Number(sec));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  }
  function fmtRate(n) {
    n = Number(n);
    if (!n) return '';
    if (n % 1000 === 0) return `${n / 1000} kHz`;
    return `${(n / 1000).toFixed(1)} kHz`;
  }
  function fmtChannels(n, layout) {
    n = Number(n);
    if (n === 1) return '单声道';
    if (n === 2) return '立体声';
    return layout ? String(layout) : (n ? `${n} 声道` : '');
  }
  function codecLabel(codec) {
    const c = String(codec || '').toLowerCase();
    const map = { alac: 'ALAC', flac: 'FLAC', mp3: 'MP3', aac: 'AAC', opus: 'Opus', vorbis: 'OGG Vorbis', wavpack: 'WavPack', ape: 'APE', wma: 'WMA' };
    if (map[c]) return map[c];
    if (c.startsWith('pcm_')) return 'PCM';
    return c ? c.toUpperCase() : 'AUDIO';
  }
  function setSub(job, parts) {
    const box = job.ui.sub;
    box.textContent = '';
    parts.filter(Boolean).forEach((part, i) => {
      if (i) { const dot = document.createElement('span'); dot.className = 'dot'; box.appendChild(dot); }
      const s = document.createElement('span'); s.textContent = part; box.appendChild(s);
    });
  }

  /* ———————————————————————— 本地引擎状态 ———————————————————————— */
  // http(s) 打开时与页面同源；直接双击 file:// 打开时，自动扫描本地服务可能使用的端口段
  // （服务在默认 8765 被占用时会自动顺延到 8766、8767…）。
  let API_BASE = (location.protocol === 'http:' || location.protocol === 'https:') ? '' : 'http://127.0.0.1:8765';
  const LOCAL_PORT_FIRST = 8765;
  const LOCAL_PORT_LAST = 8784;
  const enginePill = $('#alacEnginePill');
  const engineText = $('#alacEngineText');
  const engine = { ready: false, info: null };
  let engineChecked = false;
  let engineChecking = null;

  async function probeService(base, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${base}/api/status`, { cache: 'no-store', signal: ctrl.signal });
      if (!res.ok) return null;
      const info = await res.json();
      return info && info.app === 'music-workbench' ? info : null;
    } catch { return null; }
    finally { clearTimeout(timer); }
  }

  async function locateLocalService() {
    if (location.protocol !== 'file:') {
      const info = await probeService('', 3500);
      return info ? { base: '', info } : null;
    }
    const ports = [];
    for (let p = LOCAL_PORT_FIRST; p <= LOCAL_PORT_LAST; p += 1) ports.push(p);
    const found = await Promise.all(ports.map(async (p) => {
      const base = `http://127.0.0.1:${p}`;
      const info = await probeService(base, 1100);
      return info ? { base, info } : null;
    }));
    return found.find(Boolean) || null;
  }

  async function checkEngine(manual = false) {
    if (engineChecking) return engineChecking;
    enginePill.dataset.state = 'loading';
    engineText.textContent = manual ? '正在重新检测本地引擎…' : '正在检测本地引擎…';
    engineChecking = (async () => {
      try {
        const located = await locateLocalService();
        if (!located) throw new Error('本地转换服务未运行');
        API_BASE = located.base;
        const info = located.info;
        if (!info.engine || !info.engine.ok) throw new Error((info.engine && info.engine.error) || '引擎未就绪');
        engine.ready = true;
        engine.info = info;
        enginePill.dataset.state = 'ready';
        const portLabel = located.base ? ` · 端口 ${located.base.split(':').pop()}` : '';
        engineText.textContent = `本地引擎就绪 · FFmpeg ${info.engine.version}${info.engine.full ? ' full' : ''}${portLabel}`;
        enginePill.title = `引擎：${info.engine.firstLine || info.engine.version}\n点击可重新检测`;
      } catch (err) {
        engine.ready = false;
        engine.info = null;
        enginePill.dataset.state = 'error';
        engineText.textContent = location.protocol === 'file:'
          ? '本地引擎未启动 · 请双击「启动音乐工作台.cmd」'
          : '本地引擎未就绪 · 点击重试';
        enginePill.title = `无法连接本机转换服务：${err.message || err}`;
      } finally {
        engineChecking = null;
      }
    })();
    return engineChecking;
  }
  function ensureEngine() {
    if (!engineChecked) { engineChecked = true; checkEngine(); }
  }
  enginePill.addEventListener('click', () => checkEngine(true));

  /* ———————————————————————— 元素与状态 ———————————————————————— */
  const dropEl = $('#alacDrop');
  const fileInput = $('#alacFileInput');
  const folderInput = $('#alacFolderInput');
  const pickFilesBtn = $('#alacPickFiles');
  const pickFolderBtn = $('#alacPickFolder');
  const resultsEl = $('#alacResults');
  const queueEl = $('#alacQueue');
  const countEl = $('#alacCount');
  const batchEl = $('#alacBatch');
  const clearBtn = $('#alacClear');
  const dirButton = $('#alacDirButton');
  const dirButtonText = $('#alacDirButtonText');
  const dirStatus = $('#alacDirStatus');
  const saveNote = $('#alacSaveNote');
  const autoSaveToggle = $('#alacAutoSave');
  const allowLossyToggle = $('#alacAllowLossy');

  const jobs = [];
  let seq = 0;
  let processing = false;
  let outputDirHandle = null;
  let flashTimer = 0;
  let flashMessage = '';
  const reservedByDir = new WeakMap();

  function currentSaveMode() {
    const checked = $('input[name="alacSaveMode"]:checked');
    return checked ? checked.value : 'download';
  }

  function idleSaveNote() {
    const m = currentSaveMode();
    const auto = !!(autoSaveToggle && autoSaveToggle.checked);
    if (auto) {
      if (m === 'download') return '已开启自动保存：每首转换完成后自动交给浏览器保存；如浏览器询问是否允许下载多个文件，请选择允许。';
      if (m === 'folder') return outputDirHandle ? '已开启自动保存：转换完成后自动写入所选文件夹；重名自动编号，不覆盖原文件。' : '尚未选择输出文件夹：完成后会自动改为浏览器保存；选择文件夹后将直接写入目录。';
      return '已开启自动保存：从文件夹选择或拖入文件夹时自动写回原目录；单个文件或拖入文件会自动交给浏览器保存。';
    }
    if (m === 'download') return '自动保存已关闭：处理完成后点击右侧「保存」按钮；批量文件逐个保存。';
    if (m === 'folder') return outputDirHandle ? '自动保存已关闭：处理完成后点击「保存」写入所选文件夹；重名自动编号，不覆盖原文件。' : '点击上方按钮选择输出文件夹；未选择时可在完成后单独保存。';
    return '自动保存已关闭：从文件夹选择或拖入文件夹时，完成后点击「保存」写回原目录；单个文件将提供保存按钮。';
  }

  function updateSaveUI() {
    const m = currentSaveMode();
    dirButton.hidden = m !== 'folder';
    dirButtonText.textContent = outputDirHandle ? '更换输出文件夹' : '选择输出文件夹';
    dirStatus.classList.remove('ok');
    if (m === 'download') {
      dirStatus.textContent = '浏览器默认下载位置';
    } else if (m === 'folder') {
      if (outputDirHandle) { dirStatus.textContent = `已选择：${outputDirHandle.name}`; dirStatus.classList.add('ok'); }
      else dirStatus.textContent = '尚未选择输出文件夹';
    } else {
      dirStatus.textContent = outputDirHandle ? `源目录写回 · 备用：${outputDirHandle.name}` : '原文件所在文件夹';
      dirStatus.classList.add('ok');
    }
    saveNote.classList.toggle('warn', !!flashMessage);
    saveNote.textContent = flashMessage || idleSaveNote();
  }

  function flashNote(message, warn = true, ms = 3600) {
    flashMessage = message || '';
    clearTimeout(flashTimer);
    updateSaveUI();
    if (message) flashTimer = setTimeout(() => { flashMessage = ''; updateSaveUI(); }, ms);
  }

  $$('input[name="alacSaveMode"]').forEach((r) => r.addEventListener('change', updateSaveUI));
  if (autoSaveToggle) {
    autoSaveToggle.addEventListener('change', () => {
      try { localStorage.setItem('music-workbench-auto-save', autoSaveToggle.checked ? '1' : '0'); } catch { /* ignore */ }
      updateSaveUI();
    });
  }
  if (allowLossyToggle) {
    allowLossyToggle.addEventListener('change', () => {
      try { localStorage.setItem('music-workbench-allow-lossy', allowLossyToggle.checked ? '1' : '0'); } catch { /* ignore */ }
    });
  }

  /* ———————————————————————— 目录选择与写入 ———————————————————————— */
  const canUseDirPicker = () => typeof window.showDirectoryPicker === 'function';

  async function chooseOutputDirectory() {
    if (!canUseDirPicker()) { flashNote('当前浏览器不支持文件夹写入，请使用 Chrome / Edge，或改用“浏览器下载”。'); return; }
    try {
      const handle = await window.showDirectoryPicker({ id: 'alac-output', mode: 'readwrite' });
      outputDirHandle = handle;
      updateSaveUI();
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      flashNote('选择输出文件夹失败：' + ((err && err.message) || err));
    }
  }
  dirButton.addEventListener('click', chooseOutputDirectory);

  async function walkDirectoryHandle(dir, prefix, out) {
    const entries = [];
    try { for await (const pair of dir.entries()) entries.push(pair); } catch { return; }
    entries.sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'zh-Hans-CN'));
    for (const [name, handle] of entries) {
      if (name.startsWith('.') || name === '__MACOSX' || name === 'System Volume Information') continue;
      if (handle.kind === 'file') {
        if (!isAudioName(name)) continue;
        try {
          const file = await handle.getFile();
          out.push({ file, relPath: prefix + name, parentDir: dir });
        } catch { /* 无权限或文件消失，跳过 */ }
      } else if (handle.kind === 'directory') {
        await walkDirectoryHandle(handle, prefix + name + '/', out);
      }
    }
  }

  async function pickFolderByHandle() {
    if (!canUseDirPicker()) { folderInput.click(); return; }
    try {
      flashNote('正在扫描文件夹…', false);
      const root = await window.showDirectoryPicker({ id: 'alac-source-folder', mode: 'readwrite' });
      const items = [];
      await walkDirectoryHandle(root, '', items);
      flashMessage = '';
      updateSaveUI();
      enqueueItems(items, `文件夹「${root.name}」`);
    } catch (err) {
      flashMessage = '';
      updateSaveUI();
      if (err && err.name === 'AbortError') return;
      flashNote('读取文件夹失败：' + ((err && err.message) || err));
    }
  }

  async function ensureWritePermission(dir) {
    if (!dir) throw new Error('没有可写入的文件夹');
    if (typeof dir.queryPermission === 'function') {
      let state = await dir.queryPermission({ mode: 'readwrite' });
      if (state !== 'granted' && typeof dir.requestPermission === 'function') state = await dir.requestPermission({ mode: 'readwrite' });
      if (state !== 'granted') throw new Error('未获得该文件夹的写入授权');
    }
  }

  function reservedSet(dir) {
    let set = reservedByDir.get(dir);
    if (!set) { set = new Set(); reservedByDir.set(dir, set); }
    return set;
  }

  async function dirHasFile(dir, name) {
    try { await dir.getFileHandle(name); return true; } catch (err) { if (err && err.name === 'NotFoundError') return false; return false; }
  }

  async function uniqueOutputName(dir, suggested) {
    const set = reservedSet(dir);
    const m = /\.([^.]+)$/.exec(suggested || '');
    const ext = m ? m[0] : '.m4a';
    const base = m ? suggested.slice(0, -ext.length) : (suggested || 'output');
    let n = 0;
    for (;;) {
      const name = n === 0 ? `${base}${ext}` : `${base} (${n})${ext}`;
      const key = name.toLowerCase();
      if (!set.has(key) && !(await dirHasFile(dir, name))) { set.add(key); return name; }
      n += 1;
    }
  }

  function optimizedCoverName(suggestedName) {
    const ext = /\.([^.]+)$/.exec(suggestedName || '');
    if (!ext) return `${suggestedName} (封面优化)`;
    return `${suggestedName.slice(0, -ext[0].length)} (封面优化)${ext[0]}`;
  }

  function markUnchangedInSource(job, reason) {
    job.savedTo = 'unchanged';
    job.savedName = job.name;
    job.savedDirName = '';
    job.msg = reason || '原文件已在源文件夹中，保持不变，无需重复写入';
    updateJob(job);
  }

  async function saveToDirectory(job, dir, options = {}) {
    await ensureWritePermission(dir);
    const suggested = options.suggestedName || (job.meta && job.meta.suggestedName) || computeOutputName(job.name);
    const name = await uniqueOutputName(dir, suggested);
    const set = reservedSet(dir);
    try {
      const fileHandle = await dir.getFileHandle(name, { create: true });
      const writable = await fileHandle.createWritable();
      try { await writable.write(job.blob); await writable.close(); }
      catch (err) { try { await writable.abort(); } catch { /* ignore */ } throw err; }
      job.savedName = name;
      job.savedTo = 'folder';
      job.savedDirName = dir.name || '';
      job.msg = `已保存到${job.savedDirName ? '「' + job.savedDirName + '」' : '文件夹'}：${name} · ${fmtBytes(job.meta.output.size)}`;
      updateJob(job);
    } catch (err) {
      set.delete(name.toLowerCase());
      throw err;
    }
  }

  /**
   * 把任务输出到目录。有损直通且原文件无需改动时，如果目标就是源目录则不再复制副本；
   * 需要改封面的有损源写回源目录时使用“名称 (封面优化).mp3”避免覆盖原文件。
   */
  async function persistToDirectory(job, dir, mode) {
    const meta = job.meta || {};
    const isPass = meta.kind === 'passthrough';
    const exactCopy = isPass && meta.verification && meta.verification.exactCopy;
    let sameAsSource = mode === 'source';
    if (mode === 'folder' && isPass && job.parentDir && typeof dir.isSameEntry === 'function') {
      try { sameAsSource = await dir.isSameEntry(job.parentDir); } catch { sameAsSource = false; }
    }
    if (exactCopy && sameAsSource) {
      markUnchangedInSource(job, mode === 'source'
        ? '原文件已在源文件夹中，保持不变，无需重复写入'
        : '所选文件夹就是源文件夹，原文件已存在，无需重复复制');
      return;
    }
    const options = isPass && sameAsSource ? { suggestedName: optimizedCoverName(meta.suggestedName) } : {};
    await saveToDirectory(job, dir, options);
  }

  /* ———————————————————————— 任务卡片 ———————————————————————— */
  function computeOutputName(inputName) {
    const ext = /\.([^.]+)$/.exec(inputName || '');
    const base = ext ? inputName.slice(0, -ext[0].length) : inputName;
    return ext && ext[1].toLowerCase() === 'm4a' ? `${base} (ALAC).m4a` : `${base}.m4a`;
  }

  function makeJob(item) {
    const file = item.file;
    const job = {
      id: ++seq,
      file,
      name: file.name || 'audio',
      relPath: item.relPath || file.name || 'audio',
      parentDir: item.parentDir || null,
      size: file.size || 0,
      status: 'queued',
      progress: 0,
      msg: '排队等待转换…',
      meta: null,
      blob: null,
      xhr: null,
      el: null,
      ui: null,
      savedName: '',
      savedTo: '',
      cancelled: false,
    };
    const card = document.createElement('article');
    card.className = 'alac-job queued';
    card.dataset.id = String(job.id);
    card.innerHTML =
      `<div class="alac-job-art">${NOTE_SVG}</div>` +
      `<div class="alac-job-main">` +
        `<div class="alac-job-name"></div>` +
        `<div class="alac-job-sub"></div>` +
        `<div class="alac-job-track"><div class="alac-job-bar"></div></div>` +
        `<div class="alac-job-msg"></div>` +
        `<div class="alac-job-detail"></div>` +
      `</div>` +
      `<div class="alac-job-actions">` +
        `<button class="alac-save" type="button" hidden></button>` +
        `<button class="alac-remove" type="button" aria-label="移除这个任务" title="移除">${X_SVG}</button>` +
      `</div>`;
    job.el = card;
    job.ui = {
      name: $('.alac-job-name', card),
      sub: $('.alac-job-sub', card),
      bar: $('.alac-job-bar', card),
      msg: $('.alac-job-msg', card),
      detail: $('.alac-job-detail', card),
      save: $('.alac-save', card),
      remove: $('.alac-remove', card),
    };
    job.ui.name.textContent = job.name;
    job.ui.name.title = job.relPath;
    setSub(job, [codecLabel(extOf(job.name)), fmtBytes(job.size)]);
    job.ui.save.addEventListener('click', () => onSaveClick(job));
    job.ui.remove.addEventListener('click', () => removeJob(job));
    updateJob(job);
    return job;
  }

  function saveButtonNoun(job) {
    const ext = extOf((job.meta && job.meta.suggestedName) || job.name) || 'm4a';
    return ext === 'm4a' ? 'M4A' : ext.toUpperCase();
  }

  function updateJob(job) {
    if (!job.el) return;
    const el = job.el;
    el.classList.remove('queued', 'uploading', 'processing', 'done', 'error');
    el.classList.add(job.status);
    job.ui.bar.style.width = `${Math.max(0, Math.min(100, job.progress || 0))}%`;
    job.ui.msg.textContent = job.msg || '';
    const save = job.ui.save;
    if (job.status === 'done') {
      save.hidden = false;
      if (job.savedTo === 'folder') {
        save.disabled = true;
        save.innerHTML = `${CHECK_SVG}<span>已保存</span>`;
      } else if (job.savedTo === 'unchanged') {
        save.disabled = true;
        save.innerHTML = `${CHECK_SVG}<span>无需保存</span>`;
      } else {
        save.disabled = false;
        save.innerHTML = `<span>${job.downloaded ? '再次保存' : `保存 ${saveButtonNoun(job)}`}</span>`;
      }
    } else if (job.status === 'error') {
      save.hidden = false;
      save.disabled = false;
      save.innerHTML = '<span>重试</span>';
    } else {
      save.hidden = true;
      save.disabled = false;
    }
  }

  function addTag(job, text, cls = '') {
    const span = document.createElement('span');
    span.className = `alac-tag ${cls}`.trim();
    span.textContent = text;
    job.ui.detail.appendChild(span);
  }

  function updateBatch() {
    const total = jobs.length;
    const done = jobs.filter((j) => j.status === 'done').length;
    const failed = jobs.filter((j) => j.status === 'error').length;
    const active = jobs.some((j) => j.status === 'uploading' || j.status === 'processing');
    countEl.textContent = `${total} 个文件`;
    resultsEl.classList.toggle('on', total > 0);
    if (!total) { batchEl.classList.remove('on'); batchEl.textContent = ''; return; }
    if (done + failed === 0 && !active) { batchEl.classList.remove('on'); return; }
    batchEl.classList.add('on');
    let text = `已完成 ${done}/${total}`;
    if (failed) text += ` · 失败 ${failed}`;
    if (active) text += ` · 正在处理第 ${Math.min(total, done + failed + 1)} 个`;
    batchEl.textContent = text;
  }

  function enqueueItems(items, sourceLabel = '') {
    const accepted = [];
    let skipped = 0;
    for (const item of items || []) {
      const file = item && item.file;
      if (!file) continue;
      if (!isAudioName(file.name) && !(file.type && file.type.startsWith('audio/'))) { skipped += 1; continue; }
      accepted.push(item);
    }
    if (!accepted.length) {
      flashNote(items && items.length ? '没有找到支持的音频文件（可转换 FLAC / WAV / MP3 / M4A / AAC 等）。' : '没有选择文件。');
      return;
    }
    const frag = document.createDocumentFragment();
    for (const item of accepted) {
      const job = makeJob(item);
      jobs.push(job);
      frag.appendChild(job.el);
    }
    queueEl.appendChild(frag);
    if (sourceLabel) flashNote(`${sourceLabel}：已加入 ${accepted.length} 首${skipped ? `，忽略 ${skipped} 个非音频文件` : ''}`, false, 4200);
    updateBatch();
    if (mode === 'alac') ensureEngine();
    pump();
    if (jobs.length === accepted.length) {
      setTimeout(() => { try { resultsEl.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'nearest' }); } catch { /* ignore */ } }, 160);
    }
  }

  /* ———————————————————————— 输入：文件 / 文件夹 / 拖放 ———————————————————————— */
  pickFilesBtn.addEventListener('click', (e) => { e.stopPropagation(); fileInput.click(); });
  pickFolderBtn.addEventListener('click', (e) => { e.stopPropagation(); pickFolderByHandle(); });
  dropEl.addEventListener('click', (e) => {
    if (e.target === fileInput || e.target === folderInput) return;
    if (e.target.closest && e.target.closest('button')) return;
    fileInput.click();
  });
  dropEl.addEventListener('keydown', (e) => {
    if (e.target !== dropEl) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
  });
  fileInput.addEventListener('change', () => {
    const files = Array.from(fileInput.files || []);
    fileInput.value = '';
    if (!files.length) return;
    enqueueItems(files.map((file) => ({ file, relPath: file.name, parentDir: null })), '已选择文件');
  });
  folderInput.addEventListener('change', () => {
    const files = Array.from(folderInput.files || []);
    folderInput.value = '';
    if (!files.length) return;
    const items = files.map((file) => ({ file, relPath: file.webkitRelativePath || file.name, parentDir: null }));
    enqueueItems(items, '已选择文件夹');
  });

  function snapshotDrop(dt) {
    const entries = [];
    const files = [];
    if (dt.items && dt.items.length) {
      for (const item of Array.from(dt.items)) {
        if (item.kind !== 'file') continue;
        let entry = null;
        try { entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null; } catch { entry = null; }
        if (entry) entries.push(entry);
        else { const f = item.getAsFile(); if (f) files.push(f); }
      }
    }
    if (!entries.length && !files.length && dt.files) files.push(...Array.from(dt.files));
    return { entries, files };
  }

  async function collectEntry(entry, prefix, out) {
    if (!entry) return;
    if (entry.isFile) {
      if (!isAudioName(entry.name)) return;
      try {
        const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
        out.push({ file, relPath: prefix + entry.name, parentDir: null });
      } catch { /* ignore unreadable */ }
      return;
    }
    if (entry.isDirectory) {
      const reader = entry.createReader();
      const dirPrefix = prefix + entry.name + '/';
      for (;;) {
        let batch;
        try { batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject)); }
        catch { break; }
        if (!batch || !batch.length) break;
        for (const child of batch) {
          if (String(child.name || '').startsWith('.') || child.name === '__MACOSX') continue;
          await collectEntry(child, dirPrefix, out);
        }
      }
    }
  }

  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  const clearAlacDrag = () => { dragDepth = 0; dropEl.classList.remove('dragging'); };
  window.addEventListener('dragenter', (e) => {
    if (mode !== 'alac' || !hasFiles(e)) return;
    e.preventDefault();
    dragDepth += 1;
    dropEl.classList.add('dragging');
  });
  window.addEventListener('dragover', (e) => {
    if (mode !== 'alac' || !hasFiles(e)) return;
    e.preventDefault();
    try { e.dataTransfer.dropEffect = 'copy'; } catch { /* ignore */ }
  });
  window.addEventListener('dragleave', (e) => {
    if (mode !== 'alac' || !hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) clearAlacDrag();
  });
  window.addEventListener('drop', (e) => {
    if (mode !== 'alac' || !e.dataTransfer) return;
    e.preventDefault();
    clearAlacDrag();
    const snap = snapshotDrop(e.dataTransfer);
    if (!snap.entries.length && !snap.files.length) return;
    if (mode === 'alac') ensureEngine();
    (async () => {
      const items = [];
      if (snap.entries.length) {
        flashNote('正在扫描拖入的文件与文件夹…', false);
        for (const entry of snap.entries) await collectEntry(entry, '', items);
        flashMessage = '';
        updateSaveUI();
        enqueueItems(items, '拖入的内容');
      } else {
        enqueueItems(snap.files.map((file) => ({ file, relPath: file.name, parentDir: null })), '拖入的文件');
      }
    })().catch((err) => flashNote('读取拖入内容失败：' + ((err && err.message) || err)));
  });

  /* ———————————————————————— 与本地服务通信 ———————————————————————— */
  function decodeMetaHeader(header) {
    if (!header) return null;
    try {
      let b = String(header).replace(/-/g, '+').replace(/_/g, '/');
      while (b.length % 4) b += '=';
      const bin = atob(b);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      return JSON.parse(new TextDecoder('utf-8').decode(bytes));
    } catch { return null; }
  }

  const PROCESS_STAGES = [
    '正在处理音频 · 分析音轨与标签…',
    '正在处理内嵌封面…',
    '正在整理音频与元数据…',
    '正在校验输出与标签…',
    '正在封装输出文件 · 马上就好…',
  ];

  function uploadAndConvert(job) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      job.xhr = xhr;
      const allowLossy = !!(allowLossyToggle && allowLossyToggle.checked);
      xhr.open('POST', `${API_BASE}/api/convert?name=${encodeURIComponent(job.name)}&allowLossy=${allowLossy ? '1' : '0'}`, true);
      xhr.responseType = 'blob';
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      let stageTimer = null;
      const stopStage = () => { if (stageTimer) { clearInterval(stageTimer); stageTimer = null; } };
      xhr.upload.onprogress = (ev) => {
        if (!ev.lengthComputable || job.status !== 'uploading') return;
        const ratio = ev.total ? ev.loaded / ev.total : 0;
        job.progress = Math.max(2, Math.min(32, Math.round(ratio * 32)));
        job.msg = ratio >= 1 ? '文件已送入本机引擎，等待开始转换…' : `正在送入本机引擎… ${Math.round(ratio * 100)}%`;
        updateJob(job);
      };
      xhr.upload.onload = () => {
        if (job.status !== 'uploading') return;
        job.status = 'processing';
        job.progress = 58;
        let idx = 0;
        job.msg = PROCESS_STAGES[idx];
        updateJob(job);
        stageTimer = setInterval(() => {
          idx = (idx + 1) % PROCESS_STAGES.length;
          job.msg = PROCESS_STAGES[idx];
          job.progress = Math.min(92, job.progress + 6);
          updateJob(job);
        }, 850);
      };
      xhr.onload = async () => {
        stopStage();
        job.xhr = null;
        if (xhr.status === 200 && xhr.response) {
          const meta = decodeMetaHeader(xhr.getResponseHeader('X-Workbench-Meta'));
          if (!meta || !meta.ok) { reject(new Error('引擎返回了无法识别的结果')); return; }
          resolve({ blob: xhr.response, meta });
          return;
        }
        let message = `本地引擎返回错误（HTTP ${xhr.status}）`;
        try {
          const text = await xhr.response.text();
          const parsed = JSON.parse(text);
          if (parsed && parsed.error) message = parsed.error;
        } catch { /* keep default */ }
        reject(new Error(message));
      };
      xhr.onerror = () => { stopStage(); job.xhr = null; reject(new Error('无法连接本地转换服务，请确认已双击「启动音乐工作台.cmd」。')); };
      xhr.onabort = () => { stopStage(); job.xhr = null; const err = new Error('已取消'); err.name = 'AbortError'; reject(err); };
      xhr.ontimeout = () => { stopStage(); job.xhr = null; reject(new Error('本地转换服务响应超时')); };
      job.status = 'uploading';
      job.progress = 1;
      job.msg = '正在送入本机引擎…';
      updateJob(job);
      updateBatch();
      xhr.send(job.file);
    });
  }

  function renderDone(job) {
    const m = job.meta;
    const a = m.input.audio || {};
    const v = m.verification || {};
    const isPass = m.kind === 'passthrough';
    const sourceLossy = !!(m.source && m.source.lossless === false);
    const srcLabel = (m.source && m.source.label) || codecLabel(a.codec);
    job.status = 'done';
    job.progress = 100;
    const secs = m.timings && m.timings.totalMs ? m.timings.totalMs / 1000 : 0;
    if (isPass) {
      job.msg = `处理完成 · 输出 ${fmtBytes(m.output.size)} · ${srcLabel} 原音轨直通（不转 ALAC）${v.exactCopy ? ' · 原文件逐字节保留' : ''}${secs ? ` · 用时 ${secs.toFixed(1)} 秒` : ''}`;
    } else if (sourceLossy) {
      job.msg = `转换完成 · 输出 ${fmtBytes(m.output.size)} · ALAC（有损源仅统一格式，不提升音质）${secs ? ` · 用时 ${secs.toFixed(1)} 秒` : ''}`;
    } else {
      job.msg = `转换完成 · 输出 ${fmtBytes(m.output.size)} · ALAC ${fmtRate((m.output.audio || {}).sampleRate)} / ${(m.output.audio || {}).bitDepth || '?'} bit${secs ? ` · 用时 ${secs.toFixed(1)} 秒` : ''}`;
    }
    setSub(job, [
      codecLabel(a.codec), fmtRate(a.sampleRate), a.bitDepth ? `${a.bitDepth} bit` : '', fmtChannels(a.channels, a.channelLayout), fmtDuration(m.input.duration),
    ]);
    job.ui.detail.textContent = '';
    if (isPass) {
      addTag(job, `${srcLabel} 原音轨直通 · 不转 ALAC`, '');
      if (v.exactCopy) {
        addTag(job, '原文件逐字节一致 · 未改动', 'green');
      } else if (v.method === 'id3v2-apic') {
        addTag(job, '音频码流未重新编码', 'green');
        const rw = v.rewrite || {};
        addTag(job, rw.replaced ? 'ID3v2 APIC 帧级替换封面' : 'ID3v2 APIC 头部规范为 Front Cover(3)', '');
      } else if (v.method === 'remux-copy') {
        addTag(job, '流复制重封装 · 音频未重编码', 'green');
      } else if (v.method === 'copy-fallback') {
        addTag(job, '容器不支持安全改写 · 已原样输出', 'red');
      }
      if (!v.exactCopy && v.pcmMatch === true) addTag(job, '解码 PCM 与源一致', 'green');
      if (v.audioUnchanged === false) addTag(job, '音频校验异常', 'red');
      if (v.frontCoverOk === true) {
        const rw = v.rewrite || {};
        if (rw.frontPromoted) addTag(job, '主封面已规范为 Front Cover(3)', 'green');
        else if (rw.headerNormalized) addTag(job, '主封面 APIC 头已规范 · Front Cover(3)', 'green');
        else addTag(job, '主封面 Front Cover(3)', '');
      } else if (v.frontCoverOk === false) {
        addTag(job, '主封面不是 Front Cover · Apple Music 可能不显示', 'red');
      }
    } else if (sourceLossy) {
      addTag(job, '有损源转 ALAC · 仅统一格式，不提升音质', 'red');
      addTag(job, v.decodedOk !== false ? 'ALAC 输出解码正常' : 'ALAC 输出解码异常', v.decodedOk !== false ? 'green' : 'red');
    } else {
      if (v.pcmMatch === true) addTag(job, 'PCM 无损校验通过', 'green');
      else if (v.pcmMatch === false) addTag(job, 'PCM 校验不一致', 'red');
      else addTag(job, '输出解码校验完成', 'green');
    }
    if (v.tagsOk !== false) addTag(job, `标签 ${m.input.tagCount || 0} 项完整保留`, '');
    else addTag(job, `标签有差异：${[...(v.tagMissing || []), ...(v.tagChanged || [])].join(', ')}`, 'red');
    const c = m.cover;
    if (c) {
      if (c.action === 'compressed') {
        addTag(job, `封面 ${fmtKB(c.originalBytes)} → ${fmtKB(c.finalBytes)}`, 'red');
        addTag(job, `JPEG ${c.width}×${c.height} · q:v ${c.quality}`, '');
      } else {
        addTag(job, `封面 ${fmtKB(c.finalBytes)} · ${String(c.format || '').toUpperCase()} ${c.width}×${c.height} · 原样保留`, 'green');
      }
    } else {
      addTag(job, '无内嵌封面', '');
    }
    if ((m.covers || []).length > 1) addTag(job, `共 ${m.covers.length} 张内嵌图片均已处理`, '');
    for (const w of m.warnings || []) addTag(job, `⚠ ${w}`, 'red');
    updateJob(job);
  }

  async function processJob(job) {
    if (job.cancelled) return;
    if (!engine.ready) {
      engineChecked = true;
      await checkEngine();
      if (!engine.ready) {
        job.status = 'error';
        job.progress = 100;
        job.msg = location.protocol === 'file:'
          ? '本地引擎未启动：请先双击工作区根目录的「启动音乐工作台.cmd」，页面会自动打开；然后点“重试”。'
          : '本地引擎未就绪：请确认启动脚本的窗口仍在运行，然后点“重试”。';
        updateJob(job);
        updateBatch();
        return;
      }
    }
    try {
      const { blob, meta } = await uploadAndConvert(job);
      if (job.cancelled) return;
      job.blob = blob;
      job.meta = meta;
      renderDone(job);
      updateBatch();
      await autoSaveIfNeeded(job);
    } catch (err) {
      if (job.cancelled || (err && err.name === 'AbortError')) return;
      job.status = 'error';
      job.progress = 100;
      job.msg = `转换失败：${(err && err.message) || err}`;
      updateJob(job);
      updateBatch();
    }
  }

  async function autoSaveIfNeeded(job) {
    if (job.cancelled || job.status !== 'done') return;
    if (!autoSaveToggle || !autoSaveToggle.checked) return;
    const m = currentSaveMode();
    let dir = null;
    if (m === 'folder') dir = outputDirHandle;
    else if (m === 'source') dir = job.parentDir;
    if (!dir) {
      // 下载模式直接自动保存；文件夹模式尚未授权时也自动回退到浏览器保存，不让成品悬空。
      triggerDownload(job, { auto: true, fallbackFrom: m });
      return;
    }
    try {
      await persistToDirectory(job, dir, m);
    } catch (err) {
      job.msg = `已完成，但写入文件夹失败：${(err && err.message) || err}。可点击“保存 ${saveButtonNoun(job)}”改为浏览器下载。`;
      updateJob(job);
    }
  }

  async function pump() {
    if (processing) return;
    processing = true;
    try {
      for (;;) {
        const next = jobs.find((j) => j.status === 'queued' && !j.cancelled);
        if (!next) break;
        await processJob(next);
      }
    } finally {
      processing = false;
      updateBatch();
      if (jobs.some((j) => j.status === 'queued' && !j.cancelled)) pump();
    }
  }

  /* ———————————————————————— 保存 / 重试 / 移除 ———————————————————————— */
  function triggerDownload(job, options = {}) {
    const { auto = false, fallbackFrom = '' } = options;
    const url = URL.createObjectURL(job.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = (job.meta && job.meta.suggestedName) || computeOutputName(job.name);
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { try { a.remove(); } catch { /* ignore */ } URL.revokeObjectURL(url); }, 2500);
    job.downloaded = true;
    const doneWord = job.meta && job.meta.kind === 'passthrough' ? '处理完成' : '转换完成';
    if (auto) {
      job.msg = fallbackFrom && fallbackFrom !== 'download'
        ? `${doneWord}并自动保存（未获得文件夹写入授权，已改为浏览器保存）：${a.download} · ${fmtBytes(job.meta.output.size)}`
        : `${doneWord}并已自动保存：${a.download} · ${fmtBytes(job.meta.output.size)}`;
    } else {
      job.msg = `已交给浏览器保存：${a.download} · ${fmtBytes(job.meta.output.size)}`;
    }
    updateJob(job);
  }

  async function onSaveClick(job) {
    if (job.status === 'error') { retryJob(job); return; }
    if (job.status !== 'done' || !job.blob) return;
    const m = currentSaveMode();
    if (m === 'folder' && outputDirHandle) {
      try { await persistToDirectory(job, outputDirHandle, 'folder'); }
      catch (err) { job.msg = `写入文件夹失败：${(err && err.message) || err}`; updateJob(job); }
      return;
    }
    if (m === 'source' && job.parentDir) {
      try { await persistToDirectory(job, job.parentDir, 'source'); }
      catch (err) { job.msg = `写回原文件夹失败：${(err && err.message) || err}`; updateJob(job); }
      return;
    }
    triggerDownload(job);
  }

  function retryJob(job) {
    if (job.status !== 'error' || job.cancelled) return;
    job.status = 'queued';
    job.progress = 0;
    job.msg = '等待重新转换…';
    job.error = null;
    job.ui.detail.textContent = '';
    updateJob(job);
    updateBatch();
    pump();
  }

  function removeJob(job) {
    job.cancelled = true;
    if (job.xhr) { try { job.xhr.abort(); } catch { /* ignore */ } }
    const idx = jobs.indexOf(job);
    if (idx >= 0) jobs.splice(idx, 1);
    if (job.el && job.el.parentNode) job.el.parentNode.removeChild(job.el);
    updateBatch();
  }

  clearBtn.addEventListener('click', () => {
    for (const job of [...jobs]) {
      if (job.status === 'done' || job.status === 'error') removeJob(job);
    }
  });

  /* ———————————————————————— 启动 ———————————————————————— */
  try {
    const savedAuto = localStorage.getItem('music-workbench-auto-save');
    if (savedAuto === '0' && autoSaveToggle) autoSaveToggle.checked = false;
    else if (savedAuto === '1' && autoSaveToggle) autoSaveToggle.checked = true;
    const savedAllowLossy = localStorage.getItem('music-workbench-allow-lossy');
    if (savedAllowLossy === '1' && allowLossyToggle) allowLossyToggle.checked = true;
    else if (savedAllowLossy === '0' && allowLossyToggle) allowLossyToggle.checked = false;
  } catch { /* localStorage 不可用时保持默认开启 */ }
  updateSaveUI();
  const initialHash = location.hash.replace(/^#/, '').toLowerCase();
  const initialMode = (initialHash === 'alac' || initialHash === 'decrypt') ? initialHash : defaultMode;
  applyMode(initialMode, { updateHash: false, scroll: false });
})();
