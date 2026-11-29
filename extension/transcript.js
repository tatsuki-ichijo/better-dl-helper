// サイドパネルの「YouTube 字幕・文字起こし」欄。
// 送るのは動画 ID・言語・タイトルだけ (Cookie は取得も送信もしない)。
// sidepanel.js の HOST / markDone / renderAll を利用する。

function youtubeVideoId(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return "";
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "";
  const host = u.hostname.replace(/^(www|m|music)\./, "");
  const parts = u.pathname.split("/");
  let id = "";
  if (host === "youtu.be") id = parts[1];
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (u.pathname === "/watch") id = u.searchParams.get("v");
    else if (["shorts", "live", "embed"].includes(parts[1])) id = parts[2];
  }
  return /^[A-Za-z0-9_-]{11}$/.test(id || "") ? id : "";
}

function trackLabel(t) {
  let name = "";
  try {
    const names = new Intl.DisplayNames(["ja"], { type: "language", fallback: "none" });
    name = names.of(t.lang.replace(/-orig$/, "")) || "";
  } catch {} // "en-xxxxxxxxxxx" のような YouTube 独自コード
  return `${name || t.name} [${t.lang}]`;
}

// 1 回の要求に 1 回の返信。ホストは返信後に終了する。
function askHost(msg) {
  return new Promise((resolve) => {
    const fail = (m) => resolve({ status: "error", msg: m });
    try {
      const port = chrome.runtime.connectNative(HOST);
      port.onMessage.addListener((res) => {
        // 更新前のホストは字幕コマンドを知らず「URL が不正です」を返す
        if (res.msg === "URL が不正です")
          fail("ネイティブホストが古い版です。このフォルダで install.sh を再実行してください");
        else resolve(res);
        port.disconnect();
      });
      port.onDisconnect.addListener(() => {
        const reason = chrome.runtime.lastError?.message || "";
        fail("ネイティブホストから応答がありません。install.sh を再実行してください " + reason);
      });
      port.postMessage(msg);
    } catch (e) {
      fail("ネイティブホスト未インストール? " + e.message);
    }
  });
}

function initTranscript() {
  const $ = (id) => document.getElementById(id);
  const section = $("subs");
  const pick = $("subs-pick");
  const select = $("subs-track");
  const check = $("subs-check");
  const save = $("subs-save");
  let current = null; // {videoId, tabTitle, title, tracks} 動画が変わるたびに作り直す

  const say = (text, cls = "") => {
    $("subs-msg").textContent = text;
    $("subs-msg").className = cls;
  };

  // パネルは開いたままタブ切替や YouTube 内の遷移が起こるので、現在のタブを追う
  async function follow() {
    const tab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
    const videoId = youtubeVideoId(tab?.url || "");
    section.hidden = !videoId;
    if (videoId !== (current?.videoId || "")) {
      current = videoId ? { videoId, title: "", tracks: [] } : null;
      pick.hidden = true;
      check.hidden = false;
      check.disabled = false;
      save.disabled = false;
      say("");
    }
    // 遷移直後のタブ名は前の動画のことがあるので、確認後は yt-dlp の題名を使う
    if (current) $("subs-title").textContent = current.title || tab.title || videoId;
  }

  check.addEventListener("click", async () => {
    const video = current;
    if (!video) return;
    check.disabled = true;
    pick.hidden = true;
    say("字幕を確認中… (数秒〜数十秒)");
    const res = await askHost({ cmd: "subs_list", videoId: video.videoId });
    if (video !== current) return; // 待っている間に別の動画へ移った
    check.disabled = false;
    if (res.status !== "done") return say(res.msg || "エラー", "error");
    video.title = res.title;
    video.tracks = res.tracks;
    $("subs-title").textContent = res.title;
    const partial = res.partial ? " ※ YouTube の制限で一部の字幕が省かれている可能性があります" : "";
    if (!res.tracks.length) {
      const why = res.live ? "ライブ配信中・配信前は字幕を取得できないことがあります。" : "";
      return say(`この動画には、取得できる字幕・文字起こしがありません。${why}${partial}`, "error");
    }
    select.replaceChildren();
    for (const [kind, label] of [["manual", "手動字幕"], ["auto", "自動生成字幕 (音声認識)"]]) {
      const group = document.createElement("optgroup");
      group.label = label;
      res.tracks.forEach((t, i) => {
        if (t.kind !== kind) return;
        const option = new Option(trackLabel(t), String(i));
        group.appendChild(option);
      });
      if (group.children.length) select.appendChild(group);
    }
    select.value = String(res.default);
    pick.hidden = false;
    check.hidden = true;
    const manual = res.tracks.some((t) => t.kind === "manual");
    say((manual ? "" : "手動字幕はありません。自動生成字幕は誤りを含むことがあります。") + partial);
  });

  save.addEventListener("click", async () => {
    const video = current;
    const track = video?.tracks[Number(select.value)];
    if (!track) return;
    save.disabled = true;
    say("保存中…");
    const res = await askHost({
      cmd: "subs_save",
      videoId: video.videoId,
      lang: track.lang,
      kind: track.kind,
      title: video.title,
      dir: "",
    });
    const name = (res.path || "").split("/").pop();
    if (res.status === "done") {
      markDone(`transcript:${video.videoId}:${track.kind}:${track.lang}`, {
        name,
        path: res.path,
        page: `https://www.youtube.com/watch?v=${video.videoId}`,
        title: video.title,
      });
      renderAll();
    }
    if (video !== current) return;
    save.disabled = false;
    if (res.status === "done") return say(`保存しました: ${name}`, "done");
    check.hidden = false; // 字幕一覧が古くなった場合に取り直せるようにする
    say(res.msg || "エラー", "error");
  });

  follow();
  const timer = setInterval(follow, 1000);
  window.addEventListener("pagehide", () => clearInterval(timer));
}

if (typeof module !== "undefined") module.exports = { youtubeVideoId, trackLabel };
else initTranscript();
