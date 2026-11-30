"""Regenerate assets/Docnimble.icns (needs Pillow and macOS iconutil): a page of text whose left half is its LaTeX."""
from PIL import Image, ImageDraw, ImageFilter
import os, subprocess, shutil
S = 1024
def lerp(a, b, t): return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))
grad = Image.new("RGB", (S, S))
gd = ImageDraw.Draw(grad)
for y in range(S):
    gd.line([(0, y), (S, y)], fill=lerp((64, 130, 240), (26, 62, 150), y / S))
mask = Image.new("L", (S, S), 0); ImageDraw.Draw(mask).rounded_rectangle((60, 60, S - 60, S - 60), 230, fill=255)
im = Image.new("RGBA", (S, S), (0, 0, 0, 0)); im.paste(grad, (0, 0), mask)
# the page, with a soft shadow
page = (250, 190, S - 250, S - 170)
sh = Image.new("RGBA", (S, S), (0, 0, 0, 0))
ImageDraw.Draw(sh).rounded_rectangle(page, 30, fill=(0, 0, 0, 130))
im = Image.alpha_composite(im, sh.filter(ImageFilter.GaussianBlur(26)).transform((S, S), Image.AFFINE, (1, 0, 0, 0, 1, -18)))
d = ImageDraw.Draw(im)
d.rounded_rectangle(page, 30, fill=(251, 251, 253, 255))
mid = S // 2
# left half: the source, in code colours with a backslash; right half: the typeset text
d.rectangle((page[0] + 30, page[1] + 30, mid - 12, page[3] - 30), fill=(238, 241, 248, 255))
d.line((page[0] + 62, page[1] + 60, page[0] + 102, page[1] + 120), fill=(40, 90, 200, 255), width=16)   # \
for i, (w, c) in enumerate([(150, (40, 90, 200)), (110, (150, 60, 170)), (170, (90, 96, 110)), (120, (40, 90, 200)),
                            (160, (90, 96, 110)), (90, (30, 130, 80)), (150, (90, 96, 110))]):
    y = page[1] + 160 + i * 62
    d.rounded_rectangle((page[0] + 60, y, page[0] + 60 + w, y + 22), 11, fill=c + (255,))
d.rounded_rectangle((mid + 22, page[1] + 60, page[2] - 50, page[1] + 104), 18, fill=(28, 30, 44, 255))       # a heading
for i, w in enumerate([200, 190, 205, 150, 200, 180, 120]):
    y = page[1] + 160 + i * 62
    d.rounded_rectangle((mid + 22, y, mid + 22 + w, y + 22), 11, fill=(196, 199, 212, 255))
# the caret, in the page's accent
d.rounded_rectangle((mid + 22 + 152, page[1] + 160 + 3 * 62 - 14, mid + 22 + 164, page[1] + 160 + 3 * 62 + 36), 5, fill=(47, 111, 222, 255))
here = os.path.dirname(os.path.abspath(__file__))
ic = os.path.join(here, "docnimble.iconset"); shutil.rmtree(ic, ignore_errors=True); os.makedirs(ic)
for sz in (16, 32, 64, 128, 256, 512):
    im.resize((sz, sz), Image.LANCZOS).save(f"{ic}/icon_{sz}x{sz}.png"); im.resize((sz * 2, sz * 2), Image.LANCZOS).save(f"{ic}/icon_{sz}x{sz}@2x.png")
subprocess.run(["iconutil", "-c", "icns", ic, "-o", os.path.join(here, "..", "assets", "Docnimble.icns")], check=True)

shutil.rmtree(ic)
