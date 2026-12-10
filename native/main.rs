// SPDX-License-Identifier: AGPL-3.0-or-later
use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::sync::LazyLock;
use std::time::Instant;

use anki::card::CardId;
use anki::collection::Collection;
use anki::decks::DeckId;
use anki::scheduler::answering::{CardAnswer, Rating};
use anki::scheduler::states::SchedulingStates;
use anki::services::{DecksService, ImportExportService};
use anki::timestamp::TimestampMillis;
use anki_proto::decks::GetDeckNamesRequest;
use anki_proto::import_export::{ImportAnkiPackageOptions, ImportAnkiPackageRequest};
use anyhow::{bail, Context, Result};
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};

mod sync;
use sync::Profiles;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum Request {
    Decks,
    Next { deck: String },
    Reveal,
    Grade { ease: u8 },
    Add { front: String, back: String },
    Import { path: String },
    Account,
    Login { email: String, password: String },
    Logout,
    Sync,
    FullSync { upload: bool },
}

struct Review {
    collection: Option<Collection>,
    profiles: Profiles,
    active: Option<ActiveCard>,
}

struct ActiveCard {
    id: CardId,
    states: SchedulingStates,
    shown: Instant,
    back: String,
    revealed: bool,
}

static DIVIDER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)<hr\b[^>]*\bid\s*=\s*(?:"answer"|'answer'|answer\b)[^>]*>"#).unwrap());

fn text(html: &str, fallback: &str) -> String {
    let no_audio = anki::card_rendering::strip_av_tags(html);
    let result = anki::text::strip_html_for_tts(&no_audio);
    let result = result.split_whitespace().collect::<Vec<_>>().join(" ");
    if result.is_empty() {
        fallback.into()
    } else {
        result.chars().take(4000).collect()
    }
}

fn add_card(col: &mut Collection, deck: DeckId, front: &str, back: &str) -> Result<()> {
    let basic = col.get_notetype_by_name("Basic")?.context("Basic note type missing")?;
    let mut note = basic.new_note();
    let escape = |s: &str| s.trim().replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    note.set_field(0, escape(front))?;
    note.set_field(1, escape(back))?;
    col.add_note(&mut note, deck)?;
    Ok(())
}

impl Review {
    fn handle(&mut self, request: Request) -> Result<Value> {
        match request {
            Request::Account => return Ok(self.profiles.account()),
            Request::Login { email, password } => {
                self.active = None;
                return self.profiles.login(&mut self.collection, email, password);
            }
            Request::Logout => {
                self.active = None;
                return self.profiles.logout(&mut self.collection);
            }
            Request::Sync => {
                self.active = None;
                return self.profiles.sync(&mut self.collection);
            }
            Request::FullSync { upload } => {
                self.active = None;
                return self.profiles.full_sync(&mut self.collection, upload);
            }
            _ => {}
        }
        let col = self.collection.as_mut().context("Collection is unavailable")?;
        match request {
            Request::Decks => {
                let decks = DecksService::get_deck_names(col, GetDeckNamesRequest {
                    skip_empty_default: true,
                    include_filtered: true,
                })?;
                Ok(json!(decks.entries.into_iter().map(|deck| {
                    json!({"id": deck.id.to_string(), "name": deck.name})
                }).collect::<Vec<_>>()))
            }
            Request::Next { deck } => {
                let deck = DeckId(deck.parse()?);
                if col.get_deck(deck)?.is_none() {
                    bail!("Deck not found");
                }
                col.set_current_deck(deck)?;
                self.active = None;
                if let Some(card) = col.get_next_card()? {
                    let rendered = col.render_existing_card(card.card.id(), false, false)?;
                    let front = text(&rendered.question(), "No readable question.");
                    let answer = rendered.answer();
                    let back = text(DIVIDER.splitn(&answer, 2).last().unwrap_or(&answer), "No readable answer.");
                    self.active = Some(ActiveCard {
                        id: card.card.id(),
                        states: card.states,
                        shown: Instant::now(),
                        back,
                        revealed: false,
                    });
                    return Ok(json!({"front": front}));
                }
                Ok(Value::Null)
            }
            Request::Reveal => {
                let card = self.active.as_mut().context("No card is active")?;
                card.revealed = true;
                Ok(json!(card.back))
            }
            Request::Grade { ease } => {
                if !(1..=4).contains(&ease) {
                    bail!("Invalid grade");
                }
                if !self.active.as_ref().is_some_and(|card| card.revealed) {
                    bail!("Reveal the answer before grading");
                }
                let ActiveCard { id, states, shown, .. } =
                    self.active.take().context("No card is active")?;
                let (rating, new_state) = match ease {
                    1 => (Rating::Again, states.again),
                    2 => (Rating::Hard, states.hard),
                    3 => (Rating::Good, states.good),
                    _ => (Rating::Easy, states.easy),
                };
                col.answer_card(&mut CardAnswer {
                    card_id: id,
                    current_state: states.current,
                    new_state,
                    rating,
                    answered_at: TimestampMillis::now(),
                    milliseconds_taken: shown.elapsed().as_millis().min(u32::MAX as u128) as u32,
                    custom_data: None,
                    from_queue: true,
                })?;
                Ok(json!(true))
            }
            Request::Add { front, back } => {
                if [front.trim(), back.trim()].iter().any(|side| side.is_empty() || side.chars().count() > 500) {
                    bail!("Cards need a question and an answer");
                }
                self.active = None;
                let deck = col.get_or_create_normal_deck("My Cards")?.id;
                add_card(col, deck, &front, &back)?;
                Ok(json!(true))
            }
            Request::Import { path } => {
                self.active = None;
                let _ = ImportExportService::import_anki_package(col, ImportAnkiPackageRequest {
                    package_path: path,
                    options: Some(ImportAnkiPackageOptions {
                        with_scheduling: true,
                        with_deck_configs: true,
                        ..Default::default()
                    }),
                })?;
                Ok(json!(true))
            }
            _ => unreachable!("AnkiWeb requests are handled above"),
        }
    }
}

fn main() -> Result<()> {
    let file = std::env::args_os().nth(1).context("Missing collection path")?;
    let local = PathBuf::from(file);
    let profiles = Profiles::load(local.clone())?;
    let path = profiles.path();
    let mut col = sync::open(&path)?;
    if path == local && col.get_deck_id("Getting Started")?.is_none() {
        let deck = col.get_or_create_normal_deck("Getting Started")?.id;
        add_card(&mut col, deck, "When should you tap Again?", "When you could not recall the answer.")?;
        add_card(&mut col, deck, "Where are your reviews saved?", "On Jibo, in the local Anki collection.")?;
        add_card(&mut col, deck, "How can you hear the card a second time?", "Tap Repeat.")?;
    }

    let mut review = Review { collection: Some(col), profiles, active: None };
    let mut output = io::BufWriter::new(io::stdout().lock());
    for line in io::stdin().lock().lines() {
        let response = match serde_json::from_str::<Request>(&line?).map_err(anyhow::Error::from)
            .and_then(|request| review.handle(request)) {
            Ok(result) => json!({"result": result}),
            Err(error) => json!({"error": error.to_string()}),
        };
        serde_json::to_writer(&mut output, &response)?;
        writeln!(output)?;
        output.flush()?;
    }
    if let Some(col) = review.collection { col.close(None)?; }
    Ok(())
}
