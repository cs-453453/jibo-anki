"""Build and publish standalone Jibo skills from published Anki source tags."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

UPSTREAM = "ankitects/anki"
START = "2026-12-10T00:00:00Z"
ROOT = Path(__file__).resolve().parent
TARGET = "armv7-unknown-linux-musleabihf"
SKILL_VERSION = json.loads((ROOT / "manifest.json").read_text())["version"]
BUILD_ENV = {key: value for key, value in os.environ.items() if key != "GH_TOKEN"}


def gh(*args):
    return subprocess.check_output(["gh", *args], text=True)


def api(route):
    return json.loads(gh("api", route))


def releases(repo):
    pages = json.loads(gh("api", "--paginate", "--slurp", f"repos/{repo}/releases?per_page=100"))
    return [release for page in pages for release in page]


def run(*args):
    subprocess.run(args, check=True, env=BUILD_ENV)


def build_and_publish(release, existing, folder):
    tag = release["tag_name"]
    if not re.fullmatch(r"v?[0-9][0-9A-Za-z.]{0,63}(?:-[0-9A-Za-z.]+)?", tag):
        raise ValueError(f"Unsupported upstream version format: {tag!r}")
    commit = api(f"repos/{UPSTREAM}/commits/{tag}")["sha"]
    target = f"jibo-anki-{SKILL_VERSION}-anki-{tag}"
    src = folder / "upstream"
    run("git", "clone", "--depth=1", "--branch", tag, f"https://github.com/{UPSTREAM}.git", src)
    actual = subprocess.check_output(["git", "-C", src, "rev-parse", "HEAD"], text=True, env=BUILD_ENV).strip()
    if actual != commit:
        raise ValueError(f"Anki source {actual} does not match the published tag {commit}")
    run("git", "-C", src, "submodule", "update", "--init", "ftl/core-repo", "ftl/qt-repo")
    run(ROOT / "tools/build-native.sh", src)
    core = src / "target" / TARGET / "release/anki-core"
    segments = subprocess.check_output(["readelf", "-l", core], text=True, env=BUILD_ENV)
    if "INTERP" in segments:
        raise ValueError("The Anki core depends on a system dynamic linker")
    fixture = src / "pylib/tests/support/update1.apkg"
    import_test = ["--import-fixture", fixture] if fixture.is_file() else []
    run(sys.executable, ROOT / "smoke.py", core, *import_test)

    metadata = folder / "upstream.json"
    metadata.write_text(json.dumps({"tag": tag, "commit": commit, "skill_commit": os.environ["GITHUB_SHA"], "release_url": release["html_url"]}))
    skill = folder / "jibo-anki.zip"
    run(sys.executable, ROOT / "package-skill.py", skill, "--core", core, "--upstream", metadata)
    source = folder / "jibo-anki-corresponding-source.tar.xz"
    run("tar", "-cJf", source, "--exclude=.git", "--exclude=upstream/out",
        "--exclude=upstream/target", "--exclude=upstream/jibo-port",
        "-C", folder, "upstream", "upstream.json",
        "-C", ROOT, "native", "tools", "README.md", "LICENSE",
        "manifest.json", "package.json", "index.html", "index.js", "engine.js", "download.js", "media.js", "icon.png", "assets", "vendor", "tests",
        "package-skill.py", "smoke.py", "sync-smoke.py", "release-sync.py")
    prerelease = ["--prerelease"] if release["prerelease"] else []
    notes = ("Standalone BEam skill with AnkiWeb sync. Upload jibo-anki.zip in BEacon, then open Anki Review on Jibo. "
             "The scheduler runs on the robot. Reviews support images, audio and offline MathJax; sign in on Jibo to sync your collection and media.\n\n"
             f"Upstream: {release['html_url']}\n\nSource commit: {commit}")
    if not existing:
        gh("release", "create", target, "--draft", "--target", os.environ["GITHUB_SHA"],
           "--title", f"Anki {tag} for Jibo (AnkiWeb sync)", "--notes", notes, *prerelease)
    gh("release", "upload", target, str(skill), str(source), "--clobber")
    gh("release", "edit", target, "--draft=false", *prerelease)
    print(f"Published {target}", flush=True)


def main():
    manual = os.environ.get("UPSTREAM_TAG", "").strip()
    upstream = [release for release in releases(UPSTREAM) if not release["draft"] and release["published_at"]]
    if manual:
        candidates = [release for release in upstream if release["tag_name"] == manual]
        if not candidates:
            raise ValueError(f"No published Anki release with tag {manual!r}")
    else:
        latest = api(f"repos/{UPSTREAM}/releases/latest")["id"]
        candidates = [release for release in upstream if release["id"] == latest or release["published_at"] >= START]

    local = {release["tag_name"]: release for release in releases(os.environ["GITHUB_REPOSITORY"])}
    failed = []
    for release in sorted(candidates, key=lambda item: item["published_at"]):
        existing = local.get(f"jibo-anki-{SKILL_VERSION}-anki-{release['tag_name']}")
        if existing and not existing["draft"]:
            continue
        try:
            with TemporaryDirectory() as temp:
                build_and_publish(release, existing, Path(temp))
        except (OSError, ValueError, subprocess.CalledProcessError) as error:
            failed.append(release["tag_name"])
            print(f"Failed {release['tag_name']!r}: {error}", file=sys.stderr, flush=True)
    if failed:
        sys.exit("Releases pending retry: " + ", ".join(failed))


if __name__ == "__main__":
    main()
