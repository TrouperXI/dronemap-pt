"""Gera public/icon-192.png e icon-512.png (sem dependências). Uso: python scripts/make_icons.py"""
import math, struct, zlib, os

BG = (15, 76, 129); FG = (255, 255, 255)
SW = 0.9  # meia-espessura do traço (espaço 24x24)
SCALE = 0.62  # glifo dentro da zona segura dos ícones "maskable"

def seg_dist(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    t = max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - ax - t * dx, py - ay - t * dy)

def inside(u, v):
    for cx, cy in ((5, 5), (19, 5), (5, 19), (19, 19)):
        if abs(math.hypot(u - cx, v - cy) - 2.5) <= SW: return True
    qx, qy = abs(u - 12) - 2.5, abs(v - 12) - 2.5          # contorno do quadrado central
    sd = math.hypot(max(qx, 0), max(qy, 0)) + min(max(qx, qy), 0)
    if abs(sd) <= SW: return True
    for ax, ay, bx, by in ((7, 7, 10.5, 10.5), (17, 7, 13.5, 10.5), (7, 17, 10.5, 13.5), (17, 17, 13.5, 13.5)):
        if seg_dist(u, v, ax, ay, bx, by) <= SW: return True
    return False

def render(size, ss=2):
    rows = []
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            hit = 0
            for sy in range(ss):
                for sx in range(ss):
                    u = ((x + (sx + .5) / ss) / size * 24 - 12) / SCALE + 12
                    v = ((y + (sy + .5) / ss) / size * 24 - 12) / SCALE + 12
                    hit += inside(u, v)
            a = hit / (ss * ss)
            row += bytes(round(BG[i] + (FG[i] - BG[i]) * a) for i in range(3))
        rows.append(bytes(row))
    raw = b''.join(rows)
    def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public')
for n in (192, 512):
    open(os.path.join(out, f'icon-{n}.png'), 'wb').write(render(n))
    print('icon', n)
