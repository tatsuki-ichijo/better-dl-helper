# Video DL (m3u8 無制限)

Video DownloadHelper の「無料枠: 詳細ダウンロードは 3 回まで、以降 2 時間に 1 回」に
抗議する、ローカル ffmpeg/yt-dlp ベースのダウンローダ。

- **Chrome 拡張 (MV3 + サイドパネル)**: ページの HLS(m3u8) / MP4 / MPD リクエストを検出。
  **サムネイルプレビュー + ホバー再生** (hls.js 内蔵) 付きパネルからワンクリック DL。
  進捗バー・完了通知つき。
- **ネイティブメッセージングホスト (Python3)**: Cookie / Referer / User-Agent を
  ブラウザから引き継いで、ローカルの `yt-dlp` + `ffmpeg` に渡す。
  回数の制限なし。保存先は `~/Downloads`。
- **CLI `vdl`**: 拡張なしでも同じエンジンを使える。
- **YouTube 字幕・文字起こし**: 開いている動画の手動字幕・自動生成字幕を言語を選んでテキスト保存。

## インストール

```bash
cd <このプロジェクトの場所>
brew install yt-dlp ffmpeg   # 未導入なら
bash install.sh
```

その後 Chrome で:

1. `chrome://extensions` を開く
2. 右上「デベロッパーモード」を ON
3. 「パッケージ化されていない拡張機能を読み込む」→ **`extension` サブフォルダ**を選択
   (プロジェクトのトップフォルダを選ぶと "Manifest file is missing" になります)
4. ツールバーの ▼ アイコンをクリック → **サイドパネル**が開く

拡張 ID は `manifest.json` の公開鍵から決まります。`install.sh` はその ID をネイティブホストに登録します。
インストール先を移動したら `install.sh` の再実行を忘れないこと
(ホスト登録が絶対パスのため)。

## 使い方

### サイドパネル

- 各行: **サムネイル**(読み込み中に HLS/MP4 バッジ)→ **行にホバーで先頭約5秒をループ再生**
  (プレビューは先頭5秒分だけ読み、初帧以降はロードを止めるので重くならない)
- **ページ遷移後もOK**: 新しいページに飛んでも、以前のページのメディア行は「◀ 前ページのメディア
  (DL・進捗は継続中)」として残ります。プレビュー(先頭5秒ループ)・行内進捗バー・DL済み状態のまま利用可能。
  クリアはヘッダの「クリア」で
- **進捗バーは各行の下**。完了で緑の **DL済み** ボタンに変わり、クリックで Finder で開く。
  「↻ 再DL」で再取得(同名は自動で `-2` 付与)。DL済み状態はパネルを開き直しても残ります
- **✔ ダウンロードしたファイル** 履歴セクション(VDH の Complete 風): ファイル名・サイトのファビコン/ドメイン・
  **▶ Play**(プレイヤーで再生)・📂(Finder)・🗑(削除)を一覧。履歴は「履歴をクリア」で消せます(ファイルは残る)
- `マスター` バッジ = 複数画質プレイリスト (yt-dlp が最良画質を自動選択)
- `LIVE` バッジ = 終わりのない配信。「配信開始から切り出し」で DVR 窓の先頭から
- 名前欄は編集可 (そのまま保存ファイル名になる)
- 下部「ページ全体を yt-dlp でダウンロード」— 検出されないサイト (YouTube 等) の逃げ道
- **パネルを閉じると進行中のダウンロードは停止します** (VDH と同じ挙動)

### YouTube の字幕・文字起こしを保存

1. YouTube の動画ページ (通常の動画 / Shorts / ライブのアーカイブ) を開き、サイドパネルを開く
2. 「YouTube 字幕・文字起こし」欄の **字幕を確認** を押す (数秒〜数十秒)
3. 言語を選んで **テキストを保存**

- 選択肢は **手動字幕** (投稿者などが用意したもの) と **自動生成字幕** (YouTube の音声認識) に分かれます。
  初期選択は 日本語の手動字幕 → 動画の言語の手動字幕 → 動画の言語の自動生成 → 日本語の自動生成 → 先頭 の順
- 保存先は `~/Downloads/タイトル [動画ID].言語.manual|auto.txt` (UTF-8)。同名があれば `-2`, `-3` …
- 中身は字幕の本文だけです (時刻なし。改行は字幕の区切りのまま)
- 字幕がない動画は「取得できる字幕・文字起こしがありません」と表示します
- **ログイン情報は使いません**: この機能は Cookie を読まず、yt-dlp にも渡しません
  (yt-dlp のユーザー設定ファイルも読み込みません)。ホストに送るのは動画 ID・言語・種類・タイトルだけです

制限:

- 非公開・メンバー限定・年齢制限など、ログインが必要な動画は取得できません
- YouTube の**自動翻訳**字幕は対象外です (手動字幕と、音声認識の原文のみ)
- 配信中・配信前のライブは字幕を取得できないことがあります
- YouTube の仕様変更・アクセス制限 (429 / ボット確認) で失敗することがあります。`brew upgrade yt-dlp` で直る場合があります
- 自動生成字幕には誤認識が含まれ、行の区切りは文の区切りと一致しません

以前の版から更新した場合は `chrome://extensions` で拡張を再読み込みしてください。
ホストは `install.sh` を実行したフォルダのものが使われるため、フォルダが変わるなら `bash install.sh` も再実行します。

プレビューについて: HLS は hls.js で再生するため、CDN が CORS ヘッダを返すサイトでのみ
動きます (失敗時は「プレビュー不可」表示。ダウンロード自体は影響なし)。

### CLI

```bash
vdl https://example.com/master.m3u8            # → ~/Downloads/master.mp4
vdl -c https://site.example/protected.m3u8     # Cookie 必要時 (Chrome から)
vdl -l -c https://live.example/stream.m3u8     # ライブを配信開始から
vdl https://vimeo.com/123456789 ビデオ名       # 一般サイト + ファイル名指定
```

`-h` でヘルプ。

## うまくいかないとき

| 症状 | 対処 |
| --- | --- |
| 「ネイティブホスト未インストール?」 | `install.sh` を再実行。`ls ~/Library/Application\ Support/Google/Chrome/NativeMessagingHosts/` に `com.bettervdl.json` があるか |
| 字幕で「ネイティブホストが古い版です」 | このフォルダで `bash install.sh` を再実行 (ホストが別フォルダの旧版を指している) |
| Manifest file is missing | 読み込むフォルダは `extension` サブフォルダ |
| 同一行/同名の連打DL | v0.2.2 で連打対策済み:保存名は自動で `-2`/`-3`、一時ファイル(.part)はプロセス別に分離。X(Twitter)の MP4 行は「1行=1フラグメント」なので、全編は HLS マスター行の DL で |
| 403 / 401 | サイトが Cookie/セッションを要求。CLI なら `-c`、拡張なら自動で渡るハズ |
| 「DRM 暗号化」エラー | FairPlay/Widevine 済み HLS は ffmpeg で復号不可。VDH 課金版でも同じ |
| X(Twitter)等で検出が多い | VDH と同じ挙動です。1投稿の音声/映像/断片が別行に出ます。マスター行の DL で十分 |
| iCloud Drive 上に置いた場合 | フォルダを「利用可能にする」(ピン留め) に。クラウド退避時 Chrome が読めないのを防げる |

## アンインストール

```bash
bash uninstall.sh
```

`chrome://extensions` からも拡張を削除してください。

## 構成

```
extension/   MV3 拡張 (manifest / background.js / sidepanel.html+js / transcript.js / vendor/hls.js / icons)
host/        ネイティブホスト (vdl_host.py + transcript.py, install.sh が run.sh を生成)
bin/vdl      CLI
install.sh   ホスト登録 + シンボリックリンク
```

## ライセンス

本プロジェクトは [MIT License](LICENSE) で公開します。`extension/vendor/hls.min.js` は hls.js 1.7.4 を含み、同梱する `extension/vendor/HLS-LICENSE.txt` に上流の著作権表示、`extension/vendor/APACHE-2.0.txt` に Apache License 2.0 の全文を収録しています。これは公式 npm パッケージ `hls.js@1.7.4` の `dist/hls.light.min.js` と SHA-256 が一致する light ビルドです。上流の full ビルドとは異なります。利用する動画の権利とサービスの利用条件を確認してください。

## 動作テスト

`python3 test_host.py` は ffmpeg でテスト映像を生成し、localhost の HLS をネイティブホスト経由でダウンロードして ffprobe で検証します。Python 3、yt-dlp、ffmpeg、ffprobe が必要です。

字幕機能のテストはネットワーク不要です (ホストは偽の yt-dlp で実行)。

```bash
python3 test_transcript.py   # 字幕の選別・テキスト化・ホストの応答・Cookie を渡さないこと
node test_transcript.js      # YouTube URL の判定・言語ラベル (Node.js が必要)
```
