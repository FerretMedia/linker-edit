"""Compares two folders of screenshots pixel for pixel: python3 compare.py <base> <new> <out>.

Prints one line per screenshot, and for each that differs writes <name>-diff.png (the new screenshot with the
differing pixels in red) and the crops of the differing area from both into <out>.
"""

import pathlib
import sys

from PIL import Image, ImageChops

base, new, out = (pathlib.Path(arg) for arg in sys.argv[1:4])
out.mkdir(parents=True, exist_ok=True)
names = sorted({p.name for p in base.glob("*.png")} | {p.name for p in new.glob("*.png")})
same = True
for name in names:
    if not (base / name).exists() or not (new / name).exists():
        print(f"{name}: only in {'new' if (new / name).exists() else 'base'}")
        same = False
        continue
    a = Image.open(base / name).convert("RGB")
    b = Image.open(new / name).convert("RGB")
    if a.size != b.size:
        print(f"{name}: sizes differ, {a.size} and {b.size}")
        same = False
        continue
    mask = ImageChops.difference(a, b).convert("L").point(lambda v: 255 if v else 0)
    box = mask.getbbox()
    if box is None:
        print(f"{name}: identical ({a.size[0]}x{a.size[1]})")
        continue
    same = False
    count = mask.histogram()[255]
    print(f"{name}: {count} of {a.size[0] * a.size[1]} pixels differ, within {box}")
    marked = b.copy()
    marked.paste((255, 0, 0), mask=mask)
    marked.save(out / f"{name[:-4]}-diff.png")
    pad = 20
    crop = (max(box[0] - pad, 0), max(box[1] - pad, 0), min(box[2] + pad, a.size[0]), min(box[3] + pad, a.size[1]))
    a.crop(crop).save(out / f"{name[:-4]}-base-crop.png")
    b.crop(crop).save(out / f"{name[:-4]}-new-crop.png")
print("all identical" if same else "some differ")
