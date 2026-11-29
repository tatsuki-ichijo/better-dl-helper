#!/usr/bin/env python3
"""Video DL native messaging host.

Chrome 拡張から 1 リクエスト受けて yt-dlp を起動し、進捗/完了/エラーを
長さプレフィックス付き JSON で返す。1 プロセス = 1 ジョブ (ポートが閉じられたら終了)。

プロトコル (chrome.runtime.connectNative):
  -> {url, name, dir, referer, ua, cookies, live, generic}
  <- {status: "progress"|"done"|"error", pct, speed, msg, path}
YouTube 字幕 (cmd: subs_list / subs_save) は transcript.py を参照。
"""
import glob
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import time

import transcript

PCT_RE = re.compile(r"\[download\]\s+([0-9.]+)%")
SPEED_RE = re.compile(r"at\s+([0-9.]+\s*[KMGT]?i?B/s)")
DRM_RE = re.compile(r"(DRM|encrypted content|unable to decrypt)", re.I)


def read_message():
    raw = sys.stdin.buffer.read(4)
    if len(raw) < 4:
        return None
    (size,) = struct.unpack("<I", raw)
    if size == 0 or size > 1 << 24:
        return None
    return json.loads(sys.stdin.buffer.read(size).decode("utf-8"))


def send_message(obj):
    payload = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(payload)) + payload)
    sys.stdout.buffer.flush()


def sanitize_name(s):
    s = re.sub(r"[\x00-\x1f<>:\"/\\|?*%\x7f]", " ", s or "")
    s = re.sub(r"\s+", " ", s).strip().strip(". ")
    return s[:80]


def unique_name(out_dir, name):
    """同時起動するホスト同士が同じ保存名を取らないよう、ロックファイル(name-2 等)で一意化。
    戻り値: (name, lock_path|None)。クラッシュ残骸は15分経てば窃取。"""
    i = 1
    while True:
        cand = name if i == 1 else f"{name}-{i}"
        # 既存の本体ファイルを踏まない
        if any(
            os.path.exists(os.path.join(out_dir, f"{cand}.{e}"))
            for e in ("mp4", "mkv", "webm", "mov", "m4v", "ts", "m4a", "mp3")
        ):
            i += 1
            continue
        lock = os.path.join(out_dir, f".{cand}.vdl-lock")
        try:
            fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            os.close(fd)
            return cand, lock
        except FileExistsError:
            try:
                if time.time() - os.path.getmtime(lock) > 900:
                    os.unlink(lock)
                    continue
            except OSError:
                pass
            i += 1
        except OSError:
            return cand, None


def find_output(out_dir, name, since_ts):
    """完了後に生成された本体ファイルを探す (.part/.ytdl/.json は除外)。"""
    exts = ("mp4", "mkv", "webm", "mov", "ts", "m4a", "mp3", "m4v")
    cands = []
    for ext in exts:
        pat = f"{name}*.{ext}" if name else f"*.{ext}"
        cands.extend(glob.glob(os.path.join(out_dir, pat)))
    cands = [
        p
        for p in cands
        if os.path.isfile(p)
        and not p.endswith((".part", ".ytdl", ".json"))
        and os.path.getmtime(p) >= since_ts - 5
    ]
    if not cands:
        return ""
    return max(cands, key=os.path.getmtime)


def run(job):
    # YouTube の字幕一覧 / テキスト保存 (Cookie は使わない)
    if job.get("cmd") in ("subs_list", "subs_save"):
        return send_message(transcript.handle(job))

    # ファイル操作: open=Finderで表示 / play=プレイヤーで再生 / rm=ファイル削除
    if job.get("cmd") in ("open", "play", "rm"):
        p = job.get("path") or ""
        cmd = job["cmd"]
        if cmd == "rm":
            try:
                if p and os.path.exists(p):
                    os.remove(p)
                return send_message({"status": "done", "path": p})
            except OSError as e:
                return send_message({"status": "error", "msg": str(e)})
        if p and os.path.exists(p):
            subprocess.run(["open", "-R", p] if cmd == "open" else ["open", p])
            return send_message({"status": "done", "path": p})
        return send_message({"status": "error", "msg": "ファイルが見つかりません"})

    url = job.get("url") or ""
    if not url.startswith(("http://", "https://")):
        return send_message({"status": "error", "msg": "URL が不正です"})

    ytdlp = os.environ.get("VDLC_YTDLP") or shutil.which("yt-dlp")
    if not ytdlp:
        return send_message(
            {"status": "error", "msg": "yt-dlp が見つかりません (brew install yt-dlp)"}
        )

    home = os.environ.get("HOME") or os.path.expanduser("~")
    out_dir = os.path.abspath(os.path.expanduser(job.get("dir") or "")) if job.get("dir") else os.path.join(home, "Downloads")
    os.makedirs(out_dir, exist_ok=True)
    name = sanitize_name(job.get("name") or "")
    # 主 .part は PID 別ディレクトリへ。HLS フラグ一時ファイルは出力名隣接なので、
    # 保存名そのものをロックファイルで一意化して同時DL競合を防ぐ
    tmp_dir = os.path.join(out_dir, f".vdl-tmp-{os.getpid()}")
    os.makedirs(tmp_dir, exist_ok=True)

    args = [ytdlp, "-f", os.environ.get("VDLC_FMT", "bv*+ba/b"), "--no-playlist", "-N", "8", "--remux", "mp4", "--newline", "--no-color"]
    args += ["--paths", f"temp:{tmp_dir}"]
    lock_path = None
    if job.get("generic") or not name:
        tmpl = os.path.join(out_dir, "%(title).80B.%(ext)s")
    else:
        name, lock_path = unique_name(out_dir, name)
        tmpl = os.path.join(out_dir, f"{name}.%(ext)s")
    args += ["-o", tmpl]
    if job.get("referer"):
        args += ["--referer", job["referer"]]
    if job.get("ua"):
        args += ["--user-agent", job["ua"]]
    if job.get("cookies"):
        args += ["--add-header", f"Cookie: {job['cookies']}"]
    if job.get("live"):
        args += ["--live-from-start"]

    started = time.time()
    last_pct = -1.0
    lines_tail = []
    drm_seen = False
    try:
        proc = subprocess.Popen(
            args + [url],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
        )
    except OSError as e:
        return send_message({"status": "error", "msg": f"yt-dlp 起動失敗: {e}"})

    for line in proc.stdout:
        line = line.rstrip()
        if DRM_RE.search(line):
            drm_seen = True
        m = PCT_RE.search(line)
        if m:
            pct = float(m.group(1))
            if pct - last_pct >= 1.0:  # 1% 刻みで進捗通知
                last_pct = pct
                sm = SPEED_RE.search(line)
                send_message(
                    {
                        "status": "progress",
                        "pct": round(pct, 1),
                        "speed": sm.group(1) if sm else "",
                        "msg": "",
                    }
                )
        elif re.match(r"\[(hls|dash|download)\.?[a-z]*\]", line) or line.startswith("[download]"):
            lines_tail.append(line)
            del lines_tail[:-3]
        elif line.startswith("ERROR:") or "ERROR:" in line:
            lines_tail.append(line)
            del lines_tail[:-3]

    rc = proc.wait()
    shutil.rmtree(tmp_dir, ignore_errors=True)
    if lock_path:
        try:
            os.unlink(lock_path)
        except OSError:
            pass
    if rc != 0:
        msg = " / ".join(lines_tail[-2:]) or f"yt-dlp 終了コード {rc}"
        if drm_seen:
            msg += " ※ DRM 暗号化 (FairPlay/Widevine) は復号できません"
        return send_message({"status": "error", "msg": msg[-300:]})

    path = find_output(out_dir, name if not job.get("generic") else "", started)
    send_message({"status": "done", "path": path, "msg": ""})


def main():
    job = read_message()
    if job is None:
        send_message({"status": "error", "msg": "不正なリクエスト"})
        return 1
    try:
        run(job)
    except Exception as e:  # 予期せぬ例外もエラーとして返す
        try:
            send_message({"status": "error", "msg": f"内部エラー: {e}"})
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
