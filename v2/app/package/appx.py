# Draws everything that comes from build/icon.png: the Store package's logos in appx/, the .exe's build/icon.ico, the
# browser extension's icons, the dashboard's tab icon, and build/icon-small.png with its copy in the window (app-icon.png):
# python3 app/package/appx.py (needs Pillow).
# Tiles hold the icon at two thirds of their height, as Windows' tile guidance asks; the small logos hold it whole.
# Up to 48 px the tile has a thin light edge, or it is lost on a dark background.
import shutil
from pathlib import Path
from PIL import Image, ImageChops

PKG = Path(__file__).parent
BUILD = PKG.parents[2] / 'build'
ICON = Image.open(BUILD / 'icon.png').convert('RGBA')
OUT = PKG / 'appx'
SMALL = 48


def drawn(size, edge):
    if not edge:
        return ICON.resize((size, size), Image.LANCZOS)
    full = ICON.width
    tile = ICON.getchannel('A')
    # Never thinner than a pixel. The tile fills 824 of icon.png's 1024.
    inside = round(full * (1 - 2 * max(full / size, 30) / 824))
    cut = Image.new('L', (full, full))
    cut.paste(tile.resize((inside, inside), Image.LANCZOS), ((full - inside) // 2, (full - inside) // 2))
    line = Image.new('RGBA', (full, full), '#7FB6F5')
    line.putalpha(ImageChops.subtract(tile, cut).point(lambda a: round(a * 0.8)))
    return Image.alpha_composite(ICON, line).resize((size, size), Image.LANCZOS)


def draw(name, w, h, fill):
    canvas = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    side = round(h * fill)
    canvas.alpha_composite(drawn(side, side <= SMALL), ((w - side) // 2, (h - side) // 2))
    canvas.save(OUT / name, optimize=True)


for old in OUT.glob('*.png'):
    old.unlink()
for scale in (100, 200, 400):
    k = scale / 100
    draw(f'StoreLogo.scale-{scale}.png', round(50 * k), round(50 * k), 1)
    draw(f'Square44x44Logo.scale-{scale}.png', round(44 * k), round(44 * k), 1)
    draw(f'Square150x150Logo.scale-{scale}.png', round(150 * k), round(150 * k), 2 / 3)
    draw(f'Wide310x150Logo.scale-{scale}.png', round(310 * k), round(150 * k), 2 / 3)
# The taskbar and Start list pick these by pixel size; unplated ones sit on no tile color.
for size in (16, 24, 32, 48, 256):
    draw(f'Square44x44Logo.targetsize-{size}.png', size, size, 1)
    draw(f'Square44x44Logo.targetsize-{size}_altform-unplated.png', size, size, 1)
# Chromium reads an app's icon at 32 px, where it can't decode a PNG and falls back to Windows' generic one.
ico = [drawn(s, s <= SMALL) for s in (256, 64, 48, 40, 32, 24, 20, 16)]
ico[0].save(BUILD / 'icon.ico', sizes=[i.size for i in ico], append_images=ico[1:], bitmap_format='bmp')
for size in (16, 32, 48, 128):
    drawn(size, size <= SMALL).save(PKG.parents[1] / f'browser/extension/icons/icon-{size}.png', optimize=True)
tab = [drawn(s, True) for s in (48, 32, 16)]
tab[0].save(PKG.parents[1] / 'web/app/favicon.ico', sizes=[i.size for i in tab], append_images=tab[1:])
# The window shows it at 24 and 36 points and the Windows tray at 16, on screens of up to three pixels a point.
drawn(3 * SMALL, True).save(BUILD / 'icon-small.png', optimize=True)
shutil.copy(BUILD / 'icon-small.png', PKG.parent / 'renderer/public/app-icon.png')
