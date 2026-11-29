#!/usr/bin/env python3
"""YouTube transcript tests. No network: the native host runs against a fake yt-dlp."""
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / 'host'))
import transcript  # noqa: E402

VIDEO_ID = 'abcdefghijk'


def fmt(name, query='lang=xx', ext='json3'):
    return {'ext': ext, 'name': name, 'url': f'https://www.youtube.com/api/timedtext?{query}'}


INFO = {
    'title': 'テスト動画: a/b',
    'language': 'ja',
    'live_status': 'not_live',
    'subtitles': {'en': [fmt('English')], 'live_chat': [fmt('chat', ext='json')]},
    'automatic_captions': {
        'ja-orig': [fmt('Japanese (Original)', 'kind=asr&lang=ja')],
        'ja': [fmt('Japanese', 'kind=asr&lang=ja')],
        'fr': [fmt('French', 'kind=asr&lang=ja&tlang=fr')],
        'en': [{'ext': 'vtt', 'url': 'https://manifest.googlevideo.com/x'}],
    },
}
SUBS = {'events': [
    {'tStartMs': 0, 'id': 1},
    {'segs': [{'utf8': 'こんにちは'}, {'utf8': '、世界'}]},
    {'aAppend': 1, 'segs': [{'utf8': '\n'}]},
    {'segs': [{'utf8': '二行の\n字幕​'}]},
    {'segs': [{'utf8': '二行の'}]},
]}
TEXT = 'こんにちは、世界\n二行の\n字幕\n二行の\n'

FAKE = '''#!{python}
import json, os, sys
args = sys.argv[1:]
with open(os.environ['FAKE_LOG'], 'a') as log:
    log.write(json.dumps(args) + '\\n')
if os.environ.get('FAKE_FAIL'):
    print(os.environ['FAKE_FAIL'], file=sys.stderr)
    sys.exit(1)
if os.environ.get('FAKE_WARN'):
    print(os.environ['FAKE_WARN'], file=sys.stderr)
if '-J' in args:
    print({info!r})
elif not os.environ.get('FAKE_NOSUB'):
    lang = args[args.index('--sub-langs') + 1].replace(chr(92), '')
    out = args[args.index('-o') + 1].replace('%(ext)s', lang + '.json3')
    with open(out, 'w', encoding='utf-8') as fh:
        fh.write({subs!r})
'''


class Parsing(unittest.TestCase):
    def test_tracks_skip_translations_chat_and_duplicates(self):
        self.assertEqual(
            [(t['kind'], t['lang']) for t in transcript.list_tracks(INFO)],
            [('manual', 'en'), ('auto', 'ja-orig')])

    def test_no_subtitles(self):
        self.assertEqual(transcript.list_tracks({'subtitles': {}, 'automatic_captions': None}), [])

    def test_default_prefers_video_language_over_foreign_manual(self):
        tracks = transcript.list_tracks(INFO)
        self.assertEqual(transcript.default_index(tracks, 'ja'), 1)
        self.assertEqual(transcript.default_index(tracks, 'en-US'), 0)
        self.assertEqual(transcript.default_index(tracks + [{'kind': 'manual', 'lang': 'ja'}], 'en'), 2)
        self.assertEqual(transcript.default_index([], None), 0)

    def test_json3_to_text(self):
        self.assertEqual(transcript.json3_to_text(SUBS), TEXT)
        self.assertEqual(transcript.json3_to_text({}), '')

    def test_safe_title_fits_filename_limit(self):
        long = transcript.safe_title('あ' * 200)
        self.assertLessEqual(len(long.encode()), transcript.TITLE_MAX_BYTES)
        self.assertEqual(transcript.safe_title('../..\x00/etc'), 'etc')
        self.assertEqual(transcript.safe_title(''), 'YouTube')

    def test_errors_are_explained_without_urls(self):
        cases = {
            'ERROR: [youtube] x: Sign in to confirm you’re not a bot': 'ボット確認',
            'ERROR: [youtube] x: Private video. Sign in': 'ログインが必要',
            'ERROR: [youtube] x: This video is unavailable': '利用できません',
            'ERROR: Unable to download video subtitles: HTTP Error 429': '429',
        }
        for stderr, expected in cases.items():
            self.assertIn(expected, transcript.explain(stderr))
        msg = transcript.explain('ERROR: boom https://example.com/?signature=SECRET')
        self.assertNotIn('SECRET', msg)


class NativeHost(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix='vdl-subs-test-')
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.output = self.root / 'output'
        self.log = self.root / 'args.log'
        fake = self.root / 'yt-dlp'
        fake.write_text(FAKE.format(python=sys.executable, info=json.dumps(INFO),
                                    subs=json.dumps(SUBS)), encoding='utf-8')
        fake.chmod(0o755)
        self.env = dict(os.environ, VDLC_YTDLP=str(fake), FAKE_LOG=str(self.log))

    def ask(self, job, **env):
        payload = json.dumps(job).encode()
        result = subprocess.run([sys.executable, str(ROOT / 'host/vdl_host.py')],
                                input=struct.pack('<I', len(payload)) + payload,
                                capture_output=True, env=dict(self.env, **env), timeout=30, check=True)
        size = struct.unpack_from('<I', result.stdout)[0]
        self.assertEqual(len(result.stdout), size + 4, 'exactly one reply')
        return json.loads(result.stdout[4:])

    def calls(self):
        return [json.loads(x) for x in self.log.read_text().splitlines()] if self.log.exists() else []

    def save(self, **extra):
        job = {'cmd': 'subs_save', 'videoId': VIDEO_ID, 'lang': 'ja-orig', 'kind': 'auto',
               'title': INFO['title'], 'dir': str(self.output)}
        return self.ask(dict(job, **extra.pop('job', {})), **extra)

    def test_list(self):
        res = self.ask({'cmd': 'subs_list', 'videoId': VIDEO_ID})
        self.assertEqual(res['status'], 'done', res)
        self.assertEqual(len(res['tracks']), 2)
        self.assertEqual(res['default'], 1)
        self.assertFalse(res['partial'])
        res = self.ask({'cmd': 'subs_list', 'videoId': VIDEO_ID},
                       FAKE_WARN='WARNING: Some subtitles require a PO Token')
        self.assertTrue(res['partial'])

    def test_save_never_overwrites(self):
        first, second = self.save(), self.save()
        self.assertEqual(first['status'], 'done', first)
        self.assertEqual(Path(first['path']).name, f'テスト動画 a b [{VIDEO_ID}].ja-orig.auto.txt')
        self.assertEqual(Path(second['path']).name, f'テスト動画 a b [{VIDEO_ID}].ja-orig.auto-2.txt')
        self.assertEqual(Path(first['path']).read_text(encoding='utf-8'), TEXT)
        self.assertEqual(len(list(self.output.iterdir())), 2)

    def test_no_credentials_or_user_config_reach_ytdlp(self):
        self.ask({'cmd': 'subs_list', 'videoId': VIDEO_ID, 'cookies': 'SID=SECRET'})
        self.save(job={'cookies': 'SID=SECRET', 'kind': 'manual', 'lang': 'en'})
        calls = self.calls()
        self.assertEqual(len(calls), 2)
        for args in calls:
            self.assertIn('--ignore-config', args)
            self.assertNotIn('SECRET', ' '.join(args))
            self.assertFalse([a for a in args if 'cookie' in a.lower() or a == '--add-header'])
            self.assertEqual(args[-1], f'https://www.youtube.com/watch?v={VIDEO_ID}')
        self.assertIn('--write-subs', calls[1])
        self.assertNotIn('--write-auto-subs', calls[1])

    def test_invalid_input_never_runs_ytdlp(self):
        for job in ({'videoId': '--exec=x'}, {'videoId': VIDEO_ID + 'x'}, {}):
            self.assertEqual(self.ask(dict(job, cmd='subs_list'))['status'], 'error')
        for extra in ({'lang': '../x'}, {'lang': '-all'}, {'lang': '.*'}, {'kind': 'other'}):
            self.assertEqual(self.save(job=extra)['status'], 'error')
        self.assertEqual(self.calls(), [])

    def test_failures_are_reported(self):
        res = self.save(FAKE_NOSUB='1')
        self.assertIn('見つかりません', res['msg'])
        res = self.ask({'cmd': 'subs_list', 'videoId': VIDEO_ID},
                       FAKE_FAIL='ERROR: [youtube] x: Private video')
        self.assertEqual(res['status'], 'error')
        self.assertIn('ログインが必要', res['msg'])
        self.assertFalse(self.output.exists())


if __name__ == '__main__':
    unittest.main()
