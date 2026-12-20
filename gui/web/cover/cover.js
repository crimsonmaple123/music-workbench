(function () {
  "use strict";
  const $ = function (id) { return document.getElementById(id); };
  const PROVIDERS = { qq: "QQ音乐", netease: "网易云", kugou: "酷狗" };
  const SOURCE_LABELS = {
    network: "在线原始最高清", cache: "命中本地原图缓存", derived: "由原图在本地缩小",
    embedded: "音频内嵌封面", "": ""
  };
  const STATUS = {
    pending: ["等待", "st-pending"], running: ["获取中…", "st-running"],
    online: ["完成", "st-online"], upgraded: ["已升级", "st-upgraded"],
    embedded: ["内嵌导出", "st-embedded"], existing: ["已存在", "st-existing"],
    review: ["待确认", "st-review"], error: ["失败", "st-error"]
  };
  const state = {
    tasks: [], taskSeq: 0, running: false, selectedTaskId: null, config: null,
    outputDir: "", seenPaths: new Set(), batch: { total: 0, done: 0 },
    dialog: { open: false, candidates: [], selected: -1, seq: 0, searchToken: 0, previewOk: false, previewData: null }
  };
  let toastTimer = null;

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }
  function basename(path) { return String(path || "").split(/[\\/]/).pop() || ""; }
  function formatBytes(n) {
    n = Number(n) || 0;
    if (n >= 1048576) return (n / 1048576).toFixed(2) + " MB";
    return Math.max(1, Math.round(n / 1024)) + " KB";
  }
  function formatDuration(ms) {
    ms = Number(ms) || 0;
    if (ms <= 0) return "—";
    const sec = Math.round(ms / 1000);
    return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
  }
  function providerName(p) { return PROVIDERS[p] || p || "曲库"; }
  function qualityLabel(value) {
    const map = state.config && state.config.quality_labels || {};
    return map[String(value)] || (String(value) === "original" ? "原始最高清" : "限制最大边 " + value);
  }
  async function api(path, body) {
    const response = await fetch(path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {})
    });
    if (!response.ok) throw new Error("本地服务 HTTP " + response.status);
    const data = await response.json();
    if (!data.ok) throw new Error(data.error || "请求失败");
    return data;
  }
  function setStatus(message, tone) {
    $("statusText").innerHTML = '<span class="status-dot' + (tone === "warn" ? " warn" : tone === "blue" ? " blue" : "") + '"></span>' + esc(message);
  }
  function toast(message) {
    const el = $("toast");
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, 2600);
  }
  function hasNativeApi(name) {
    return !!(window.pywebview && window.pywebview.api && typeof window.pywebview.api[name] === "function");
  }
  function setNativeMode() {
    // pywebview 注入完成后原生按钮才真正可用；普通浏览器预览仅用于开发与视觉检查。
    document.documentElement.dataset.native = window.pywebview && window.pywebview.api ? "ready" : "browser";
  }

  // ------------------------------------------------------------ 主界面预览
  function clearMainPreview() {
    state.selectedTaskId = null;
    $("previewArt").className = "preview-art empty";
    $("previewArt").innerHTML = '<svg viewBox="0 0 96 96" width="58" height="58" fill="none" opacity=".55"><rect x="15" y="15" width="58" height="58" rx="14" stroke="currentColor" stroke-width="2"/><circle cx="35" cy="36" r="6" stroke="currentColor" stroke-width="2"/><path d="m18 63 17-17 12 12 10-9 25 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg><span>成功获取后在这里预览</span>';
    $("previewBadge").textContent = "等待获取";
    $("previewBadge").className = "preview-badge";
    $("previewTitle").textContent = "等待第一张封面";
    $("previewArtist").textContent = "拖入文件或搜索后选择候选";
    $("previewSpecs").innerHTML = "";
    $("previewSource").textContent = "";
  }
  function showMainPreview(task) {
    const r = task.result;
    if (!r) { clearMainPreview(); return; }
    $("previewArt").className = "preview-art" + (r.preview_data_url ? "" : " empty");
    if (r.preview_data_url) {
      $("previewArt").innerHTML = '<img alt="封面预览" src="' + r.preview_data_url + '">';
    } else {
      $("previewArt").innerHTML = '<svg viewBox="0 0 96 96" width="54" height="54" fill="none" opacity=".55"><rect x="15" y="15" width="58" height="58" rx="14" stroke="currentColor" stroke-width="2"/><path d="M25 62 70 28M35 73l35-27" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><span>暂无可用预览</span>';
    }
    const badge = $("previewBadge");
    if (r.ok) {
      badge.textContent = r.outcome === "upgraded" ? "已升级" : r.outcome === "existing" ? "已存在" : "已取得";
      badge.className = "preview-badge success";
      $("previewTitle").textContent = r.title || task.display;
      $("previewArtist").textContent = r.artists || "未知歌手";
      const label = r.provider === "local" ? "内嵌封面" : providerName(r.provider);
      let specs = '<span class="dim">' + r.width + "×" + r.height + "</span><span>" + label + "</span>";
      const fmt = basename(r.output_path).split(".").pop();
      if (fmt) specs += '<span>' + esc(fmt.toUpperCase()) + "</span>";
      $("previewSpecs").innerHTML = specs;
      $("previewSource").textContent = (r.source || "") + (r.output_path ? " · " + basename(r.output_path) : "");
    } else {
      badge.textContent = r.outcome === "review" ? "待确认" : "失败";
      badge.className = "preview-badge " + (r.outcome === "review" ? "" : "fail");
      $("previewTitle").textContent = task.display;
      $("previewArtist").textContent = r.message || "未取得封面";
      $("previewSpecs").innerHTML = "";
      $("previewSource").textContent = r.outcome === "review" && r.candidates ? r.candidates.slice(0, 4).join("　|　") : "";
    }
  }

  // ------------------------------------------------------------ 队列渲染
  function progress(done, total, running) {
    const percent = total > 0 ? Math.min(100, Math.round(done / total * 100)) : 0;
    $("progressBar").style.width = percent + "%";
    $("progressText").textContent = running ? "正在处理 " + Math.min(done + 1, total) + " / " + total : total > 0 ? "已处理 " + total + " 项" : "等待任务";
  }
  function renderTasks() {
    $("taskCount").textContent = String(state.tasks.length);
    $("emptyState").hidden = state.tasks.length > 0;
    $("taskBody").innerHTML = state.tasks.map(function (task) {
      const st = STATUS[task.status] || ["等待", "st-pending"];
      const r = task.result;
      let match = "", spec = "", output = "";
      if (r) {
        if (r.ok) {
          match = r.artists ? r.title + " - " + r.artists : (r.title || "");
          const label = r.provider === "local" ? "内嵌封面" : providerName(r.provider);
          spec = r.width + "×" + r.height + " · " + label;
          output = basename(r.output_path);
        } else {
          match = r.message || "处理失败";
        }
      }
      return '<tr data-id="' + esc(task.id) + '" class="' + (task.id === state.selectedTaskId ? "selected" : "") + '">' +
        '<td><span class="status-pill ' + st[1] + '">' + st[0] + "</span></td>" +
        '<td title="' + esc(task.display) + '">' + esc(task.display) + "</td>" +
        '<td title="' + esc(match) + '">' + (r && !r.ok ? '<span style="color:#bd4246">' + esc(match) + "</span>" : esc(match)) + "</td>" +
        '<td title="' + esc(spec) + '">' + esc(spec) + "</td>" +
        '<td class="output-cell" title="' + esc(output) + '">' + esc(output) + "</td></tr>";
    }).join("");
  }
  function selectTask(task) {
    state.selectedTaskId = task.id;
    renderTasks();
    if (task.result) showMainPreview(task);
  }
  function clearTasks() {
    if (state.running) return;
    state.tasks = [];
    state.seenPaths.clear();
    state.batch = { total: 0, done: 0 };
    clearMainPreview();
    progress(0, 0, false);
    renderTasks();
    setStatus("列表已清空。");
  }
  function setBusy(busy) {
    state.running = busy;
    ["searchBtn", "startBtn", "clearBtn", "addFilesBtn", "addFolderBtn", "changeOutputBtn"].forEach(function (id) { $(id).disabled = busy; });
    $("keyword").disabled = busy;
    $("sourceSelect").disabled = busy;
    $("qualitySelect").disabled = busy;
    $("overwriteCheck").disabled = busy;
  }

  // ------------------------------------------------------------ 文件加入与批量处理
  function makeTask(kind, source, display, extra) {
    state.taskSeq += 1;
    return Object.assign({ id: "task_" + state.taskSeq, kind: kind, source: source, display: display, status: "pending", result: null }, extra || {});
  }
  async function addPaths(paths) {
    paths = (paths || []).filter(Boolean);
    if (!paths.length) return;
    setStatus("正在扫描拖入的文件与文件夹…", "blue");
    try {
      const data = await api("/api/cover/scan", { paths: paths });
      let added = 0, duplicates = 0;
      data.files.forEach(function (file) {
        const key = file.path.toLowerCase();
        if (state.seenPaths.has(key)) { duplicates += 1; return; }
        state.seenPaths.add(key);
        state.tasks.push(makeTask("file", file.path, file.name));
        added += 1;
      });
      renderTasks();
      const stats = data.stats || {};
      let message = "拖入/添加：新增 " + added + " 个";
      if (duplicates) message += "，重复 " + duplicates + " 个已跳过";
      if (stats.unsupported) message += "，不支持/无支持音频 " + stats.unsupported + " 项";
      if (stats.missing) message += "，路径不存在 " + stats.missing + " 项";
      message += state.running ? "；已加入待处理队列，本批结束后点击“开始获取封面”。" : "；点击“开始获取封面”批量处理。";
      setStatus(message);
      if (added) toast("已加入 " + added + " 个任务");
    } catch (error) {
      setStatus("扫描失败：" + error.message, "warn");
      toast("扫描失败：" + error.message);
    }
  }
  async function executeTask(task) {
    task.status = "running";
    task.result = null;
    renderTasks();
    setStatus("正在处理：" + task.display, "blue");
    try {
      const quality = $("qualitySelect").value;
      const overwrite = $("overwriteCheck").checked;
      let data;
      if (task.kind === "candidate") {
        data = await api("/api/cover/download", { candidate: task.candidate, quality: quality, overwrite: overwrite, output_dir: state.outputDir });
      } else {
        const sourceValue = $("sourceSelect").value;
        const providers = sourceValue === "all" ? ["qq", "netease", "kugou"] : [sourceValue];
        data = await api("/api/cover/process_file", { path: task.source, quality: quality, overwrite: overwrite, providers: providers, output_dir: state.outputDir });
      }
      task.result = data.result;
      task.status = task.result.outcome || (task.result.ok ? "online" : "error");
    } catch (error) {
      task.result = { ok: false, outcome: "error", message: error.message || String(error) };
      task.status = "error";
    }
    renderTasks();
    setStatus(task.display + "：" + (task.result.ok ? task.result.message : "失败 — " + task.result.message), task.result.ok ? "" : "warn");
    if (task.result.ok) {
      selectTask(task);
    }
  }
  async function runTasks(todo) {
    if (state.running || !todo.length) return;
    setBusy(true);
    state.batch = { total: todo.length, done: 0 };
    progress(0, todo.length, true);
    for (let i = 0; i < todo.length; i += 1) {
      await executeTask(todo[i]);
      state.batch.done = i + 1;
      progress(i + 1, todo.length, i + 1 < todo.length);
    }
    setBusy(false);
    const counts = { online: 0, upgraded: 0, embedded: 0, existing: 0, review: 0, error: 0 };
    todo.forEach(function (task) { if (task.result && counts[task.result.outcome] !== undefined) counts[task.result.outcome] += 1; });
    const okCount = counts.online + counts.upgraded + counts.embedded + counts.existing;
    setStatus("处理完成：在线获取 " + counts.online + "，升级旧封面 " + counts.upgraded + "，内嵌导出 " + counts.embedded + "，已存在 " + counts.existing + "，待确认 " + counts.review + "，失败 " + counts.error + "。", counts.error ? "warn" : "");
    if (okCount) toast("处理完成，已取得 " + okCount + " 项封面");
  }
  async function startPending() {
    if (state.running) return;
    let todo = state.tasks.filter(function (t) { return ["pending", "error", "review"].indexOf(t.status) >= 0; });
    if ($("overwriteCheck").checked && !todo.length) todo = state.tasks.slice();
    if (!todo.length) {
      const msg = state.tasks.length ? "没有待处理任务；如需重新下载，请勾选“覆盖已有封面”后再点“开始获取封面”。" : "列表为空：请搜索歌曲选择封面，或把音频文件拖进窗口。";
      setStatus(msg);
      toast(msg);
      return;
    }
    todo.forEach(function (task) { task.status = "pending"; task.result = null; });
    renderTasks();
    await runTasks(todo);
  }

  // ------------------------------------------------------------ 多来源候选窗
  function showModal() { state.dialog.open = true; $("candidateModal").hidden = false; document.body.classList.add("modal-open"); }
  function closeModal() {
    state.dialog.open = false;
    state.dialog.seq += 1;
    state.dialog.searchToken += 1;
    state.dialog.previewOk = false;
    $("candidateModal").hidden = true;
    document.body.classList.remove("modal-open");
  }
  function resetCandidatePreview(message) {
    $("candidateArt").className = "candidate-art loading";
    $("candidateArt").innerHTML = '<span class="spinner"></span>';
    $("candidateTitle").textContent = "正在读取候选…";
    $("candidateArtist").textContent = "";
    $("candidateMeta").innerHTML = '<span class="meta-placeholder">' + esc(message || "这里会显示真实宽高、格式、文件大小和来源。") + "</span>";
    $("downloadSelectedBtn").disabled = true;
  }
  function candidateFromIndex(index) { return state.dialog.candidates[index] || null; }
  function highlightCandidate(index) {
    Array.from($("candidateBody").rows).forEach(function (row) { row.classList.toggle("selected", Number(row.dataset.index) === index); });
  }
  async function selectCandidate(index) {
    const d = state.dialog;
    if (!d.open || index < 0 || index >= d.candidates.length) return;
    d.selected = index;
    d.previewOk = false;
    d.seq += 1;
    const seq = d.seq;
    const candidate = d.candidates[index];
    highlightCandidate(index);
    resetCandidatePreview("正在获取该候选的最高清封面…");
    $("modalStatus").innerHTML = '<span class="status-dot blue"></span>正在获取 [' + esc(providerName(candidate.provider)) + "] " + esc(candidate.name) + " 的原始封面…";
    try {
      const data = await api("/api/cover/preview", { candidate: candidate, quality: $("qualitySelect").value });
      if (!d.open || seq !== d.seq) return;
      const cover = data.cover;
      d.previewOk = true;
      d.previewData = cover;
      const art = $("candidateArt");
      art.className = "candidate-art";
      art.style.flexDirection = "";
      art.style.gap = "";
      art.innerHTML = cover.thumbnail ? '<img alt="候选封面" src="' + cover.thumbnail + '">' : '<span class="art-message">该候选没有可用预览图</span>';
      $("candidateTitle").textContent = "[" + providerName(candidate.provider) + "] " + candidate.name;
      $("candidateArtist").textContent = candidate.singer + (candidate.album ? " · 专辑：" + candidate.album : "");
      const q = $("qualitySelect").value;
      let lines = "";
      if (cover.source === "derived" && cover.native_width > cover.width) {
        lines += '<span class="meta-dim">' + cover.native_width + "×" + cover.native_height + " → " + cover.width + "×" + cover.height + "</span>";
        lines += "<span>原图本地缩小 · " + esc(cover.format) + " · " + formatBytes(cover.bytes) + "</span>";
      } else {
        lines += '<span class="meta-dim">' + cover.width + "×" + cover.height + " " + esc(cover.format) + "</span>";
        lines += "<span>" + formatBytes(cover.bytes) + " · " + esc(SOURCE_LABELS[cover.source] || cover.source) + "</span>";
      }
      lines += '<span class="meta-badge">' + (q === "original" ? "原始最高清" : esc(qualityLabel(q))) + " · " + esc(providerName(candidate.provider)) + "</span>";
      $("candidateMeta").innerHTML = lines;
      $("downloadSelectedBtn").disabled = false;
      $("modalStatus").innerHTML = '<span class="status-dot blue"></span>已加载真实预览，可继续单击其他候选比较；确认后点“下载所选封面”。';
    } catch (error) {
      if (!d.open || seq !== d.seq) return;
      d.previewOk = false;
      $("candidateArt").className = "candidate-art";
      $("candidateArt").innerHTML = '<span class="art-message">暂无可用封面<br>或网络加载失败<br><small>可尝试其他候选</small></span>';
      $("candidateMeta").innerHTML = '<span class="meta-error">' + esc(error.message || String(error)) + "</span>";
      $("modalStatus").innerHTML = '<span class="status-dot warn"></span>预览失败：' + esc(error.message || String(error));
      $("downloadSelectedBtn").disabled = true;
    }
  }
  function renderCandidateRows(data) {
    const errors = data.errors || {};
    const parts = (data.providers || []).map(function (p) { return providerName(p) + " " + (data.counts[p] || 0) + " 条"; });
    let summary = "找到：" + parts.join(" · ");
    if (Object.keys(errors).length) summary += ' <span class="err">｜' + Object.keys(errors).map(function (p) { return esc(providerName(p) + "失败：" + errors[p]); }).join("；") + "</span>";
    $("resultSummary").innerHTML = summary;
    $("candidateBody").innerHTML = data.results.map(function (c, index) {
      return '<tr data-index="' + index + '" data-provider="' + esc(c.provider) + '">' +
        '<td class="provider-cell">' + esc(providerName(c.provider)) + "</td>" +
        '<td class="name-cell" title="' + esc(c.name) + '">' + esc(c.name) + "</td>" +
        "<td>" + esc(c.singer) + "</td>" +
        '<td class="album-cell" title="' + esc(c.album) + '">' + esc(c.album || "—") + "</td>" +
        "<td>" + formatDuration(c.duration_ms) + "</td></tr>";
    }).join("");
    $("resultEmpty").hidden = data.results.length > 0;
  }
  async function openSearch() {
    if (state.running) { toast("正在处理上一批任务，请稍候再搜索"); return; }
    const keyword = $("keyword").value.trim();
    if (!keyword) { setStatus("请先输入歌名、歌手，或“歌手 歌名”。", "warn"); $("keyword").focus(); return; }
    const sourceValue = $("sourceSelect").value;
    const providers = sourceValue === "all" ? ["qq", "netease", "kugou"] : [sourceValue];
    const d = state.dialog;
    d.candidates = [];
    d.selected = -1;
    d.previewOk = false;
    d.previewData = null;
    d.searchToken += 1;
    d.seq += 1;
    const token = d.searchToken;
    $("modalSubtitle").textContent = "关键词：" + keyword + "　·　来源：" + providers.map(providerName).join(" / ") + "　·　默认展示真实可得的最高清原图";
    $("resultSummary").textContent = "正在并行查询 " + providers.map(providerName).join(" / ") + "…";
    $("candidateBody").innerHTML = "";
    $("resultEmpty").hidden = true;
    $("resultEmpty").innerHTML = "";
    $("previewQualityPill").textContent = $("qualitySelect").value === "original" ? "原始最高清" : qualityLabel($("qualitySelect").value);
    $("candidateTitle").textContent = "搜索后单击候选";
    $("candidateArtist").textContent = "";
    resetCandidatePreview("这里会显示真实宽高、格式、文件大小和来源。");
    $("candidateArt").className = "candidate-art loading";
    $("candidateArt").innerHTML = '<span class="spinner"></span><span class="art-message">正在并行搜索…</span>';
    $("candidateArt").style.flexDirection = "column";
    $("candidateArt").style.gap = "8px";
    $("candidateArt").querySelector(".art-message").style.padding = "0";
    $("modalStatus").innerHTML = '<span class="status-dot blue"></span>正在并行搜索 ' + esc(providers.map(providerName).join(" / ")) + "…";
    showModal();
    try {
      const data = await api("/api/cover/search", { keyword: keyword, providers: providers, limit: 10 });
      if (!d.open || token !== d.searchToken) return;
      d.candidates = data.results || [];
      renderCandidateRows(data);
      $("modalStatus").innerHTML = '<span class="status-dot blue"></span>' + esc($("resultSummary").textContent) + "；请选择一个版本查看真实封面。";
      if (d.candidates.length) {
        selectCandidate(0);
      } else {
        $("resultEmpty").innerHTML = "<strong>没有找到候选</strong><span>换一个关键词，或把来源切换为“全部来源”再试。</span>";
        $("resultEmpty").hidden = false;
        $("candidateArt").className = "candidate-art";
        $("candidateArt").innerHTML = '<span class="art-message">没有可预览的封面</span>';
        $("candidateArt").style.flexDirection = "";
        $("modalStatus").innerHTML = '<span class="status-dot warn"></span>曲库搜索没有返回候选。';
      }
    } catch (error) {
      if (!d.open || token !== d.searchToken) return;
      $("resultSummary").textContent = "搜索失败：" + error.message;
      $("resultEmpty").innerHTML = "<strong>搜索暂时失败</strong><span>" + esc(error.message || String(error)) + "</span>";
      $("resultEmpty").hidden = false;
      $("candidateArt").className = "candidate-art";
      $("candidateArt").innerHTML = '<span class="art-message">搜索失败<br>可关闭后重试</span>';
      $("candidateArt").style.flexDirection = "";
      $("modalStatus").innerHTML = '<span class="status-dot warn"></span>搜索失败：' + esc(error.message || String(error));
    }
  }
  const dialog = state.dialog;
  async function downloadSelected() {
    if (!dialog.open || dialog.selected < 0 || !dialog.previewOk) return;
    const candidate = dialog.candidates[dialog.selected];
    if (!candidate) return;
    closeModal();
    const task = makeTask("candidate", candidate.provider + ":" + candidate.track_id, "搜索：" + candidate.name + " [" + providerName(candidate.provider) + "]", { candidate: candidate });
    state.tasks.push(task);
    renderTasks();
    await runTasks([task]);
  }

  // ------------------------------------------------------------ 原生按钮与拖放
  async function pickFiles() {
    if (!hasNativeApi("pick_cover_files")) { toast("文件选择需要在桌面窗口中使用"); return; }
    try {
      const paths = await window.pywebview.api.pick_cover_files();
      if (paths && paths.length) await addPaths(Array.from(paths));
      else if (paths && typeof paths === "string") await addPaths([paths]);
    } catch (error) { toast("无法打开文件选择器：" + error); }
  }
  async function pickFolder() {
    if (!hasNativeApi("pick_cover_folder")) { toast("文件夹选择需要在桌面窗口中使用"); return; }
    try {
      const paths = await window.pywebview.api.pick_cover_folder();
      if (paths && paths.length) await addPaths(Array.from(paths));
      else if (paths && typeof paths === "string") await addPaths([paths]);
    } catch (error) { toast("无法打开文件夹选择器：" + error); }
  }
  async function changeOutput() {
    if (!hasNativeApi("choose_cover_output")) { toast("目录选择需要在桌面窗口中使用"); return; }
    try {
      const folder = await window.pywebview.api.choose_cover_output(state.outputDir);
      if (folder) {
        state.outputDir = Array.isArray(folder) ? folder[0] : String(folder);
        $("outputPath").value = state.outputDir;
        $("outputPath").title = state.outputDir;
        setStatus("输出目录已更改；之后的任务会保存到新位置。");
        toast("已切换输出目录");
      }
    } catch (error) { toast("无法选择输出目录：" + error); }
  }
  async function openOutput() {
    try { await api("/api/cover/open_folder", { path: state.outputDir }); }
    catch (error) { toast("无法打开输出目录：" + error.message); }
  }

  let dragDepth = 0;
  function setDrag(active) {
    $("dropZone").classList.toggle("dragging", active);
    $("dropTitle").textContent = active ? "松开鼠标，添加到封面任务队列" : "把音乐文件或整个文件夹拖到这里";
    $("dropSub").textContent = active ? "支持同时拖入多个文件和多个文件夹；松手后自动扫描支持的音乐格式。" : "松手后自动递归扫描支持的音频；也可以使用右侧按钮。拖入只加入队列，点击“开始获取封面”才处理。";
  }
  function bindEvents() {
    $("searchBtn").addEventListener("click", openSearch);
    $("keyword").addEventListener("keydown", function (e) { if (e.key === "Enter") openSearch(); });
    document.querySelectorAll(".example-link").forEach(function (el) { el.addEventListener("click", function () { $("keyword").value = el.dataset.keyword; openSearch(); }); });
    $("addFilesBtn").addEventListener("click", pickFiles);
    $("addFolderBtn").addEventListener("click", pickFolder);
    $("changeOutputBtn").addEventListener("click", changeOutput);
    $("openOutputBtn").addEventListener("click", openOutput);
    $("startBtn").addEventListener("click", startPending);
    $("clearBtn").addEventListener("click", clearTasks);
    $("taskBody").addEventListener("click", function (e) {
      const tr = e.target.closest("tr[data-id]");
      if (!tr) return;
      const task = state.tasks.find(function (t) { return t.id === tr.dataset.id; });
      if (task) selectTask(task);
    });
    $("modalCloseBtn").addEventListener("click", closeModal);
    $("modalCancelBtn").addEventListener("click", closeModal);
    $("candidateModal").addEventListener("mousedown", function (e) { if (e.target === $("candidateModal")) closeModal(); });
    $("downloadSelectedBtn").addEventListener("click", downloadSelected);
    $("candidateBody").addEventListener("click", function (e) {
      const tr = e.target.closest("tr[data-index]");
      if (tr) selectCandidate(Number(tr.dataset.index));
    });
    $("candidateBody").addEventListener("dblclick", function (e) {
      if (e.target.closest("tr[data-index]") && dialog.previewOk) downloadSelected();
    });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && dialog.open) closeModal(); });
    document.addEventListener("dragenter", function (e) {
      if (!e.dataTransfer || Array.from(e.dataTransfer.types || []).indexOf("Files") < 0) return;
      e.preventDefault(); dragDepth += 1; setDrag(true);
    });
    document.addEventListener("dragover", function (e) {
      if (!e.dataTransfer || Array.from(e.dataTransfer.types || []).indexOf("Files") < 0) return;
      e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setDrag(true);
    });
    document.addEventListener("dragleave", function (e) {
      if (!e.dataTransfer || Array.from(e.dataTransfer.types || []).indexOf("Files") < 0) return;
      dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) setDrag(false);
    });
    document.addEventListener("drop", async function (e) {
      if (!e.dataTransfer) return;
      e.preventDefault(); dragDepth = 0; setDrag(false);
      const files = Array.from(e.dataTransfer.files || []);
      const paths = files.map(function (f) { return f.pywebviewFullPath || f.path || ""; }).filter(Boolean);
      if (!paths.length) {
        if (files.length) { setStatus("当前环境没有提供本地文件路径；请在桌面窗口内拖入，或使用添加按钮。", "warn"); toast("未能读取拖入文件的本地路径"); }
        return;
      }
      await addPaths(paths);
    });
    window.addEventListener("pywebviewready", setNativeMode);
  }
  async function init() {
    try { if (window.self !== window.top) document.documentElement.classList.add("embed-in-shell"); } catch (_) { document.documentElement.classList.add("embed-in-shell"); }
    bindEvents();
    setNativeMode();
    try {
      const response = await fetch("/api/cover/config", { cache: "no-store" });
      state.config = await response.json();
      const select = $("qualitySelect");
      select.innerHTML = "";
      (state.config.quality_choices || ["original", 1500, 1200, 800, 500, 300]).forEach(function (q) {
        const opt = document.createElement("option");
        opt.value = String(q);
        opt.textContent = state.config.quality_labels[String(q)] || String(q);
        select.appendChild(opt);
      });
      select.value = String(state.config.default_quality || "original");
      state.outputDir = state.config.default_output || "";
      $("outputPath").value = state.outputDir;
      $("outputPath").title = state.outputDir;
    } catch (error) {
      setStatus("本地封面服务初始化失败：" + error.message, "warn");
    }
    renderTasks();
  }
  window.CoverUI = {
    state: state, openSearch: openSearch, selectCandidate: selectCandidate, closeModal: closeModal,
    downloadSelected: downloadSelected, addPaths: addPaths, startPending: startPending, clearTasks: clearTasks,
    showToast: toast, refreshNative: setNativeMode
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
