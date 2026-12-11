"""Active toolbar icons: an emerald version of the app icon."""
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ICONS = ROOT / "public" / "icon"
SIZES = (16, 32, 48, 128)
SS = 8
HUE = round(152 / 360 * 255)
SAT = 0.85
VAL = 0.75


def recolor(im):
    hsv = im.convert("HSV")
    h, s, v = hsv.split()
    tile = s.point(lambda x: 255 if x > 30 else 0)
    h = Image.composite(Image.new("L", im.size, HUE), h, tile)
    s = Image.composite(s.point(lambda x: round(x * SAT)), s, tile)
    v = Image.composite(v.point(lambda x: round(x * VAL)), v, tile)
    return Image.merge("HSV", (h, s, v)).convert("RGBA")


def main():
    src = Image.open(ICONS / "128.png").convert("RGBA")
    active = recolor(src.resize((128 * SS, 128 * SS), Image.LANCZOS))
    for s in SIZES:
        active.resize((s, s), Image.LANCZOS).save(ICONS / f"active-{s}.png")
    print("active icons done")


if __name__ == "__main__":
    main()
