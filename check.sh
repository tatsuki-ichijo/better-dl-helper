#!/bin/bash
# Video DL セットアップ健全性チェック (読み取りのみ。何も書き換えない)
# 使い方: ./check.sh   (インストール後の確認、他PCでの切り分けに)
fail=0
ok()   { printf '  ✅ %s\n' "$1"; }
bad()  { printf '  ❌ %s\n' "$1"; fail=1; }
warn() { printf '  ⚠️  %s\n' "$1"; }

# Chrome プロファイルを補足 (--profile で指定可)
PROF="$1"
NMH_BASE="$HOME/Library/Application Support/Google"
CANDS=("$NMH_BASE/Chrome" "$NMH_BASE/Chrome for Testing" "$NMH_BASE/Chromium" "$NMH_BASE/Google/Chrome for Testing")
if [ -n "$PROF" ]; then CANDS=("$NMH_BASE/$PROF" "${CANDS[@]}"); fi

# 拡張の固定ID (manifest.key の SHA-256 prefix から導出。key 同梱ならどこでも同じ)
EXTID=hblapmehonlhbgimedfeafiikangjeeo
SELF=$(cd "$(dirname "$0")" && pwd)

echo "== 1. コマンド"
for c in yt-dlp ffmpeg; do
  if command -v "$c" >/dev/null; then ok "$c: $(command -v "$c")"; else bad "$c が見つからない (brew install $c)"; fi
done
PY="$(brew --prefix 2>/dev/null)/bin/python3"; [ -x "$PY" ] || PY=python3
if "$PY" -V >/dev/null 2>&1; then ok "python3: $("$PY" -V 2>&1)"; else bad "python3 が見つからない"; fi

echo "== 2. リポジトリのホストファイル ($SELF)"
if [ -f "$SELF/host/vdl_host.py" ]; then ok "host/vdl_host.py"; else bad "host/vdl_host.py がない (このスクリプトはリポジトリのルートで実行)"; fi
if [ -f "$SELF/host/run.sh" ]; then ok "host/run.sh"; else warn "host/run.sh がない → install.sh 実行で生成"; fi

echo "== 3. Python 構文 (3.9 互換)"
if [ -f "$SELF/host/vdl_host.py" ]; then
  if "$PY" -c "import ast,sys; ast.parse(open(sys.argv[1]).read())" "$SELF/host/vdl_host.py" 2>/dev/null; then ok "vdl_host.py 構文OK"; else bad "vdl_host.py 構文エラー"; fi
fi

echo "== 4. ネイティブメッセージング登録"
found=0
for d in "${CANDS[@]}"; do
  j="$d/NativeMessagingHosts/com.bettervdl.json"
  [ -f "$j" ] || continue
  found=1
  echo "  JSON: $j"
  "$PY" - "$j" "$EXTID" <<'EOF'
import json, os, subprocess, sys
j, extid = sys.argv[1], sys.argv[2]
d = json.load(open(j))
p = d.get("path", "")
print("  name:", d.get("name"), "| path:", p)
ok = lambda m: print("  ✅ " + m)
bad = lambda m: print("  ❌ " + m)
if d.get("name") != "com.bettervdl": bad("name が com.bettervdl でない")
else: ok("name OK")
if os.path.isfile(p) and os.access(p, os.X_OK): ok("ホスト実行ファイル OK (実行権あり)")
elif os.path.isfile(p): bad("path はあるが実行権がない (chmod +x %s)" % p)
else: bad("path が見つからない: %s ← install.sh 実行で直るはず" % p)
origins = d.get("allowed_origins", [])
print("  allowed_origins:", ", ".join(origins))
if any(extid in o for o in origins): ok("拡張ID一致 (%s)" % extid)
else: bad("拡張IDが allowed_origins にない: %s" % extid)
if os.path.isfile(p) and os.access(p, os.X_OK):
    r = subprocess.run([p], stdin=subprocess.DEVNULL, capture_output=True, timeout=15)
    if r.returncode == 1 and len(r.stdout) > 4:
        ok("起動テストOK (空stdin→即エラー応答, exit 1) ← 正常な挙動")
    else:
        bad("起動テスト応答異常: exit=%s stdout=%s stderr=%s"
            % (r.returncode, r.stdout[:80], r.stderr[:120].decode("utf-8", "replace")))
EOF
done
[ "$found" = 1 ] || bad "com.bettervdl.json がどのChromeプロファイルにも無い → install.sh 実行"

echo "== 5. 保存先 ~/Downloads"
[ -d "$HOME/Downloads" ] && ok "~/Downloads あり" || bad "~/Downloads がない"

echo
if [ "$fail" = 0 ]; then echo "✅ すべてOK。それでも「runtime host has exited」が出る場合は Chrome 自体の再起動 (chrome://extensions で ↻) を試してください"; else echo "❌ ↑の❌を直してください (まず install.sh 再実行が効くことが多い)"; fi
exit $fail
