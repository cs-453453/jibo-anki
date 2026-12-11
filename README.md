# Anki Review for Jibo

Review flashcards directly on Jibo. His built-in voice reads each side aloud, and Anki’s original scheduler saves your grades on the robot. Review and card creation work offline.

## Install

1. On a 5x1 Jibo running BEam 3.2.0 or later, use [BEacon](https://5x1.com/beacon) to install **jibo-anki.zip** from the latest stable standalone release. Open **Store → ⋯ → Upload ZIP**. Allow **Run programs** when prompted so the skill can launch its bundled Anki engine.
2. On Jibo, open **Anki Review**. Choose **Getting Started**, then tap **Study**. Tap **Reveal** to hear the answer and **Again**, **Hard**, **Good**, or **Easy** to grade it. Tap **Repeat** to hear the current side again.
3. Tap **Add card** on the deck screen to type a question and answer with Jibo’s touch keyboard. Cards are added to the selected deck. When no regular deck is selected, use **Tools → New deck** to make one. Tap **Tools → Import** to import an existing `.apkg` from a direct HTTPS download link (up to 32 MB). Swipe down to leave the skill.

BEacon’s ZIP upload is a one-time setup from a browser. The tutorial deck, touch keyboard, speech, and scheduling work on Jibo itself after installation. The skill displays card text, images and equations, and plays audio clips when a card side opens. **Play audio** replays the clips. **Repeat** reads the card text with Jibo’s voice. **Next visual** cycles through images and equations on the current side. TeX inside `\(...\)` or `\[...\]` is rendered with the bundled offline MathJax 3.2.2. Supported image and audio formats depend on Jibo’s Chromium runtime.

## Study and manage decks on Jibo

- The deck screen shows the number of new, learning, and review cards. The answer buttons show the intervals Anki calculates for each grade. **Repeat** uses Jibo’s built-in voice.
- On a card, **Tools** offers **Undo**, **Bury**, **Suspend**, and a red flag. Use **Decks → Tools → Browse → Tools → Restore** to bring back a buried or suspended card. Search for `is:suspended` or `flag:1` to find cards quickly.
- In deck **Tools**, create or rename a deck, browse cards, search using Anki syntax, and see a seven-day review chart. Card tools let you edit the question and answer of a Basic card. Edited fields use plain text.
- In browse **Tools**, tap **Practice** to create or refresh a filtered deck of up to 100 matches. Practice uses Anki’s preview mode and preserves original due dates.

The Jibo interface is based on the study workflows described in the [AnkiMobile manual](https://docs.ankimobile.net/). It uses a touchscreen layout sized for Jibo.

## Sync decks and review progress

1. Sync your other device with AnkiWeb first. On the Jibo deck screen, tap **AnkiWeb → Sign in**. Enter your AnkiWeb email and password using Jibo’s touchscreen. The password is masked and is sent directly to AnkiWeb over HTTPS. Jibo saves the session key, not the password.
2. If prompted on first sync, choose **Download** and confirm to bring your existing AnkiWeb collection onto Jibo. Read the confirmation carefully if Anki asks you to choose a direction. **Upload** replaces the collection on AnkiWeb with this account’s copy on Jibo.
3. Tap **AnkiWeb → Sync now** before and after studying to receive changes and send your reviews. Sync again on your other device. Jibo downloads card media during sync and can display or play it offline afterward.

Jibo keeps the original offline collection and each AnkiWeb account’s collection in separate files. Signing out switches back to the offline collection. Signing back in to the same account opens its existing copy. Jibo preserves a backup before replacing an account’s on-device collection with a full download.

## How releases are built

GitHub Actions checks every hour for new stable releases and prereleases from [ankitects/anki](https://github.com/ankitects/anki). It cross-compiles a statically linked ARMv7 executable from the upstream tag and verifies card creation, grading, and persistence in an emulated Cortex-A9 before publishing. Use the workflow’s optional tag input to backfill an older release.

Build locally on Linux with the upstream release’s Rust toolchain, Git, Python 3, a protobuf compiler, Zig 0.15.2, and QEMU user emulation. Check out the Anki tag with its `ftl/core-repo` and `ftl/qt-repo` submodules, then run `tools/build-native.sh /path/to/anki`. The release’s corresponding-source archive contains the upstream source, those submodules, and the Jibo integration.

The skill uses the BEam format illustrated by [Magic Eight Ball for Jibo](https://github.com/cs-453453/jibo-magic-eight-ball) and bundles the original Anki library under the [AGPL-3.0-or-later](LICENSE).

MathJax is distributed under the Apache 2.0 license included in `vendor/mathjax/LICENSE`. The bundle is built from `tools/mathjax-entry.js` with MathJax Full 3.2.2 and esbuild 0.25.12. To regenerate it, install those packages in a temporary directory, set `NODE_PATH` to that directory’s `node_modules`, and run its esbuild binary from the repository root.

```sh
esbuild tools/mathjax-entry.js --bundle --platform=node --target=node6 --minify \
  --legal-comments=inline --outfile=vendor/mathjax/render.js
```
## THIS HAS BEEN MADE BY CODEX BUT TESTED BY THE REPO OWNER

