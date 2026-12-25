#!/usr/bin/env python3
"""Generate Merel app icons as PNGs without third-party libraries."""

import math
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "public"


def chunk(tag: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


def write_png(path: Path, size: int, pixel) -> None:
    raw = bytearray()
    for y in range(size):
        raw.append(0)
        for x in range(size):
            raw.extend(pixel(x, y, size))
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b"")
    path.write_bytes(png)


def lerp(a, b, t):
    return int(a + (b - a) * t)


def heart(nx, ny):
    # Classic heart implicit curve, centered a little above middle.
    x = (nx - 0.50) * 2.35
    y = (0.46 - ny) * 2.35
    return (x * x + y * y - 1) ** 3 - x * x * y * y * y <= 0


def pixel(x, y, size):
    nx = (x + 0.5) / size
    ny = (y + 0.5) / size
    # Soft rounded square mask.
    r = 0.22
    dx = min(nx, 1 - nx)
    dy = min(ny, 1 - ny)
    inside = True
    if dx < r and dy < r:
        inside = (r - dx) ** 2 + (r - dy) ** 2 <= r * r
    if not inside:
        return (0, 0, 0, 0)

    t = ny
    bg = (
        lerp(92, 42, t),
        lerp(36, 18, t),
        lerp(58, 32, t),
        255,
    )
    # Warm glow behind the heart.
    gx, gy = nx - 0.5, ny - 0.46
    glow = max(0.0, 1.0 - math.sqrt(gx * gx + gy * gy) / 0.42)
    bg = (
        min(255, bg[0] + int(70 * glow)),
        min(255, bg[1] + int(28 * glow)),
        min(255, bg[2] + int(36 * glow)),
        255,
    )
    if heart(nx, ny):
        return (244, 196, 204, 255)
    return bg


def main():
    icons = OUT / "icons"
    icons.mkdir(parents=True, exist_ok=True)
    for size, name in (
        (180, OUT / "apple-touch-icon.png"),
        (192, icons / "icon-192.png"),
        (512, icons / "icon-512.png"),
        (32, icons / "favicon-32.png"),
    ):
        write_png(name, size, pixel)
        print(name, name.stat().st_size)


if __name__ == "__main__":
    main()
