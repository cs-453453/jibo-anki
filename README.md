# Anki Review for Jibo

Study due flashcards from a dedicated Anki collection on Jibo. Choose a deck, hear the question through Jibo’s built-in text-to-speech, tap **Reveal** to hear the answer, then tap **Again**, **Hard**, **Good**, or **Easy**. **Repeat** reads the current side again. Swipe down to leave.

The companion runs the official Anki Python/Rust core on your computer and records ratings with Anki’s scheduler. Jibo runs the touch interface and speech. Cards are presented as plain text. Image alt text can be read aloud, and HTML formatting and audio clips are omitted. Reviews stay in the companion’s collection. This project uses a separate collection with no automatic AnkiWeb sync.

## Install

You need Jibo running 5x1 / BEam 3.2.0 or later, BEacon, Python 3.12, and a computer on the same trusted network as Jibo.

1. Download and extract **jibo-anki-bundle.zip** from the release matching the Anki version you want. In the extracted directory, install its pinned core.

   ```sh
   python3.12 -m venv .venv
   . .venv/bin/activate
   python -m pip install -r requirements.txt
   ```

2. Export an **Anki Deck Package (.apkg)** in desktop Anki. Include scheduling information if you want to retain existing schedules. Import it into a new file in this directory.

   ```sh
   python companion.py --collection jibo.anki2 --import-apkg /path/to/deck.apkg
   ```

3. Generate a token and make a local copy of the sample config.

   ```sh
   export JIBO_ANKI_TOKEN="$(python -c 'from secrets import token_urlsafe; print(token_urlsafe(32))')"
   printf '%s\n' "$JIBO_ANKI_TOKEN"
   cp config.example.json config.json
   ```

   Put the printed token and your computer’s LAN IPv4 address into `config.json`. Keep this file and the paired ZIP private. Use a trusted local network since the pairing connection uses HTTP.

4. Build your paired ZIP. In BEacon, open **Store → ⋯ → Upload Skill ZIP**, select this ZIP, then open **Anki Review** from Jibo’s menu.

   ```sh
   python package-skill.py jibo-anki-paired.zip --config config.json
   ```

5. Run the companion with the same LAN address as the config, while keeping the token exported in the shell. Keep it running during review.

   ```sh
   python companion.py --collection jibo.anki2 --bind 192.168.1.20
   ```

## Automatic releases

The workflow starts on pushes to `main` and polls GitHub hourly at minute 17. It checks every page of upstream releases, includes the latest stable release and every stable or prerelease published from December 10, 2026 UTC onward, and skips drafts. Use **Actions → Build Jibo bundles for Anki releases → Run workflow** with an exact tag to backfill an older release.

Each build installs the matching Anki version from PyPI, checks that its build hash matches the upstream tag’s commit, and smoke-tests scheduling and persistence against that core. When the check passes, it publishes the BEam ZIP and companion bundle. If a matching wheel is missing or incompatible, the workflow fails for that version and retries it on the next run. The release includes the upstream commit and a pinned requirement. The release ZIP is unpaired until you build it with your local settings.

The BEam structure follows [Magic Eight Ball for Jibo](https://github.com/cs-453453/jibo-magic-eight-ball). The scheduler and collection come from [Anki](https://github.com/ankitects/anki/), distributed separately under its upstream license.
