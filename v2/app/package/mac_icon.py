# Draws build/icon.png, its copy in the window (app-icon.png), icon.icns and Assets.car from build/icon.icon, the layered
# file made for Icon Composer, with Icon Composer's own renderer and Xcode's compiler. On a Mac with Xcode 26 or later:
# python3 app/package/mac_icon.py (needs Pillow), then appx.py for everything drawn from icon.png.
import hashlib
import io
import shutil
import subprocess
import tempfile
from pathlib import Path
from PIL import Image, ImageCms

V2 = Path(__file__).parents[2]
BUILD = V2.parent / 'build'
XCODE = Path(subprocess.check_output(['xcode-select', '-p'], text=True).strip()).parent
ICTOOL = XCODE / 'Applications/Icon Composer.app/Contents/Executables/ictool'


def draw(size, out):
    # A macOS icon file holds its tile at 824 of 1024, with a clear margin around it.
    tile = round(size * 824 / 1024)
    options = ['--platform', 'macOS', '--rendition', 'Default', '--width', str(tile), '--height', str(tile), '--scale', '1']
    subprocess.run([ICTOOL, BUILD / 'icon.icon', '--export-image', '--output-file', out, *options], check=True, stdout=subprocess.DEVNULL)
    # It draws in Display P3; Windows and the .ico read plain sRGB.
    drawn = Image.open(out)
    drawn = ImageCms.profileToProfile(drawn, io.BytesIO(drawn.info['icc_profile']), ImageCms.createProfile('sRGB'))
    canvas = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    canvas.alpha_composite(drawn.convert('RGBA'), ((size - tile) // 2, (size - tile) // 2))
    canvas.save(out, optimize=True)


draw(1024, BUILD / 'icon.png')
shutil.copy(BUILD / 'icon.png', V2 / 'app/renderer/public/app-icon.png')
with tempfile.TemporaryDirectory(suffix='.iconset') as iconset:
    for size in (16, 32, 128, 256, 512):
        draw(size, Path(iconset) / f'icon_{size}x{size}.png')
        draw(size * 2, Path(iconset) / f'icon_{size}x{size}@2x.png')
    subprocess.run(['iconutil', '-c', 'icns', iconset, '-o', BUILD / 'icon.icns'], check=True)
with tempfile.TemporaryDirectory() as out:
    # The app's Info.plist names the icon "Icon", which actool takes from the file's name.
    shutil.copytree(BUILD / 'icon.icon', Path(out) / 'Icon.icon')
    options = ['--app-icon', 'Icon', '--output-partial-info-plist', Path(out) / 'info.plist', '--platform', 'macosx', '--target-device', 'mac', '--minimum-deployment-target', '26.0']
    subprocess.run(['xcrun', 'actool', Path(out) / 'Icon.icon', '--compile', out, *options], check=True, stdout=subprocess.DEVNULL)
    shutil.copy(Path(out) / 'Assets.car', BUILD / 'Assets.car')
# appIcon.test.ts compares these with the files, so an edited icon can't ship with the old Assets.car.
source = hashlib.sha256()
for file in sorted(p.relative_to(BUILD / 'icon.icon').as_posix() for p in (BUILD / 'icon.icon').rglob('*') if p.is_file()):
    source.update(file.encode() + b'\n' + (BUILD / 'icon.icon' / file).read_bytes())
compiled = hashlib.sha256((BUILD / 'Assets.car').read_bytes())
(BUILD / 'Assets.car.sha256').write_text(f'{source.hexdigest()}  icon.icon\n{compiled.hexdigest()}  Assets.car\n')
