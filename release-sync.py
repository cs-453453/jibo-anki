"""Check published Anki releases, verify their core, and publish Jibo bundles."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

UPSTREAM = "ankitects/anki"
START = "2026-12-10T00:00:00Z"
ROOT = Path(__file__).resolve().parent
BUILD_ENV = {key: value for key, value in os.environ.items() if key != "GH_TOKEN"}


def gh(*args):
    return subprocess.check_output(["gh", *args], text=True)


def api(route):
    return json.loads(gh("api", route))


def releases(repo):
    pages = json.loads(gh("api", "--paginate", "--slurp", f"repos/{repo}/releases?per_page=100"))
    return [release for page in pages for release in page]


def build_and_publish(release, existing, directory):
    tag = release["tag_name"]
    # Anki tags such as 26.11, 25.09.2 and 26.05rc1 map to the exact PyPI core.
    if not re.fullmatch(r"v?[0-9][0-9A-Za-z.]{0,63}(?:-[0-9A-Za-z.]+)?", tag):
        raise ValueError(f"Unsupported upstream version format: {tag!r}")
    version = tag.removeprefix("v")
    commit = api(f"repos/{UPSTREAM}/commits/{tag}")["sha"]
    target = f"anki-{tag}"
    folder = directory / target
    folder.mkdir()
    python = folder / "venv/bin/python"
    subprocess.run([sys.executable, "-m", "venv", folder / "venv"], check=True, env=BUILD_ENV)
    subprocess.run([python, "-m", "pip", "install", "--disable-pip-version-check", f"anki=={version}"],
                   check=True, env=BUILD_ENV)
    build_hash = subprocess.check_output([python, "-c", "from anki.buildinfo import buildhash; print(buildhash)"],
                                         text=True, env=BUILD_ENV).strip()
    if not re.fullmatch(r"[a-f0-9]{7,40}", build_hash) or not commit.startswith(build_hash):
        raise ValueError(f"PyPI build {build_hash!r} does not match release commit {commit}")
    subprocess.run([python, ROOT / "smoke.py"], check=True, env=BUILD_ENV)
    skill = folder / "jibo-anki-skill.zip"
    subprocess.run([sys.executable, ROOT / "package-skill.py", skill], check=True, env=BUILD_ENV)

    bundle = folder / "jibo-anki-bundle.zip"
    with ZipFile(bundle, "w", ZIP_DEFLATED) as archive:
        for name in ("README.md", "companion.py", "smoke.py", "package-skill.py",
                     "config.example.json", "manifest.json", "package.json", "icon.png", "index.js", "index.html"):
            archive.write(ROOT / name, name)
        for asset in sorted((ROOT / "assets").glob("*.png")):
            archive.write(asset, asset.relative_to(ROOT))
        archive.write(skill, skill.name)
        archive.writestr("requirements.txt", f"anki=={version}\n")
        archive.writestr("upstream.json", json.dumps({
            "tag": tag, "commit": commit, "release_url": release["html_url"]
        }, indent=2) + "\n")
    prerelease = ["--prerelease"] if release["prerelease"] else []
    if not existing:
        gh("release", "create", target, "--draft", "--target", os.environ["GITHUB_SHA"],
           "--title", f"Anki {tag} for Jibo", "--notes",
           f"Uses the verified Anki {version} core. Download the bundle and follow README.md to pair your robot.\n\n"
           f"Upstream release: {release['html_url']}", *prerelease)
    gh("release", "upload", target, str(bundle), str(skill), "--clobber")
    gh("release", "edit", target, "--draft=false", *prerelease)
    print(f"Published {target}", flush=True)


def main():
    repo = os.environ["GITHUB_REPOSITORY"]
    manual = os.environ.get("UPSTREAM_TAG", "").strip()
    upstream = [release for release in releases(UPSTREAM) if not release["draft"] and release["published_at"]]
    if manual:
        candidates = [release for release in upstream if release["tag_name"] == manual]
        if not candidates:
            raise ValueError(f"No published Anki release with tag {manual!r}")
    else:
        latest = api(f"repos/{UPSTREAM}/releases/latest")["id"]
        candidates = [release for release in upstream if release["id"] == latest or release["published_at"] >= START]

    local = {release["tag_name"]: release for release in releases(repo)}
    failed = []
    with TemporaryDirectory() as temp:
        for release in sorted(candidates, key=lambda item: item["published_at"]):
            existing = local.get("anki-" + release["tag_name"])
            if existing and not existing["draft"]:
                continue
            try:
                build_and_publish(release, existing, Path(temp))
            except (OSError, ValueError, subprocess.CalledProcessError) as error:
                failed.append(release["tag_name"])
                print(f"Failed {release['tag_name']!r}: {error}", file=sys.stderr, flush=True)
    if failed:
        sys.exit("Releases pending retry: " + ", ".join(failed))


if __name__ == "__main__":
    main()
