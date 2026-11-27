#!/usr/bin/env python3
"""Generate the PWA icons (a green eighth note on black) for Our Music.

Draws the note with PIL primitives so no external SVG rasterizer is
needed. Produces:
    docs/icon-192.png
    docs/icon-512.png
    docs/icon-512-maskable.png   (same art, bigger safe margin)
"""
from PIL import Image, ImageDraw

GREEN = (29, 185, 84, 255)      # #1db954
GREEN_HI = (30, 215, 96, 255)   # #1ed760


def draw_note(draw, cx, cy, scale):
    """Eighth note centred at (cx, cy); `scale` = head radius unit."""
    # note head (slightly slanted ellipse)
    hw, hh = scale * 1.15, scale * 0.88
    draw.ellipse([cx - hw, cy - hh, cx + hw, cy + hh], fill=GREEN_HI)

    # stem: from the head's right edge up
    stem_w = scale * 0.34
    stem_top = cy - scale * 5.2
    draw.rounded_rectangle(
        [cx + hw - stem_w * 0.55, stem_top, cx + hw + stem_w * 0.45, cy + hh * 0.4],
        radius=stem_w / 2, fill=GREEN_HI)

    # flag: a curved pennant from the stem top to the right
    x0 = cx + hw + stem_w * 0.45
    y0 = stem_top
    flag_len = scale * 3.1
    flag_drop = scale * 3.3
    pts = [
        (x0, y0),
        (x0 + flag_len * 0.85, y0 + flag_drop * 0.45),
        (x0 + flag_len, y0 + flag_drop * 0.85),
        (x0 + flag_len * 0.72, y0 + flag_drop * 0.8),
        (x0 + flag_len * 0.55, y0 + flag_drop * 0.4),
        (x0, y0 + flag_drop * 0.35),
    ]
    draw.polygon(pts, fill=GREEN_HI)


def make(size, maskable=False):
    img = Image.new('RGBA', (size, size), (0, 0, 0, 255))
    draw = ImageDraw.Draw(img)
    # subtle radial glow
    glow = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    for r in range(size // 2, 0, -2):
        alpha = int(38 * (1 - r / (size / 2)))
        gd.ellipse([size / 2 - r, size / 2 - r, size / 2 + r, size / 2 + r],
                   fill=(29, 185, 84, max(0, alpha)))
    img = Image.alpha_composite(img, glow)
    draw = ImageDraw.Draw(img)

    # note scale: smaller + higher margin for the maskable variant
    if maskable:
        scale = size * 0.085
        draw_note(draw, size * 0.44, size * 0.62, scale)
    else:
        scale = size * 0.105
        draw_note(draw, size * 0.46, size * 0.64, scale)
    return img


if __name__ == '__main__':
    import os
    out = os.path.join(os.path.dirname(__file__), '..', 'download', 'musicplayer-site', 'docs')
    out = os.path.abspath(out)
    make(192).save(os.path.join(out, 'icon-192.png'))
    make(512).save(os.path.join(out, 'icon-512.png'))
    make(512, maskable=True).save(os.path.join(out, 'icon-512-maskable.png'))
    print('icons written to', out)
