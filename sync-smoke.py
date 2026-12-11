"""Verify two emulated Jibos against the official Anki self-hosted sync server.

Run with a Python environment containing the matching official anki wheel.
The supplied ARM engine must be built with --features local-sync-test.
"""
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse
import os
import socket
import sqlite3
import subprocess
import sys
import time

from smoke import start

EMAIL = "jibo-test@example.invalid"
PASSWORD = "local-test-only"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("core", type=Path)
    args = parser.parse_args()
    with TemporaryDirectory() as directory:
        base = Path(directory)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        settings = dict(os.environ, SYNC_HOST="127.0.0.1", SYNC_PORT=str(port),
                        SYNC_BASE=str(base / "server"), SYNC_USER1=f"{EMAIL}:{PASSWORD}")
        os.environ["JIBO_ANKI_TEST_SYNC_ENDPOINT"] = f"http://127.0.0.1:{port}/"
        with subprocess.Popen([sys.executable, "-m", "anki.syncserver"], env=settings) as server:
            try:
                for _ in range(100):
                    try:
                        with socket.create_connection(("127.0.0.1", port), timeout=.2):
                            break
                    except OSError:
                        if server.poll() is not None:
                            raise RuntimeError("Anki sync server exited")
                        time.sleep(.1)
                else:
                    raise RuntimeError("Anki sync server did not start")

                a, b = base / "a", base / "b"
                a.mkdir()
                b.mkdir()
                with start(args.core.resolve(), a / "local.anki2") as send:
                    assert send("account") is None
                    try:
                        send("login", email=EMAIL, password="invalid")
                    except RuntimeError as error:
                        assert "rejected" in str(error)
                    else:
                        raise AssertionError("Incorrect password was accepted")
                    assert send("login", email=EMAIL, password=PASSWORD) == EMAIL
                    assert send("decks") == []
                    assert send("add", front="Shared question", back="Shared answer")
                    fixture = Path(__file__).resolve().parent / "tests/media.apkg"
                    if fixture.is_file():
                        assert send("import", path=str(fixture))
                    choice = send("sync")
                    assert choice and choice["upload"]
                    assert send("full_sync", upload=True) is None
                session = a / "ankiweb.json"
                assert session.stat().st_mode & 0o777 == 0o600
                assert PASSWORD not in session.read_text()

                with start(args.core.resolve(), b / "local.anki2") as send:
                    assert send("login", email=EMAIL, password=PASSWORD) == EMAIL
                    assert send("sync") == {"upload": False, "download": True}
                    assert send("full_sync", upload=False) is None
                    decks = send("decks")
                    if fixture.is_file():
                        media_deck = next(d for d in decks if d["name"] == "Media verification")
                        media = send("next", deck=media_deck["id"])
                        directory = Path(media["media_dir"])
                        assert (directory / "jibo-media-test.png").read_bytes().startswith(b"\x89PNG")
                        assert (directory / "jibo-media-test.wav").read_bytes().startswith(b"RIFF")
                    deck = next(d for d in decks if d["name"] == "My Cards")
                    assert send("next", deck=deck["id"])["front"] == "Shared question"
                    assert send("reveal")["text"] == "Shared answer"
                    assert send("grade", ease=4)
                    assert send("sync") is None

                with start(args.core.resolve(), a / "local.anki2") as send:
                    assert send("account") == EMAIL
                    assert send("sync") is None
                    assert send("next", deck=deck["id"]) is None
                    assert send("logout") is None
                    assert send("account") is None
                    assert any(d["name"] == "Getting Started" for d in send("decks"))
                    assert not session.exists()
                database = next(a.glob("ankiweb-*.anki2"))
                with sqlite3.connect(database) as connection:
                    assert connection.execute("select count(*) from revlog").fetchone() == (1,)
            finally:
                server.terminate()
                server.wait(timeout=10)
    print("Verified login, full upload/download, review sync across two ARM clients and sign-out.")


if __name__ == "__main__":
    main()
