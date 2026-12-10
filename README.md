# Anki Review for Jibo

Review flashcards directly on Jibo. His built-in voice reads each side aloud, and Anki’s original scheduler saves your grades on the robot. Review and card creation work offline.

## Install

1. On a 5x1 Jibo running BEam 3.2.0 or later, use [BEacon](https://5x1.com/beacon) to install **jibo-anki.zip** from the latest stable standalone release. Open **Store → ⋯ → Upload ZIP**. Allow **Run programs** when prompted so the skill can launch its bundled Anki engine.
2. On Jibo, open **Anki Review**. Choose **Getting Started**, then tap **Study**. Tap **Reveal** to hear the answer and **Again**, **Hard**, **Good**, or **Easy** to grade it. Tap **Repeat** to hear the current side again.
3. Tap **Add card** on the deck screen to type a question and answer with Jibo’s touch keyboard. Find your saved cards in **My Cards**. Tap **Import** to import an existing `.apkg` from a direct HTTPS download link (up to 32 MB). Swipe down to leave the skill.

BEacon’s ZIP upload is a one-time setup from a browser. The tutorial deck, touch keyboard, speech, and scheduling work on Jibo itself after installation. The skill reviews plain-text cards. It supports collection sync for decks, cards, schedules, and grades. Card media, AnkiWeb account creation, and desktop add-ons are outside this skill.

## Sync decks and review progress

1. Sync your other device with AnkiWeb first. On the Jibo deck screen, tap **AnkiWeb → Sign in**. Enter your AnkiWeb email and password using Jibo’s touchscreen. The password is masked and is sent directly to AnkiWeb over HTTPS. Jibo saves the session key, not the password.
2. If prompted on first sync, choose **Download** and confirm to bring your existing AnkiWeb collection onto Jibo. Read the confirmation carefully if Anki asks you to choose a direction. **Upload** replaces the collection on AnkiWeb with this account’s copy on Jibo.
3. Tap **AnkiWeb → Sync now** before and after studying to receive changes and send your reviews. Sync again on your other device. Offline review works between syncs.

Jibo keeps the original offline collection and each AnkiWeb account’s collection in separate files. Signing out switches back to the offline collection. Signing back in to the same account opens its existing copy. Jibo preserves a backup before replacing an account’s on-device collection with a full download.

## How releases are built

GitHub Actions checks every hour for new stable releases and prereleases from [ankitects/anki](https://github.com/ankitects/anki). It cross-compiles a statically linked ARMv7 executable from the upstream tag and verifies card creation, grading, and persistence in an emulated Cortex-A9 before publishing. Use the workflow’s optional tag input to backfill an older release.

Build locally on Linux with the upstream release’s Rust toolchain, Git, Python 3, a protobuf compiler, Zig 0.15.2, and QEMU user emulation. Check out the Anki tag with its `ftl/core-repo` and `ftl/qt-repo` submodules, then run `tools/build-native.sh /path/to/anki`. The release’s corresponding-source archive contains the upstream source, those submodules, and the Jibo integration.

The skill uses the BEam format illustrated by [Magic Eight Ball for Jibo](https://github.com/cs-453453/jibo-magic-eight-ball) and bundles the original Anki library under the [AGPL-3.0-or-later](LICENSE).
