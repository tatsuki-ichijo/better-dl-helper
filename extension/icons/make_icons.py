#!/usr/bin/env python3
"""16x16 ピクセルアートを 2/3/8 倍して icon16/32/48/128.png を生成 (PIL 不要)。"""
import os
import zlib

# 16x16 ピクセルアート ('.'=透明 '#'=白 'o'=オレンジ)
MAP = [
    "..oooooooooooo..",
    ".oooooooooooooo.",
    "oooooo####oooooo",
    "oooooo####oooooo",
    "oooooo####oooooo",
    "oooooo####oooooo",
    "oooooo####oooooo",
    "oooooo####oooooo",
    "oooooo####oooooo",
    "ooooo######ooooo",
    "oooo########oooo",
    "ooo##########ooo",
    "oooooooooooooooo",
    "ooo##########ooo",
    "ooo##########ooo",
    "..oooooooooooo..",
]
BG = (240, 86, 45, 255)     # Video DownloadHelper にオマージュのオレンジ
FG = (255, 255, 255, 255)


def scale_pixel_map(n=16, factor=1):
    px = []
    for y in range(n):
        row = []
        for x in range(n):
            c = MAP[y][x]
            row.append(None if c == "." else (FG if c == "#" else BG))
        px.append(row)
    return px


def make_png(size_px, pixel_rows):
    raw = bytearray()
    n = len(pixel_rows)
    f = size_px // n
    for y in range(n):
        for fy in range(f):
            raw.append(0)  # filter: none
            for x in range(n):
                for fx in range(f):
                    c = pixel_rows[y][x]
                    if c is None:
                        raw += bytes(4)
                    else:
                        raw += bytes(c)
    def chunk(tag, data):
        body = tag + data
        return (
            len(data).to_bytes(4, "big")
            + body
            + zlib.crc32(body).to_bytes(4, "big")
        )
    ihdr = (
        size_px.to_bytes(4, "big")
        + size_px.to_bytes(4, "big")
        + bytes([8, 6, 0, 0, 0])
    )
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + chunk(b"IEND", b"")
    )


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    rows = scale_pixel_map()
    for size in (16, 32, 48, 128):
        path = os.path.join(here, f"icon{size}.png")
        with open(path, "wb") as fh:
            fh.write(make_png(size, rows))
        print(path)


if __name__ == "__main__":
    main()
