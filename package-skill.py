"""Package a self-contained BEam skill with the release-matched ARMv7 core."""
import argparse
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("output", type=Path)
parser.add_argument("--core", type=Path, required=True)
parser.add_argument("--upstream", type=Path, required=True)
args = parser.parse_args()

with args.core.open("rb") as binary:
    header = binary.read(20)
    if header[:6] != b"\x7fELF\x01\x01" or header[18:20] != b"(\x00":
        parser.error("The core must be a little-endian ARM32 executable")
metadata = json.loads(args.upstream.read_text())
args.output.parent.mkdir(parents=True, exist_ok=True)
with ZipFile(args.output, "w", ZIP_DEFLATED) as archive:
    for name in ("manifest.json", "icon.png", "README.md", "LICENSE", "package.json",
                 "index.html", "index.js", "engine.js", "download.js", "media.js",
                 "background.js", "web.js", "web.html", "web-client.js",
                 "vendor/mathjax/render.js", "vendor/mathjax/LICENSE"):
        archive.write(ROOT / name, name)
    for asset in sorted((ROOT / "assets").glob("*.png")):
        archive.write(asset, asset.relative_to(ROOT))
    archive.write(args.core, "anki-core")
    archive.writestr("upstream.json", json.dumps(metadata, indent=2) + "\n")
    expanded = sum(entry.file_size for entry in archive.infolist())
if args.output.stat().st_size > 32 * 1024**2 or expanded > 64 * 1024**2:
    parser.error("Skill ZIP exceeds the BEam installer size limits")
