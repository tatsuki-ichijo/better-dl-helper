// Video DL — MV3 service worker
// 1) ページのメディアリクエスト(m3u8/mp4/mpd)を検出してタブごとに記録
// 2) アクションクリックでサイドパネルを開く
//    (ネイティブメッセージング connectNative は SW では使えないため、ダウンロードはサイドパネル側が実施)

const MAX_PER_TAB = 30;

const streamKey = (tabId) => `streams_${tabId}`;
const prevKey = (tabId) => `prev_${tabId}`;

function classify(details) {
  const url = details.url;
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {}
  if (/^(data:|blob:|chrome(-extension)?:)/i.test(url)) return null;

  let ct = "";
  let size = 0;
  for (const h of details.responseHeaders || []) {
    const n = h.name.toLowerCase();
    if (n === "content-type") ct = (h.value || "").toLowerCase();
    else if (n === "content-length") size = parseInt(h.value || "0", 10) || 0;
  }

  if (/\.m3u8$/i.test(path) || /mpegurl/.test(ct)) return { kind: "hls", ct, size };
  if (/\.mpd$/i.test(path) || /dash\+xml/.test(ct)) return { kind: "dash", ct, size };
  if (
    /\.(mp4|mov|m4v|mkv|webm|qt)$/i.test(path) ||
    /(video\/mp4|video\/quicktime|video\/webm|video\/x-matroska)/.test(ct)
  )
    return { kind: "video", ct, size };
  return null; // .ts/.m4s セグメント・画像・スクリプト等は対象外
}

chrome.webRequest.onResponseStarted.addListener(
  (details) => {
    if (details.tabId < 0) return;
    const hit = classify(details);
    if (!hit) return;
    const key = streamKey(details.tabId);
    chrome.storage.session.get(key).then((data) => {
      const list = data[key] || [];
      if (list.some((s) => s.url === details.url)) return;
      list.push({
        url: details.url,
        kind: hit.kind,
        ct: hit.ct,
        size: hit.size,
        initiator: details.initiator || "",
        t: Date.now(),
      });
      if (list.length > MAX_PER_TAB) list.shift();
      chrome.storage.session.set({ [key]: list });
      chrome.action.setBadgeText({ tabId: details.tabId, text: String(list.length) });
      chrome.action.setBadgeBackgroundColor({ tabId: details.tabId, color: "#F0562D" });
    });
  },
  { urls: ["<all_urls>"] }
);

// ページ遷移: 旧ページのメディアリストを捨てず prev_ に退避する。
// サイドパネルは現ページ分 + 前ページ分を両方描画できるので、
// 遷移後もダウンロード中の進捗バーやプレビューが表示し続けられる。
async function archiveStreams(tabId) {
  const key = streamKey(tabId);
  const data = await chrome.storage.session.get(key);
  const list = data[key] || [];
  await chrome.storage.session.set({ [prevKey(tabId)]: list, [key]: [] });
  chrome.action.setBadgeText({ tabId, text: "" });
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  // URL が変わるときだけ (同じページの再読み込みでは退避しない)
  if (changeInfo.status === "loading" && changeInfo.url) archiveStreams(tabId);
});
chrome.tabs.onRemoved.addListener((tabId) =>
  chrome.storage.session.remove([streamKey(tabId), prevKey(tabId)])
);

// ---- サイドパネル ----

function enableSidePanel(details) {
  const windowId = details && details.windowId;
  chrome.sidePanel
    .setOptions({ windowId, path: "sidepanel.html", enabled: true })
    .catch(() => {});
}
chrome.runtime.onInstalled.addListener(enableSidePanel);
chrome.runtime.onStartup.addListener(enableSidePanel);

chrome.action.onClicked.addListener(async (tab) => {
  try {
    await chrome.sidePanel.open({ windowId: tab.windowId });
  } catch (e) {
    // open 不可のビルドではパネルを直接開く導線はない
  }
});
