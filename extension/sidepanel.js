// Video DL サイドパネル: 先頭5秒プレビュー(ループ) + 行内進捗 + DL済み状態
const HOST = "com.bettervdl";
const KIND_LABEL = { hls: "HLS", dash: "MPD", video: "MP4" };
const MAX_PREVIEWS = 14;
const PREVIEW_WINDOW = 5; // プレビュー/ホバー再生は先頭この秒数だけループ

const ports = new Map(); // jobId -> native port
const previews = new Map(); // url -> {url,video,hls,framed}
const rowUI = new Map(); // url -> {btn,relink,bar,pctTxt,progEl}
const rowJob = new Map(); // url -> 直近ジョブ
let dlDone = {}; // storage.local 永続: url -> {name,path,ts}
let streamSig = "";
let TAB = null;

// ---------- ユーティリティ ----------

function fmtSize(n) {
  if (!n) return "";
  const u = ["B", "KiB", "MiB", "GiB"];
  let i = 0;
  while (n >= 1024 && i < 3) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(n >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
}
function sanitizeName(s, f) {
  s = (s || "").replace(/[\u0000-\u001f<>():"/\\|?*%\u007f]/g, " ");
  s = s.replace(/\s+/g, " ").trim().replace(/^[.\s]+|[\s.]+$/g, "");
  return s.slice(0, 80) || f || "video";
}
function urlBasename(url, f) {
  try {
    const seg = new URL(url).pathname.split("/").filter(Boolean).pop() || "";
    return sanitizeName(seg.replace(/\.(m3u8|mp4|mpd|mov|mkv|webm|m4v)$/i, ""), f);
  } catch {
    return f || "video";
  }
}
async function cookieHeaderFor(urls) {
  const seen = new Set();
  const parts = [];
  for (const url of urls) {
    if (!url) continue;
    for (const c of await chrome.cookies.getAll({ url })) {
      if (seen.has(c.name)) continue;
      seen.add(c.name);
      parts.push(`${c.name}=${c.value}`);
    }
  }
  return parts.join("; ");
}
async function analyzeHls(url) {
  try {
    const res = await fetch(url);
    const head = ((await res.text()) || "").slice(0, 65536);
    const isMaster = /#EXT-X-STREAM-INF/i.test(head);
    const isLive = !/#EXT-X-ENDLIST/i.test(head);
    let bw = 0;
    for (const m of head.matchAll(/BANDWIDTH=(\d+)/g)) bw = Math.max(bw, parseInt(m[1], 10));
    return { isMaster, isLive, bw };
  } catch {
    return null;
  }
}
function badge(kind, cls, text) {
  const b = document.createElement("span");
  b.className = `badge ${cls || kind}`;
  b.textContent = text || KIND_LABEL[kind] || kind;
  return b;
}

// ---------- プレビューエンジン (先頭 PREVIEW_WINDOW 秒だけ読む) ----------

function setThumbStatus(p, t) {
  const st = p.video.parentElement.querySelector(".st");
  if (st) st.textContent = t || "";
}
function destroyPreview(p) {
  if (p.hls) {
    try {
      p.hls.destroy();
    } catch {}
  }
  previews.delete(p.url);
}
function thumbSeek(p) {
  const v = p.video;
  if (isFinite(v.duration) && v.duration > 0) {
    const t = Math.min(PREVIEW_WINDOW, Math.max(0.5, v.duration * 0.05));
    const done = () => {
      v.removeEventListener("seeked", done);
      v.pause();
      setThumbStatus(p, "");
    };
    v.addEventListener("seeked", done);
    try {
      v.currentTime = t;
    } catch {
      v.pause();
    }
  } else {
    v.pause();
    setThumbStatus(p, "");
  }
}
function attachPreview(s, video) {
  const p = { url: s.url, video, hls: null, framed: false };
  video.__pv = p;
  previews.set(s.url, p);
  setThumbStatus(p, "読込中…");
  video.addEventListener("error", () => setThumbStatus(p, "プレビュー不可"));
  if (s.kind === "hls" && window.Hls && Hls.isSupported()) {
    const hls = new Hls({
      enableWorker: true,
      maxBufferLength: PREVIEW_WINDOW,
      maxMaxBufferLength: PREVIEW_WINDOW + 3,
    });
    p.hls = hls;
    hls.on(Hls.Events.ERROR, (_e, d) => {
      if (d.fatal) setThumbStatus(p, "プレビュー不可 (CORS/DRM?)");
    });
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      try {
        if (hls.levels.length > 1) hls.currentLevel = 0;
      } catch {}
    });
    hls.on(Hls.Events.FRAG_BUFFERED, () => {
      if (!p.framed) {
        p.framed = true;
        if (isFinite(video.duration) && video.duration > 0) thumbSeek(p);
        else {
          video.pause();
          setThumbStatus(p, "");
        }
        try {
          hls.stopLoad(); // 初帧以降はこれ以上読まない
        } catch {}
      }
    });
    hls.loadSource(s.url);
    hls.attachMedia(video);
  } else {
    video.src = s.url;
    video.preload = "metadata";
    video.addEventListener("loadeddata", () => thumbSeek(p), { once: true });
  }
}
function isLoopable(v) {
  return isFinite(v.duration) && v.duration > 10;
}
function hoverPlay(video) {
  const p = video.__pv;
  if (!p) return;
  video.__playing = true;
  try {
    if (p.hls) p.hls.startLoad();
  } catch {}
  if (isLoopable(video)) {
    try {
      video.currentTime = 0;
    } catch {}
  }
  video.play().catch(() => {});
}
function hoverStop(video) {
  const p = video.__pv;
  if (!p) return;
  video.__playing = false;
  try {
    video.pause();
  } catch {}
  try {
    if (p.hls) p.hls.stopLoad();
  } catch {}
}
function wireLoop(video) {
  video.addEventListener("timeupdate", () => {
    if (!video.__playing || !isLoopable(video)) return;
    if (video.currentTime > PREVIEW_WINDOW) {
      try {
        video.currentTime = 0;
      } catch {}
    }
  });
}

// ---------- ジョブ (native messaging) ----------

async function loadJobs() {
  return ((await chrome.storage.session.get("jobs")).jobs || []).slice();
}
async function saveJobs(j) {
  await chrome.storage.session.set({ jobs: j.slice(-8) });
}
async function patchJob(id, patch) {
  const jobs = await loadJobs();
  const j = jobs.find((x) => x.id === id);
  if (!j) return;
  Object.assign(j, patch);
  await saveJobs(jobs);
}
async function uniqueName(base) {
  const taken = new Set((await loadJobs()).filter((j) => j.status === "running").map((j) => j.name));
  let n = base;
  let i = 2;
  while (taken.has(n)) n = `${base}-${i++}`;
  return n;
}
function markDone(url, info) {
  dlDone[url] = {
    name: info.name,
    path: info.path,
    ts: Date.now(),
    page: info.page || "",
    title: info.title || "",
  };
  const ks = Object.entries(dlDone).sort((a, b) => a[1].ts - b[1].ts);
  if (ks.length > 100) dlDone = Object.fromEntries(ks.slice(ks.length - 85));
  chrome.storage.local.set({ dlDone });
}
function nativeCmd(cmd, path) {
  try {
    const port = chrome.runtime.connectNative(HOST);
    let closed = false;
    const close = () => {
      if (!closed) {
        closed = true;
        try {
          port.disconnect();
        } catch {}
      }
    };
    port.onMessage.addListener(close);
    port.onDisconnect.addListener(() => {});
    setTimeout(close, 3000);
    port.postMessage({ cmd, path });
  } catch {}
}
function openInFinder(path) {
  nativeCmd("open", path);
}
async function startDL(s, nameInput, state) {
  // YouTube 保護コンテナ(yt-ump)の生行はセグメント流で、直接 yt-dlp すると
  // unknown_video. のようなゴミ名になる。行DLでもページ全体(TAB.url)ダウンロードに代替する
  const ump = /yt-ump/.test(s.ct || "");
  if (ump) {
    const running = (await loadJobs()).find((j) => j.generic && j.url === TAB.url && j.status === "running");
    if (running) {
      rowJob.set(s.url, { status: "running", pct: 0, msg: "" });
      renderAll();
      return;
    }
  }
  const job = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    url: ump ? TAB.url : s.url,
    name: ump ? TAB.title || urlBasename(TAB.url) : await uniqueName(nameInput.value.trim() || urlBasename(s.url)),
    dir: "",
    referer: TAB.url || "",
    ua: navigator.userAgent,
    cookies: await cookieHeaderFor([s.url, TAB.url]),
    live: state.live,
    generic: ump,
  };
  const jobs = await loadJobs();
  jobs.push({ ...job, status: "running", pct: 0, speed: "", msg: "", path: "", ts: Date.now() });
  await saveJobs(jobs);
  let port;
  try {
    port = chrome.runtime.connectNative(HOST);
  } catch (e) {
    await patchJob(job.id, { status: "error", msg: "ホスト未インストール: " + e.message });
    renderAll();
    return;
  }
  let finished = false;
  ports.set(job.id, port);
  port.onMessage.addListener(async (res) => {
    if (res.status === "progress") {
      await patchJob(job.id, { status: "running", pct: res.pct ?? 0, speed: res.speed ?? "" });
    } else if (res.status === "done") {
      finished = true;
      ports.delete(job.id);
      const path = res.path || "";
      await patchJob(job.id, { status: "done", pct: 100, path });
      rowJob.set(job.url, { status: "done", path, msg: "" });
      if (path)
        markDone(job.url, {
          name: path.split("/").pop(),
          path,
          page: TAB.url,
          title: TAB.title,
        });
      chrome.notifications.create(`vdl-${job.id}`, {
        type: "basic",
        title: "Video DL 完了",
        message: "保存: " + (path.split("/").pop() || job.name || job.url.slice(0, 40)),
        iconUrl: "icons/icon128.png",
      });
    } else if (res.status === "error") {
      finished = true;
      ports.delete(job.id);
      await patchJob(job.id, { status: "error", msg: res.msg || "エラー" });
    }
    renderAll();
  });
  port.onDisconnect.addListener(async () => {
    ports.delete(job.id);
    if (!finished) await patchJob(job.id, { status: "stopped", msg: "パネルを閉じたため停止" });
    renderAll();
  });
  port.postMessage(job);
  renderAll();
}

// ---------- 行の状態描画 ----------

function paintRow(url) {
  const ui = rowUI.get(url);
  if (!ui) return;
  const j = rowJob.get(url);
  const done = dlDone[url];
  if (j && j.status === "running") {
    ui.progEl.hidden = false;
    ui.bar.style.width = Math.min(100, j.pct || 0) + "%";
    ui.pctTxt.textContent = `${j.pct || 0}% ${j.speed || ""}`;
    ui.btn.disabled = true;
    ui.btn.className = "dl busy";
    ui.btn.textContent = "DL中";
    ui.relink.hidden = true;
  } else if (done || (j && j.status === "done")) {
    const info = done || j;
    ui.progEl.hidden = false;
    ui.bar.style.width = "100%";
    ui.pctTxt.textContent = info.path ? "保存: " + info.path.split("/").pop() : "";
    ui.btn.disabled = false;
    ui.btn.className = "dl done";
    ui.btn.textContent = "DL済み";
    ui.relink.hidden = false;
  } else if (j && (j.status === "error" || j.status === "stopped")) {
    ui.progEl.hidden = false;
    ui.bar.style.width = "0%";
    ui.pctTxt.textContent = (j.msg || "").slice(0, 70);
    ui.btn.disabled = false;
    ui.btn.className = "dl err";
    ui.btn.textContent = "再DL";
    ui.relink.hidden = true;
  } else {
    ui.progEl.hidden = true;
    ui.btn.disabled = false;
    ui.btn.className = "dl";
    ui.btn.textContent = "DL";
    ui.relink.hidden = true;
  }
}

// ---------- ダウンロード履歴 (VDH の Complete リスト風: ファイル名+サイト+操作) ----------

let histSig = "";
function renderHistory() {
  const el = document.getElementById("history");
  const entries = Object.entries(dlDone)
    .sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0))
    .slice(0, 30);
  const sig =
    entries.map((e) => e[0] + "@" + (e[1].path || "")).join("|") + "#" + Object.keys(dlDone).length;
  if (sig === histSig) return;
  histSig = sig;
  el.innerHTML = "";
  if (!entries.length) return;

  const head = document.createElement("div");
  head.className = "histhead";
  const t = document.createElement("span");
  t.textContent = "✔ ダウンロードしたファイル (" + Object.keys(dlDone).length + ")";
  const clr = document.createElement("a");
  clr.className = "relink";
  clr.textContent = "履歴をクリア";
  clr.addEventListener("click", () => {
    if (confirm("履歴表示を消しますか?(保存されたファイル自体は消えません)")) {
      dlDone = {};
      histSig = "";
      chrome.storage.local.set({ dlDone });
      renderAll();
    }
  });
  head.append(t, clr);
  el.appendChild(head);

  for (const [url, info] of entries) {
    const row = document.createElement("div");
    row.className = "hrow";
    let dom = "";
    try {
      dom = new URL(info.page || url).host;
    } catch {}
    const img = document.createElement("img");
    img.className = "fav";
    if (dom) img.src = "https://www.google.com/s2/favicons?domain=" + dom + "&sz=32";
    img.addEventListener("error", () => (img.style.visibility = "hidden"));
    const box = document.createElement("div");
    box.className = "hinfo";
    const nm = document.createElement("div");
    nm.className = "hname";
    nm.textContent = info.name || (info.path || "").split("/").pop() || url.slice(0, 40);
    nm.title = (info.title ? info.title + "\n" : "") + (info.path || "");
    const dm = document.createElement("div");
    dm.className = "hdom";
    dm.textContent = dom;
    box.append(nm, dm);
    const bPlay = document.createElement("button");
    bPlay.className = "hbtn play";
    const isText = (info.path || "").endsWith(".txt");
    bPlay.textContent = isText ? "開く" : "▶ Play";
    bPlay.title = isText ? "テキストを開く" : "プレイヤーで開く";
    bPlay.addEventListener("click", () => nativeCmd("play", info.path));
    const bFind = document.createElement("button");
    bFind.className = "hbtn";
    bFind.textContent = "📂";
    bFind.title = "Finder で開く";
    bFind.addEventListener("click", () => nativeCmd("open", info.path));
    const bRm = document.createElement("button");
    bRm.className = "hbtn";
    bRm.textContent = "🗑";
    bRm.title = "ファイルを削除";
    bRm.addEventListener("click", () => {
      if (!info.path || !confirm(`「${info.name || ""}」のファイル削除しますか?`)) return;
      nativeCmd("rm", info.path);
      delete dlDone[url];
      histSig = "";
      chrome.storage.local.set({ dlDone });
      renderAll();
    });
    row.append(img, box, bPlay, bFind, bRm);
    el.appendChild(row);
  }
}

function renderAll() {
  renderHistory();
  for (const url of rowUI.keys()) paintRow(url);
  loadJobs().then((jobs) => {
    rowJob.clear();
    for (const j of jobs) rowJob.set(j.url, j);
    for (const url of rowUI.keys()) paintRow(url);
    const el = document.getElementById("jobs");
    el.innerHTML = "";
    const orphans = jobs.slice().reverse().filter((j) => !rowUI.has(j.url)).slice(0, 3);
    for (const j of orphans) {
      const d = document.createElement("div");
      d.className = `job ${j.status}`;
      const label = j.name || (j.url.split("/").pop() || "").slice(0, 40) || "ページ";
      d.textContent =
        j.status === "running"
          ? `⬇ ${label} ${j.pct || 0}% ${j.speed || ""}`
          : j.status === "done"
            ? `✔ ${label} → ${(j.path || "").split("/").pop()}`
            : j.status === "stopped"
              ? `⏸ ${label} ${j.msg || ""}`
              : `✖ ${label} ${(j.msg || "").slice(0, 120)}`;
      d.title = j.path || j.msg || j.url;
      el.appendChild(d);
    }
  });
}

async function renderStreams() {
  const key = `streams_${TAB.id}`;
  const pkey = `prev_${TAB.id}`;
  const stored = await chrome.storage.session.get([key, pkey]);
  const streams = (stored[key] || []).slice();
  streams.sort((a, b) =>
    a.kind === b.kind ? a.t - b.t : a.kind === "hls" ? -1 : b.kind === "hls" ? 1 : a.t - b.t
  );
  // 旧ページ分 (background.js が遷移時に prev_ へ退避)。行UIはURLキーなので
  // ダウンロード中の進捗バーや dlDone 状態はそのまま引き継がれる
  const curUrls = new Set(streams.map((s) => s.url));
  const prev = (stored[pkey] || []).filter((s) => !curUrls.has(s.url));
  const all = [...streams, ...prev];
  const sig = all.map((s) => s.url).join("|");
  if (sig === streamSig) return;
  streamSig = sig;
  for (const p of [...previews.values()]) destroyPreview(p);
  const listEl = document.getElementById("streams");
  listEl.innerHTML = "";
  rowUI.clear();
  document.getElementById("empty").hidden = all.length > 0;

  const io = new IntersectionObserver((es) => {
    for (const en of es) {
      if (en.isIntersecting) {
        const s = en.target.__stream;
        if (s && !previews.has(s.url) && previews.size < MAX_PREVIEWS) attachPreview(s, en.target);
      }
    }
  });

  const prevUrls = new Set(prev.map((s) => s.url));
  let prevHead = prev.length === 0;

  let analyzed = 0;
  for (const s of all.slice(0, 36)) {
    if (!prevHead && prevUrls.has(s.url)) {
      prevHead = true;
      const h = document.createElement("div");
      h.className = "sechead";
      h.textContent = "◀ 前ページのメディア (DL・進捗は継続中)";
      listEl.appendChild(h);
    }
    const row = document.createElement("div");
    row.className = "row";
    const thumb = document.createElement("div");
    thumb.className = "thumb";
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "none";
    const st = document.createElement("div");
    st.className = "st";
    st.textContent = "…";
    const badges = document.createElement("div");
    badges.className = "badges";
    badges.appendChild(badge(s.kind));
    thumb.append(video, st, badges);
    row.appendChild(thumb);

    const meta = document.createElement("div");
    meta.className = "meta";
    const ttl = document.createElement("div");
    ttl.className = "ttl";
    ttl.textContent = decodeURIComponent(s.url).slice(0, 90);
    ttl.title = s.url;
    meta.appendChild(ttl);
    const nameInput = document.createElement("input");
    nameInput.className = "name";
    nameInput.value = sanitizeName(TAB.title, urlBasename(s.url));
    meta.appendChild(nameInput);
    const sub = document.createElement("div");
    sub.className = "sub";
    const hints = [];
    if (s.size) hints.push(fmtSize(s.size));
    if (s.ct) hints.push(s.ct.split(";")[0]);
    sub.textContent = hints.join(" · ");
    meta.appendChild(sub);
    const prog = document.createElement("div");
    prog.className = "prog";
    prog.hidden = true;
    const bar = document.createElement("div");
    bar.className = "bar";
    const bi = document.createElement("i");
    bar.appendChild(bi);
    const pctTxt = document.createElement("span");
    pctTxt.className = "pct";
    prog.append(bar, pctTxt);
    meta.appendChild(prog);
    const liveWrap = document.createElement("div");
    liveWrap.className = "live-opt";
    meta.appendChild(liveWrap);
    row.appendChild(meta);

    const btncol = document.createElement("div");
    btncol.className = "btncol";
    const btn = document.createElement("button");
    btn.className = "dl";
    btn.textContent = "DL";
    const relink = document.createElement("a");
    relink.className = "relink";
    relink.textContent = "↻ 再DL";
    relink.hidden = true;
    btncol.append(btn, relink);
    row.appendChild(btncol);
    listEl.appendChild(row);

    const state = { live: false };
    video.__stream = s;
    wireLoop(video);
    row.addEventListener("mouseenter", () => hoverPlay(video));
    row.addEventListener("mouseleave", () => hoverStop(video));
    io.observe(video);

    const doDl = () => startDL(s, nameInput, state);
    btn.addEventListener("click", async () => {
      const done = dlDone[s.url];
      if (done && done.path && !btn.classList.contains("err")) {
        openInFinder(done.path);
        return;
      }
      await doDl();
    });
    relink.addEventListener("click", doDl);

    if (s.kind === "hls" && analyzed < 8) {
      analyzed++;
      (async () => {
        const info = await analyzeHls(s.url);
        if (!info) return;
        if (info.bw)
          sub.textContent = (sub.textContent ? sub.textContent + " · " : "") + `${Math.round(info.bw / 1000)} kbps`;
        if (info.isMaster) badges.appendChild(badge("rec", "rec", "マスター"));
        else if (info.isLive) {
          badges.appendChild(badge("live", "live", "LIVE"));
          const label = document.createElement("label");
          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.addEventListener("change", () => (state.live = cb.checked));
          label.append(cb, " 配信開始から切り出し");
          label.title = "ライブ配信用。VODは常に全編ダウンロードされます";
          liveWrap.appendChild(label);
        }
      })();
    }
    rowUI.set(s.url, { btn, relink, bar: bi, pctTxt, progEl: prog });
  }
  renderAll();
}

async function main() {
  dlDone = ((await chrome.storage.local.get("dlDone")).dlDone) || {};
  TAB = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  const titleEl = document.getElementById("title");
  titleEl.textContent = TAB.title || TAB.url || "";
  titleEl.title = TAB.url || "";
  document.getElementById("extid").textContent = "ID:" + chrome.runtime.id + " ";
  document.getElementById("clear").addEventListener("click", async (e) => {
    e.preventDefault();
    await chrome.storage.session.remove([`streams_${TAB.id}`, `prev_${TAB.id}`, "jobs"]);
    streamSig = "";
    renderAll();
  });
  document.getElementById("generic").addEventListener("click", async () => {
    const job = {
      id: `${Date.now()}-g`,
      url: TAB.url,
      name: "",
      dir: "",
      referer: TAB.url,
      ua: navigator.userAgent,
      cookies: await cookieHeaderFor([TAB.url, TAB.url]),
      live: false,
      generic: true,
    };
    const jobs = await loadJobs();
    jobs.push({ ...job, status: "running", pct: 0, speed: "", msg: "", path: "", ts: Date.now() });
    await saveJobs(jobs);
    try {
      const port = chrome.runtime.connectNative(HOST);
      let finished = false;
      port.onMessage.addListener(async (r) => {
        if (r.status === "progress") await patchJob(job.id, { pct: r.pct ?? 0, speed: r.speed ?? "" });
        else if (r.status === "done") {
          finished = true;
          await patchJob(job.id, { status: "done", pct: 100, path: r.path || "" });
          if (r.path)
            markDone(job.url, {
              name: r.path.split("/").pop(),
              path: r.path,
              page: TAB.url,
              title: TAB.title,
            });
        } else if (r.status === "error") {
          finished = true;
          await patchJob(job.id, { status: "error", msg: r.msg });
        }
        renderAll();
      });
      port.onDisconnect.addListener(async () => {
        if (!finished) await patchJob(job.id, { status: "stopped", msg: "パネルを閉じたため停止" });
        renderAll();
      });
      port.postMessage(job);
    } catch (e) {
      await patchJob(job.id, { status: "error", msg: e.message });
    }
    renderAll();
  });
  await renderStreams();
  const t1 = setInterval(renderStreams, 1200);
  const t2 = setInterval(renderAll, 700);
  window.addEventListener("pagehide", () => {
    clearInterval(t1);
    clearInterval(t2);
    for (const p of previews.values()) destroyPreview(p);
    for (const [, port] of ports) {
      try {
        port.postMessage({ cmd: "detach" });
      } catch {}
    }
  });
}

main().catch((e) => {
  document.getElementById("streams").textContent = "エラー: " + e.message;
});
