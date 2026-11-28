#!/usr/bin/env bash
# Video DL アンインストール: ホスト登録と CLI シンボリックリンクを削除 (拡張自体は chrome://extensions で削除)
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
rm -f "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.bettervdl.json"
for c in /usr/local/bin/vdl "$HOME/bin/vdl"; do
  [ -L "$c" ] && [ "$(readlink "$c")" = "$ROOT/bin/vdl" ] && rm -f "$c" && echo "削除: $c"
done
echo "完了: chrome://extensions から 'Video DL (m3u8 無制限)' を削除してください"
