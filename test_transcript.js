// node test_transcript.js
const assert = require("node:assert/strict");
const { youtubeVideoId, trackLabel } = require("./extension/transcript.js");

const ID = "dQw4w9WgXcQ";
for (const url of [
  `https://www.youtube.com/watch?v=${ID}&t=10s`,
  `https://m.youtube.com/watch?list=x&v=${ID}`,
  `https://music.youtube.com/watch?v=${ID}`,
  `https://www.youtube.com/shorts/${ID}`,
  `https://www.youtube.com/live/${ID}?si=x`,
  `https://www.youtube-nocookie.com/embed/${ID}`,
  `https://youtu.be/${ID}?si=x`,
])
  assert.equal(youtubeVideoId(url), ID, url);

for (const url of [
  "",
  "https://www.youtube.com/",
  "https://www.youtube.com/results?search_query=x",
  "https://www.youtube.com/watch?v=short",
  `https://www.youtube.com/watch?v=${ID}x`,
  `https://youtube.com.evil.example/watch?v=${ID}`,
  `https://notyoutube.com/watch?v=${ID}`,
  `chrome://extensions/?v=${ID}`,
])
  assert.equal(youtubeVideoId(url), "", url);

assert.equal(trackLabel({ lang: "ja-orig", name: "Japanese (Original)" }), "日本語 [ja-orig]");
assert.equal(
  trackLabel({ lang: "en-eEY6OEpapPo", name: "English - CC" }),
  "English - CC [en-eEY6OEpapPo]"
);
console.log("OK");
