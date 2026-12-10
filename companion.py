"""Serve a dedicated Anki collection to the Jibo review skill."""
import argparse
from hmac import compare_digest
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import re
from secrets import token_urlsafe

from anki.collection import Collection
from anki.import_export_pb2 import ImportAnkiPackageOptions, ImportAnkiPackageRequest


class CardText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.hidden = None

    def handle_starttag(self, tag, attrs):
        if tag in ("style", "script"):
            self.hidden = tag
        if tag in ("br", "p", "div", "li", "tr", "hr"):
            self.parts.append(" ")
        if tag == "img":
            self.parts.append(dict(attrs).get("alt", "") or "")

    def handle_endtag(self, tag):
        if self.hidden == tag:
            self.hidden = None
        if tag in ("p", "li", "div", "tr", "td"):
            self.parts.append(" ")

    def handle_data(self, data):
        if self.hidden is None:
            self.parts.append(data)


def as_text(html):
    parser = CardText()
    parser.feed(re.sub(r"\[sound:[^\]]*\]", "", html))
    return " ".join("".join(parser.parts).split())[:4000]


class Review:
    def __init__(self, collection):
        self.collection = collection
        self.pending = None

    def dispatch(self, action, params):
        col = self.collection
        if action == "decks":
            return [{"id": str(deck.id), "name": deck.name}
                    for deck in col.decks.all_names_and_ids(skip_empty_default=True)]
        if action == "next":
            decks = {str(deck.id): deck.id for deck in col.decks.all_names_and_ids()}
            if params.get("deck") not in decks:
                raise ValueError("Unknown deck")
            col.decks.select(decks[params["deck"]])
            card = col.sched.getCard()
            self.pending = None
            if card is None:
                return None
            ticket = token_urlsafe(24)
            self.pending = (ticket, card, False)
            return {"ticket": ticket, "front": as_text(card.question()) or "No readable question."}
        if self.pending is None or params.get("ticket") != self.pending[0]:
            raise ValueError("That card is no longer active. Choose the deck again.")
        ticket, card, revealed = self.pending
        if action == "reveal":
            self.pending = (ticket, card, True)
            # The standard Basic template repeats the question above #answer.
            html = re.split(r"""<hr\b[^>]*\bid\s*=\s*['"]?answer(?=['"\s/>])[^>]*>""",
                            card.answer(), maxsplit=1, flags=re.I)[-1]
            return as_text(html) or "No readable answer."
        if action == "grade":
            ease = params.get("ease")
            if not revealed or type(ease) is not int or ease not in range(1, 5):
                raise ValueError("Reveal the card and select a valid grade.")
            # Invalidate the ticket before applying a write so a retry cannot grade it twice.
            self.pending = None
            col.sched.answerCard(card, ease)
            return True
        raise ValueError("Unknown action")


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(8)

    def reply(self, status, **payload):
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        try:
            self.wfile.write(data)
        except OSError:
            pass

    def do_POST(self):
        if self.path != "/review":
            self.reply(404, error="Unknown path")
            return
        actual = self.headers.get("Authorization", "").encode()
        if not compare_digest(actual, self.server.authorization):
            self.reply(401, error="Pairing token rejected")
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 4096:
                raise ValueError("Invalid request length")
            request = json.loads(self.rfile.read(length))
            if not isinstance(request, dict) or not isinstance(request.get("params"), dict):
                raise ValueError("Invalid request")
            result = self.server.review.dispatch(request.get("action"), request["params"])
        except (ValueError, TypeError) as error:
            self.reply(400, error=str(error))
        except Exception as error:
            print(f"Review request failed: {error}", flush=True)
            self.reply(500, error="Anki could not complete the request")
        else:
            self.reply(200, result=result)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--collection", required=True, type=Path)
    parser.add_argument("--import-apkg", type=Path, metavar="FILE")
    parser.add_argument("--bind", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8766)
    args = parser.parse_args()
    if args.collection.suffix != ".anki2":
        parser.error("Use a dedicated .anki2 file for this collection.")
    token = os.environ.get("JIBO_ANKI_TOKEN", "")
    if not args.import_apkg and not re.fullmatch(r"[A-Za-z0-9_-]{24,128}", token):
        parser.error("Set JIBO_ANKI_TOKEN to a random URL-safe token of at least 24 characters.")

    col = Collection(str(args.collection.resolve()))
    try:
        if args.import_apkg:
            col.import_anki_package(ImportAnkiPackageRequest(
                package_path=str(args.import_apkg.resolve(strict=True)),
                options=ImportAnkiPackageOptions(with_scheduling=True, with_deck_configs=True),
            ))
            print("Deck package imported.")
            return
        with HTTPServer((args.bind, args.port), Handler) as server:
            server.review = Review(col)
            server.authorization = ("Bearer " + token).encode()
            print(f"Anki companion listening on {args.bind}:{args.port}", flush=True)
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass
    finally:
        col.close()


if __name__ == "__main__":
    main()
