#!/usr/bin/env bash
# Video DL インストーラ: ネイティブメッセージングホスト登録 + CLI シンボリックリンク
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NMH="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
HOST_JSON="$NMH/com.bettervdl.json"

die() { echo "インストール中止: $*" >&2; exit 1; }

PY="$(command -v python3 || true)"
YTDLP="$(command -v yt-dlp || true)"
FFMPEG="$(command -v ffmpeg || true)"

[ -n "$PY" ] || die "python3 が必要です (Xcode Command Line Tools か brew install python3)"
if [ -z "$YTDLP" ] || [ -z "$FFMPEG" ]; then
  echo "⚠ 推奨ツールが見つかりません:"
  [ -z "$YTDLP" ] && echo "  - yt-dlp (brew install yt-dlp)"
  [ -z "$FFMPEG" ] && echo "  - ffmpeg (brew install ffmpeg)"
  echo "  両方入るまで再実行してください。今すぐ終了します。"
  exit 1
fi

echo "python3 : $PY"
echo "yt-dlp  : $YTDLP"
echo "ffmpeg  : $FFMPEG"

# 拡張 ID を manifest の key から再計算
# Chrome の拡張 ID は 32 文字。
IDS="$("$PY" - "$ROOT/extension/manifest.json" <<'PY'
import base64, hashlib, json, sys
m = json.load(open(sys.argv[1]))
h = hashlib.sha256(base64.b64decode(m["key"])).hexdigest()
full = "".join(chr(97 + int(c, 16)) for c in h[:32])
print(full)
PY
)"
EXT_ID="$IDS"
[ -n "$EXT_ID" ] || die "manifest.json の key が読めません"

# ネイティブホストラッパ (Chrome からの起動は PATH が貧弱なので絶対パスを焼く)
cat > "$ROOT/host/run.sh" <<EOF
#!/bin/bash
export HOME="$HOME"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export VDLC_YTDLP="$YTDLP"
exec "$PY" "$ROOT/host/vdl_host.py"
EOF
chmod +x "$ROOT/host/run.sh" "$ROOT/bin/vdl"

# ネイティブメッセージングホスト登録
mkdir -p "$NMH"
cat > "$HOST_JSON" <<EOF
{
  "name": "com.bettervdl",
  "path": "$ROOT/host/run.sh",
  "description": "Video DL — ローカル yt-dlp/ffmpeg ダウンローダ",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXT_ID/"]
}
EOF
echo "ホスト登録: $HOST_JSON"

# CLI を PATH に
BIN_LINK=""
if [ -d /usr/local/bin ] && [ -w /usr/local/bin ]; then
  ln -sf "$ROOT/bin/vdl" /usr/local/bin/vdl
  BIN_LINK="/usr/local/bin/vdl"
else
  mkdir -p "$HOME/bin"
  ln -sf "$ROOT/bin/vdl" "$HOME/bin/vdl"
  BIN_LINK="$HOME/bin/vdl"
  case ":$PATH:" in
    *":$HOME/bin:"*) ;;
    *) echo "⚠ ~/bin が PATH にありません。~/.zprofile 等に 'export PATH=\"\$HOME/bin:\$PATH\"'" ;;
  esac
fi

cat <<EOF

✅ インストール完了

拡張 ID (固定): $EXT_ID

次の操作:
  1. Chrome で chrome://extensions を開く
  2.右上「モード切り替え」→ デベロッパーモード ON
  3.「パッケージ化されていない拡張機能を読み込む」→ 次を選択:
     $ROOT/extension
  4. ツールバーの ▼ アイコンをクリック → 動画ページで検出リストから DL

CLI 例:
  vdl https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8 テスト動画
EOF
