#!/usr/bin/env python3
"""Shrink the traced Odin mark for use at nav size.

    usage: scripts/simplify-mark.py IN.svg OUT.svg [epsilon]

The source is an auto-trace: pure M/L/Z polygons stepping one unit at a time
through a 1122-wide viewBox, which is ~9,400 segments for something that renders
at 26px. Ramer-Douglas-Peucker at the default epsilon drops the points no one
can see — 2.5 units is 0.06px at nav size — and the three near-identical
gradient stops collapse to one flat fill.

Re-run it if the artwork changes; don't hand-edit the output.
"""
import re
import sys


def rdp(pts, eps):
    if len(pts) < 3:
        return pts
    (x1, y1), (x2, y2) = pts[0], pts[-1]
    dx, dy = x2 - x1, y2 - y1
    norm = (dx * dx + dy * dy) ** 0.5
    worst, at = 0.0, 0
    for i, (x, y) in enumerate(pts[1:-1], 1):
        # distance to the chord, or to the endpoint when the chord is a point
        d = (abs(dy * x - dx * y + x2 * y1 - y2 * x1) / norm if norm
             else ((x - x1) ** 2 + (y - y1) ** 2) ** 0.5)
        if d > worst:
            worst, at = d, i
    if worst <= eps:
        return [pts[0], pts[-1]]
    return rdp(pts[:at + 1], eps)[:-1] + rdp(pts[at:], eps)


def simplify(d, eps):
    out = []
    for sub in d.split('M')[1:]:
        closed = 'Z' in sub
        nums = [float(n) for n in re.findall(r'-?[\d.]+', sub)]
        pts = list(zip(nums[::2], nums[1::2]))
        # a closed ring has no natural endpoints, so RDP is run on the ring with
        # its first point pinned; good enough at this scale and keeps it simple
        pts = rdp(pts, eps)
        if len(pts) < 3:
            continue
        body = ' '.join(f'{x:g} {y:g}' for x, y in pts[1:])
        out.append(f'M{pts[0][0]:g} {pts[0][1]:g}L{body}' + ('Z' if closed else ''))
    return ''.join(out)


def main():
    src, dst = sys.argv[1], sys.argv[2]
    eps = float(sys.argv[3]) if len(sys.argv) > 3 else 2.5
    svg = open(src).read()

    before = len(svg)
    svg = re.sub(r'<defs>.*?</defs>', '', svg, flags=re.S)
    svg = svg.replace('url(#ghostBlue)', '#7ca0fc')  # midpoint of the old stops
    svg = re.sub(r'd="([^"]*)"', lambda m: f'd="{simplify(m.group(1), eps)}"', svg)
    svg = re.sub(r'>\s+<', '><', svg).strip()

    open(dst, 'w').write(svg + '\n')
    segs = svg.count('L') + svg.count(' ')
    print(f'{before:,} -> {len(svg):,} bytes  ({len(svg) / before:.0%})  eps={eps}, '
          f'{svg.count("L"):,} L-commands left')


if __name__ == '__main__':
    sys.setrecursionlimit(20000)
    main()
