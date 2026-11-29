"""YouTube の字幕を一覧表示し、本文をテキストファイルに保存する。

ログイン情報は使わない: Cookie は受け取らず yt-dlp にも渡さない。
yt-dlp のユーザー設定 (--cookies-from-browser 等が書ける) も読み込ませない。

  -> {cmd: "subs_list", videoId}
  <- {status: "done", title, tracks: [{lang, kind, name}], default, partial, live}
  -> {cmd: "subs_save", videoId, lang, kind, title, dir}
  <- {status: "done", path}
  失敗時はどちらも {status: "error", msg}
"""
import json
import os
import re
import shutil
import subprocess
import tempfile
from urllib.parse import parse_qs, urlparse

VIDEO_ID_RE = re.compile(r"[A-Za-z0-9_-]{11}")
LANG_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
URL_RE = re.compile(r"https?://\S+")
TITLE_MAX_BYTES = 150  # ファイル名は 255 バイトまで。ID・言語・連番の分を残す
TIMEOUT = 120


class TranscriptError(Exception):
    pass


def explain(stderr):
    """yt-dlp の stderr を利用者向けの説明にする。URL は表示しない。"""
    errors = [ln for ln in stderr.splitlines() if "ERROR:" in ln]
    text = " ".join(errors) or stderr
    low = text.lower().replace("’", "'")
    if "not a bot" in low:
        return "YouTube がボット確認を要求しているため取得できません。時間をおいて再試行してください"
    if "http error 429" in low or "too many requests" in low:
        return "YouTube のアクセス制限 (HTTP 429) です。時間をおいて再試行してください"
    if any(k in low for k in ("private video", "video is private", "members-only", "members on", "sign in", "confirm your age")):
        return "ログインが必要な動画 (非公開・メンバー限定・年齢制限など) です。ログイン情報は使わないため取得できません"
    if "video unavailable" in low or "video is unavailable" in low or "has been removed" in low:
        return "この動画は利用できません (削除・地域制限など)"
    if "live event will begin" in low or "premieres in" in low:
        return "配信開始前の動画には、まだ字幕がありません"
    detail = URL_RE.sub("(URL)", errors[-1] if errors else "").strip()
    return ("字幕を取得できませんでした。yt-dlp を更新すると直る場合があります (brew upgrade yt-dlp) " + detail[:200]).strip()


def run_ytdlp(video_id, extra):
    ytdlp = os.environ.get("VDLC_YTDLP") or shutil.which("yt-dlp")
    if not ytdlp:
        raise TranscriptError("yt-dlp が見つかりません (brew install yt-dlp)")
    args = [ytdlp, "--ignore-config", "--no-playlist", "--skip-download", "--no-color", "--socket-timeout", "20"]
    args += extra + [f"https://www.youtube.com/watch?v={video_id}"]
    try:
        proc = subprocess.run(
            args,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            timeout=TIMEOUT,
        )
    except subprocess.TimeoutExpired:
        raise TranscriptError("YouTube からの応答がなくタイムアウトしました")
    except OSError as e:
        raise TranscriptError(f"yt-dlp 起動失敗: {e}")
    if proc.returncode != 0:
        raise TranscriptError(explain(proc.stderr))
    return proc


def json3_format(formats):
    return next((f for f in formats or [] if f.get("ext") == "json3"), None)


def list_tracks(info):
    """yt-dlp の動画情報から、手動字幕と自動音声認識の字幕を取り出す。

    automatic_captions には百数十言語の機械翻訳 (URL に tlang が付く) も入るので除く。
    """
    tracks = []
    for lang, formats in (info.get("subtitles") or {}).items():
        f = json3_format(formats)
        if f and lang != "live_chat":
            tracks.append({"lang": lang, "kind": "manual", "name": f.get("name") or lang})
    auto = {}
    for lang, formats in (info.get("automatic_captions") or {}).items():
        f = json3_format(formats)
        if f and "tlang" not in parse_qs(urlparse(f.get("url") or "").query):
            auto[lang] = f.get("name") or lang
    for lang, name in auto.items():
        if f"{lang}-orig" not in auto:  # "ja" と "ja-orig" は同じ内容
            tracks.append({"lang": lang, "kind": "auto", "name": name})
    return tracks


def default_index(tracks, video_lang):
    """初期選択: 手動の日本語 → 手動の動画言語 → 自動の動画言語 → 自動の日本語 → 先頭。"""
    video = (video_lang or "").split("-")[0]
    for kind, base in (("manual", "ja"), ("manual", video), ("auto", video), ("auto", "ja")):
        for i, t in enumerate(tracks):
            if t["kind"] == kind and t["lang"].split("-")[0] == base:
                return i
    return 0


def json3_to_text(data):
    """json3 字幕を、字幕の改行を保ったプレーンテキストにする。"""
    lines = []
    for event in data.get("events") or []:
        text = "".join(seg.get("utf8", "") for seg in event.get("segs") or [])
        for line in text.replace("​", "").splitlines():
            if line.strip():
                lines.append(line.strip())
    return "".join(line + "\n" for line in lines)


def safe_title(title):
    s = re.sub(r"[\x00-\x1f<>:\"/\\|?*%\x7f]", " ", title or "")
    s = re.sub(r"\s+", " ", s).strip().lstrip(". ")
    s = s.encode("utf-8", "ignore")[:TITLE_MAX_BYTES].decode("utf-8", "ignore")
    return s.strip(". ") or "YouTube"


def write_new_file(out_dir, stem, text):
    """既存ファイルは上書きせず、-2, -3 … を付ける。"""
    i = 1
    while True:
        suffix = "" if i == 1 else f"-{i}"
        path = os.path.join(out_dir, f"{stem}{suffix}.txt")
        try:
            with open(path, "x", encoding="utf-8") as fh:
                fh.write(text)
            return path
        except FileExistsError:
            i += 1


def list_subtitles(video_id):
    proc = run_ytdlp(video_id, ["-J"])
    try:
        info = json.loads(proc.stdout)
    except ValueError:
        raise TranscriptError("yt-dlp の応答を読み取れませんでした")
    tracks = list_tracks(info)
    # PO トークン不足などで yt-dlp が一部の字幕を省くと、WARNING にだけ出る
    partial = any(
        ln.startswith("WARNING:") and re.search(r"subtitle|caption", ln, re.I)
        for ln in proc.stderr.splitlines()
    )
    return {
        "status": "done",
        "title": info.get("title") or "",
        "tracks": tracks,
        "default": default_index(tracks, info.get("language")),
        "partial": partial,
        "live": info.get("live_status") in ("is_live", "is_upcoming"),
    }


def save_subtitles(video_id, lang, kind, title, out_dir):
    if kind not in ("manual", "auto") or not LANG_RE.fullmatch(lang):
        raise TranscriptError("字幕の指定が不正です")
    flag = "--write-subs" if kind == "manual" else "--write-auto-subs"
    with tempfile.TemporaryDirectory(prefix="vdl-subs-") as tmp:
        proc = run_ytdlp(
            video_id,
            [flag, "--sub-langs", re.escape(lang), "--sub-format", "json3", "-o", os.path.join(tmp, "sub.%(ext)s")],
        )
        src = os.path.join(tmp, f"sub.{lang}.json3")
        if not os.path.isfile(src):
            raise TranscriptError("選択した字幕が見つかりません。「字幕を確認」をやり直してください")
        try:
            with open(src, encoding="utf-8") as fh:
                text = json3_to_text(json.load(fh))
        except (ValueError, AttributeError, TypeError):
            raise TranscriptError(explain(proc.stderr))
    if not text:
        raise TranscriptError("字幕の本文が空でした")
    os.makedirs(out_dir, exist_ok=True)
    stem = f"{safe_title(title)} [{video_id}].{lang}.{kind}"
    return {"status": "done", "path": write_new_file(out_dir, stem, text)}


def handle(job):
    """ネイティブメッセージ 1 件を処理して返信の dict を返す。"""
    try:
        video_id = str(job.get("videoId") or "")
        if not VIDEO_ID_RE.fullmatch(video_id):
            raise TranscriptError("YouTube の動画 ID が不正です")
        if job.get("cmd") == "subs_list":
            return list_subtitles(video_id)
        out_dir = os.path.abspath(os.path.expanduser(job.get("dir") or "~/Downloads"))
        return save_subtitles(
            video_id, str(job.get("lang") or ""), job.get("kind"), str(job.get("title") or ""), out_dir
        )
    except (TranscriptError, OSError) as e:
        return {"status": "error", "msg": str(e)}
