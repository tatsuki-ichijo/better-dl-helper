#!/usr/bin/env python3
"""Exercise the native messaging host with a locally generated HLS stream."""
import functools
import http.server
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import threading

ROOT = Path(__file__).resolve().parent


def main():
    ffmpeg, ytdlp = shutil.which('ffmpeg'), shutil.which('yt-dlp')
    if not ffmpeg or not ytdlp:
        print('ffmpeg and yt-dlp are required', file=sys.stderr)
        return 1
    with tempfile.TemporaryDirectory(prefix='vdl-test-') as tmp:
        root = Path(tmp)
        media = root / 'media'
        output = root / 'output'
        media.mkdir()
        output.mkdir()
        subprocess.run([ffmpeg, '-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
                        '-i', 'testsrc=size=160x120:rate=10', '-t', '2', '-c:v', 'libx264',
                        '-pix_fmt', 'yuv420p', '-f', 'hls', str(media / 'test.m3u8')],
                       check=True, timeout=30)
        handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(media))
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            job = {'url': f'http://127.0.0.1:{server.server_port}/test.m3u8',
                   'name': 'hosttest', 'dir': str(output)}
            payload = json.dumps(job).encode()
            env = dict(os.environ, VDLC_YTDLP=ytdlp)
            result = subprocess.run([sys.executable, str(ROOT / 'host/vdl_host.py')],
                                    input=struct.pack('<I', len(payload)) + payload,
                                    stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                    env=env, timeout=60, check=True)
            messages, offset = [], 0
            while offset < len(result.stdout):
                size = struct.unpack_from('<I', result.stdout, offset)[0]
                offset += 4
                messages.append(json.loads(result.stdout[offset:offset + size]))
                offset += size
            final = messages[-1]
            print('Final message:', final)
            assert final['status'] == 'done', final
            path = Path(final['path'])
            assert path.is_file() and path.stat().st_size > 0
            subprocess.run(['ffprobe', '-v', 'error', str(path)], check=True, timeout=10)
            print('Playable output verified:', path.stat().st_size, 'bytes')
        finally:
            server.shutdown()
            server.server_close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
