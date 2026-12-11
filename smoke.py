"""Exercise the ARM binary under QEMU with the same protocol used by Jibo."""
from contextlib import contextmanager
from pathlib import Path
import argparse
import json
import sqlite3
import subprocess
import tempfile


@contextmanager
def start(binary, collection):
    with subprocess.Popen(["qemu-arm", "-cpu", "cortex-a9", binary, collection],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as process:
        def send(action, **params):
            process.stdin.write(json.dumps(dict(params, action=action)) + "\n")
            process.stdin.flush()
            reply = json.loads(process.stdout.readline())
            if "error" in reply:
                raise RuntimeError(reply["error"])
            return reply["result"]

        try:
            yield send
        finally:
            process.stdin.close()
            if process.wait(timeout=15) != 0:
                raise RuntimeError("ARM Anki core exited with an error")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("core", type=Path)
    parser.add_argument("--import-fixture", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as directory:
        db = Path(directory) / "review.anki2"
        with start(args.core.resolve(), db) as send:
            for action in ("account", "login", "logout", "sync", "full_sync"):
                try:
                    send(action)
                except RuntimeError as error:
                    assert "unknown variant" in str(error)
                else:
                    raise AssertionError(f"Offline engine accepted {action}")
            assert any(deck["name"] == "Getting Started" for deck in send("decks"))
            assert send("add", front="Capital of France?", back="Paris")
            deck = next(deck["id"] for deck in send("decks") if deck["name"] == "My Cards")
            created = send("new_deck", name="Testing Tools")
            assert send("rename_deck", deck=created, name="Review Tools") == created
            assert send("search", deck=deck, query="France") == 1
            info = send("browse", index=0)
            assert info["edit"] == ["Capital of France?", "Paris"]
            assert send("edit", card=info["id"], front="Capital of France?", back="Paris, France")
            assert send("flag", card=info["id"], value=1)
            assert send("search", deck=deck, query="flag:1") == 1
            assert send("browse", index=0)["flag"] == 1
            assert send("suspend", card=info["id"])
            assert send("next", deck=deck) is None
            assert send("restore", card=info["id"])
            assert send("bury", card=info["id"])
            assert send("next", deck=deck) is None
            assert send("undo")
            card = send("next", deck=deck)
            assert card["front"] == "Capital of France?" and len(card["intervals"]) == 4
            assert send("reveal")["text"] == "Paris, France"
            assert send("grade", ease=4)
            assert send("undo")
            assert send("next", deck=deck)["front"] == "Capital of France?"
            assert send("reveal")["text"] == "Paris, France"
            assert send("grade", ease=4)
            stats = send("stats", deck=deck)
            assert stats["today"] == 1 and len(stats["history"]) == 7
            assert stats["history"][-1] == 1
            practice_source = send("new_deck", name="Practice Source")
            assert send("add", deck=practice_source, front="Practice me", back="Okay")
            practice = send("practice", deck=practice_source, query="Practice")
            assert send("next", deck=practice)["front"] == "Practice me"
        with start(args.core.resolve(), db) as send:
            assert send("next", deck=deck) is None
            if args.import_fixture:
                assert send("import", path=str(args.import_fixture.resolve()))
                assert len(send("decks")) > 2
            media = Path(__file__).resolve().parent / "tests/media.apkg"
            if media.is_file():
                assert send("import", path=str(media))
                media_deck = next(deck["id"] for deck in send("decks") if deck["name"] == "Media verification")
                card = send("next", deck=media_deck)
                assert card["content"]["visuals"] == [{"kind": "image", "file": "jibo-media-test.png"}]
                assert card["content"]["audio"] == ["jibo-media-test.wav"]
                directory = Path(card["media_dir"])
                assert (directory / "jibo-media-test.png").read_bytes().startswith(b"\x89PNG")
                assert (directory / "jibo-media-test.wav").read_bytes().startswith(b"RIFF")
                assert send("reveal")["visuals"] == [
                    {"kind": "math", "tex": r"\frac{1}{2}+\frac{1}{2}=1"}
                ]
        with sqlite3.connect(db) as connection:
            assert connection.execute("select count(*) from revlog").fetchone() == (1,)
    print("ARMv7 Anki passed card creation, review, grading and restart checks.")


if __name__ == "__main__":
    main()
