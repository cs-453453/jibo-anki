"""Build and publish standalone Jibo skills from published Anki source tags."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

BEAM = "Jibo-Revival-Group/BEam"
KEYBOARD_COMMIT = "61b593661f94e11ba9ebef4d0dab9a152d68214e"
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


def build_and_publish(release, existing, folder, latest):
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
    skill_commit = os.environ["GITHUB_SHA"]
    repository = os.environ["GITHUB_REPOSITORY"]
    github = os.environ["GITHUB_SERVER_URL"]
    run_url = f"{github}/{repository}/actions/runs/{os.environ['GITHUB_RUN_ID']}"
    core_sha256 = hashlib.sha256(core.read_bytes()).hexdigest()
    metadata.write_text(json.dumps({
        "tag": tag, "commit": commit, "skill_commit": skill_commit,
        "release_url": release["html_url"], "build_url": run_url,
        "engine_sha256": core_sha256,
    }, indent=2) + "\n")
    skill = folder / "jibo-anki.zip"
    run(sys.executable, ROOT / "package-skill.py", skill, "--core", core, "--upstream", metadata)
    source = folder / "jibo-anki-corresponding-source.tar.xz"
    run("tar", "-cJf", source, "--exclude=.git", "--exclude=upstream/out",
        "--exclude=upstream/target", "--exclude=upstream/jibo-port",
        "-C", folder, "upstream", "upstream.json",
        "-C", ROOT, "native", "tools", "README.md", "LICENSE",
        "manifest.json", "package.json", "index.html", "index.js", "engine.js", "download.js", "media.js", "background.js", "web.js", "web.html", "web-client.js", "icon.png", "banner.png", "assets", "vendor", "tests",
        "package-skill.py", "smoke.py", "release-sync.py", ".github/workflows/anki-releases.yml")
    prerelease = ["--prerelease"] if release["prerelease"] else []
    notes = (
        "Offline BEacon skill. Install `jibo-anki.zip` to review decks on Jibo. "
        "AnkiWeb sign-in and sync are unavailable. Decks can be imported as `.apkg` files.\n\n"
        f"- [Anki {tag}]({release['html_url']}) ([source commit]({github}/{UPSTREAM}/commit/{commit}))\n"
        f"- [Jibo integration commit]({github}/{repository}/commit/{skill_commit})\n"
        f"- [GitHub Actions build and ARM smoke test]({run_url})\n"
        f"- SHA-256 of the bundled `anki-core`: `{core_sha256}`"
    )
    if not existing:
        gh("release", "create", target, "--draft", "--target", skill_commit,
           "--title", f"Anki {tag} for Jibo (offline, skill {SKILL_VERSION})", "--notes", notes, *prerelease)
    gh("release", "upload", target, str(skill), str(source), "--clobber")
    gh("release", "edit", target, "--draft=false", f"--latest={'true' if latest else 'false'}", *prerelease)
    print(f"Published {target}", flush=True)


def beam_keyboard_released():
    release = api(f"repos/{BEAM}/releases/latest")
    tag = release["tag_name"]
    version = re.fullmatch(r"v?([0-9]+)\.([0-9]+)\.([0-9]+)(?:-r[0-9]+)?", tag)
    if not version or tuple(map(int, version.groups())) < (3, 2, 3):
        return False
    comparison = api(f"repos/{BEAM}/compare/{KEYBOARD_COMMIT}...{tag}")
    return comparison["status"] in {"identical", "ahead"}


def main():
    if not beam_keyboard_released():
        print("Waiting for a stable BEam 3.2.3 or newer containing the shared keyboard.", flush=True)
        return
    manual = os.environ.get("UPSTREAM_TAG", "").strip()
    upstream = [release for release in releases(UPSTREAM) if not release["draft"] and release["published_at"]]
    latest = api(f"repos/{UPSTREAM}/releases/latest")["id"]
    if manual:
        candidates = [release for release in upstream if release["tag_name"] == manual]
        if not candidates:
            raise ValueError(f"No published Anki release with tag {manual!r}")
    else:
        candidates = [release for release in upstream if release["id"] == latest or release["published_at"] >= START]

    local = {release["tag_name"]: release for release in releases(os.environ["GITHUB_REPOSITORY"])}
    failed = []
    for release in sorted(candidates, key=lambda item: item["published_at"]):
        existing = local.get(f"jibo-anki-{SKILL_VERSION}-anki-{release['tag_name']}")
        if existing and not existing["draft"]:
            continue
        try:
            with TemporaryDirectory() as temp:
                build_and_publish(release, existing, Path(temp), release["id"] == latest)
        except (OSError, ValueError, subprocess.CalledProcessError) as error:
            failed.append(release["tag_name"])
            print(f"Failed {release['tag_name']!r}: {error}", file=sys.stderr, flush=True)
    if failed:
        sys.exit("Releases pending retry: " + ", ".join(failed))


if __name__ == "__main__":
    main()
