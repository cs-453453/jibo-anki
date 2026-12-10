"""Build a BEacon skill ZIP, optionally containing local pairing settings."""
import argparse
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("output", type=Path)
parser.add_argument("--config", type=Path)
args = parser.parse_args()

if args.config:
    config = json.loads(args.config.read_text())
    if (not isinstance(config, dict) or not isinstance(config.get("host"), str)
            or not config["host"] or type(config.get("port")) is not int
            or not 1 <= config["port"] <= 65535 or not isinstance(config.get("token"), str)
            or len(config["token"]) < 24 or config["token"] == "replace-with-your-pairing-token"):
        parser.error("Provide a real host, numeric port and pairing token.")
args.output.parent.mkdir(parents=True, exist_ok=True)
if args.config:
    args.output.touch(mode=0o600, exist_ok=False)
with ZipFile(args.output, "w", ZIP_DEFLATED) as archive:
    for name in ("manifest.json", "icon.png", "README.md", "package.json", "index.html", "index.js", "config.example.json"):
        archive.write(ROOT / name, name)
    for asset in sorted((ROOT / "assets").glob("*.png")):
        archive.write(asset, asset.relative_to(ROOT))
    if args.config:
        archive.writestr("config.json", json.dumps(config))
