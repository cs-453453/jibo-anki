"""Verify the review round trip against the installed upstream Anki core."""
from pathlib import Path
import tempfile
from unittest import TestCase, main

from anki.collection import Collection
from companion import Review


class ReviewSmokeTest(TestCase):
    def test_grade_persists(self):
        with tempfile.TemporaryDirectory() as directory:
            db = str(Path(directory) / "smoke.anki2")
            col = Collection(db)
            try:
                deck = col.decks.id("Smoke Test")
                note = col.new_note(col.models.by_name("Basic"))
                note["Front"] = "<b>Capital of France?</b>"
                note["Back"] = "Paris"
                col.add_note(note, deck)
                review = Review(col)
                self.assertIn({"id": str(deck), "name": "Smoke Test"}, review.dispatch("decks", {}))
                card = review.dispatch("next", {"deck": str(deck)})
                self.assertEqual(card["front"], "Capital of France?")
                ticket = {"ticket": card["ticket"]}
                self.assertEqual(review.dispatch("reveal", ticket), "Paris")
                grade = dict(ticket, ease=4)
                self.assertTrue(review.dispatch("grade", grade))
                with self.assertRaises(ValueError):
                    review.dispatch("grade", grade)
                self.assertIsNone(review.dispatch("next", {"deck": str(deck)}))
            finally:
                col.close()
            col = Collection(db)
            try:
                self.assertEqual(col.db.scalar("select count(*) from revlog"), 1)
            finally:
                col.close()


if __name__ == "__main__":
    main()
