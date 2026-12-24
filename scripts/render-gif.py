#!/usr/bin/env python3
"""Render demo/transcript.txt (real captured CLI output) as a terminal GIF.

Lines appear one by one in a scrolling window; verdict lines are colored.
The transcript is the source of truth - this script only draws it.
"""
import os
import textwrap

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
W, VIEW, LINE_H, PAD = 1000, 26, 19, 18
H = PAD * 2 + VIEW * LINE_H + 26
BG = (16, 14, 24)
BAR = (28, 24, 42)
FG = (228, 226, 238)
DIM = (150, 148, 170)
GREEN = (126, 224, 150)
AMBER = (245, 183, 90)
RED = (246, 118, 118)
CYAN = (132, 200, 238)

font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", 13)
bold = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf", 13)

raw = open(os.path.join(ROOT, "demo", "transcript.txt")).read().splitlines()
lines = []
for line in raw:
    if len(line) <= 108:
        lines.append(line)
    else:
        lines.extend(
            textwrap.wrap(line, width=108, subsequent_indent="    ", break_on_hyphens=False)
        )


def color(line):
    if line.startswith("$"):
        return CYAN
    if line.startswith("#"):
        return DIM
    if "[GONE]" in line or "overall: GONE" in line:
        return RED
    if "[SUNSETTING]" in line or "overall: SUNSETTING" in line:
        return AMBER
    if "[OK]" in line or "overall: OK" in line:
        return GREEN
    if line.startswith("exit code: 1"):
        return RED
    if line.startswith("exit code: 0"):
        return GREEN
    return FG


def frame(upto):
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W, 26], fill=BAR)
    for i, c in enumerate([(246, 118, 118), (245, 183, 90), (126, 224, 150)]):
        d.ellipse([PAD + i * 20, 8, PAD + i * 20 + 10, 18], fill=c)
    d.text((PAD + 72, 6), "sunsetprobe - recorded demo", font=font, fill=DIM)
    visible = lines[max(0, upto - VIEW):upto]
    y = 26 + PAD
    for line in visible:
        f = bold if line.startswith(("$", "[")) else font
        d.text((PAD, y), line, font=f, fill=color(line))
        y += LINE_H
    return img


frames, durations = [], []
for i in range(1, len(lines) + 1):
    frames.append(frame(i))
    line = lines[i - 1]
    if line.startswith("$"):
        durations.append(1100)
    elif line == "":
        durations.append(180)
    elif line.startswith("exit code"):
        durations.append(1400)
    else:
        durations.append(520)
# Hold the final frame so the last verdict can be read.
durations[-1] += 2600

out = os.path.join(ROOT, "demo", "sunsetprobe-demo.gif")
frames[0].save(
    out, save_all=True, append_images=frames[1:], duration=durations, loop=0
)
total = sum(durations) / 1000
print(f"wrote {out}: {len(frames)} frames, {total:.1f}s, {os.path.getsize(out)} bytes")
