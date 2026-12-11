// SPDX-License-Identifier: AGPL-3.0-or-later
use std::collections::HashMap;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::sync::LazyLock;
use std::time::Instant;

use anki::card::CardId;
use anki::collection::Collection;
use anki::decks::DeckId;
use anki::scheduler::answering::{CardAnswer, Rating};
use anki::scheduler::states::SchedulingStates;
use anki::search::SortMode;
use anki::services::{CardsService, DecksService, ImportExportService, NotesService, StatsService};
use anki::timestamp::{TimestampMillis, TimestampSecs};
use anki_proto::cards::CardId as CardRequest;
use anki_proto::decks::{deck::filtered::{search_term::Order, SearchTerm}, DeckTreeNode};
use anki_proto::stats::GraphsRequest;
use anki_proto::notes::{NoteId, UpdateNotesRequest};
use anki_proto::scheduler::bury_or_suspend_cards_request::Mode;
use anki_proto::decks::GetDeckNamesRequest;
use anki_proto::import_export::{ImportAnkiPackageOptions, ImportAnkiPackageRequest};
use anyhow::{bail, Context, Result};
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};

mod content;
mod sync;
use sync::Profiles;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum Request {
    Decks,
    Next { deck: String },
    Reveal,
    Grade { ease: u8 },
    Add { front: String, back: String, deck: Option<String> },
    Undo,
    Bury { card: Option<String> },
    Suspend { card: Option<String> },
    Restore { card: String },
    Flag { card: Option<String>, value: u32 },
    Search { deck: String, query: String },
    Stats { deck: String },
    Practice { deck: String, query: String },
    Browse { index: usize },
    Edit { card: String, front: Option<String>, back: Option<String> },
    NewDeck { name: String },
    RenameDeck { deck: String, name: String },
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
    browser: Vec<CardId>,
}

struct ActiveCard {
    id: CardId,
    states: SchedulingStates,
    shown: Instant,
    back: content::Side,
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

fn escape(text: &str) -> String {
    text.trim().replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn deck_counts(node: &DeckTreeNode, counts: &mut HashMap<i64, Value>) {
    counts.insert(node.deck_id, json!({
        "new": node.new_count, "learning": node.learn_count,
        "review": node.review_count, "total": node.total_including_children, "filtered": node.filtered
    }));
    for child in &node.children {
        deck_counts(child, counts);
    }
}

fn card_info(col: &mut Collection, id: CardId) -> Result<Value> {
    let card = CardsService::get_card(col, CardRequest { cid: id.0 })?;
    let render = col.render_existing_card(id, false, false)?;
    let answer = render.answer();
    let note = NotesService::get_note(col, NoteId { nid: card.note_id })?;
    let basic = col.get_notetype_by_name("Basic")?.is_some_and(|nt| nt.id.0 == note.notetype_id)
        && note.fields.len() == 2;
    let edit = basic.then(|| json!([
        text(&note.fields[0], ""), text(&note.fields[1], "")
    ]));
    Ok(json!({
        "id": id.0.to_string(), "front": text(&render.question(), "No readable question."),
        "back": text(DIVIDER.splitn(&answer, 2).last().unwrap_or(&answer), "No readable answer."),
        "front_content": content::side(&render.question(), "No readable question."),
        "back_content": content::side(DIVIDER.splitn(&answer, 2).last().unwrap_or(&answer), "No readable answer."),
        "reviews": card.reps, "lapses": card.lapses, "flag": card.flags & 7,
        "hidden": card.queue < 0, "edit": edit
    }))
}

fn select_deck(col: &mut Collection, deck: &str) -> Result<DeckId> {
    let deck = DeckId(deck.parse()?);
    if col.get_deck(deck)?.is_none() {
        bail!("Deck not found");
    }
    col.set_current_deck(deck)?;
    Ok(deck)
}

fn add_card(col: &mut Collection, deck: DeckId, front: &str, back: &str) -> Result<()> {
    let basic = col.get_notetype_by_name("Basic")?.context("Basic note type missing")?;
    let mut note = basic.new_note();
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
                self.browser.clear();
                return self.profiles.login(&mut self.collection, email, password);
            }
            Request::Logout => {
                self.active = None;
                self.browser.clear();
                return self.profiles.logout(&mut self.collection);
            }
            Request::Sync => {
                self.active = None;
                self.browser.clear();
                return self.profiles.sync(&mut self.collection);
            }
            Request::FullSync { upload } => {
                self.active = None;
                self.browser.clear();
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
                let mut counts = HashMap::new();
                deck_counts(&col.deck_tree(Some(TimestampSecs::now()))?, &mut counts);
                Ok(json!(decks.entries.into_iter().map(|deck| {
                    json!({"id": deck.id.to_string(), "name": deck.name, "counts": counts.get(&deck.id)})
                }).collect::<Vec<_>>()))
            }
            Request::Next { deck } => {
                select_deck(col, &deck)?;
                self.active = None;
                if let Some(card) = col.get_next_card()? {
                    let rendered = col.render_existing_card(card.card.id(), false, false)?;
                    let front = content::side(&rendered.question(), "No readable question.");
                    let answer = rendered.answer();
                    let back = content::side(DIVIDER.splitn(&answer, 2).last().unwrap_or(&answer), "No readable answer.");
                    let intervals = col.describe_next_states(&card.states)?;
                    let id = card.card.id().0.to_string();
                    self.active = Some(ActiveCard {
                        id: card.card.id(),
                        states: card.states,
                        shown: Instant::now(),
                        back,
                        revealed: false,
                    });
                    return Ok(json!({"id": id, "front": front.text, "content": front, "intervals": intervals, "media_dir": self.profiles.path().with_extension("media")}));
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
            Request::Add { front, back, deck } => {
                if [front.trim(), back.trim()].iter().any(|side| side.is_empty() || side.chars().count() > 500) {
                    bail!("Cards need a question and an answer");
                }
                self.active = None;
                let deck = if let Some(deck) = deck { select_deck(col, &deck)? }
                    else { col.get_or_create_normal_deck("My Cards")?.id };
                add_card(col, deck, &front, &back)?;
                Ok(json!(true))
            }
            Request::Undo => {
                self.active = None;
                col.undo()?;
                Ok(json!(true))
            }
            Request::Bury { ref card } | Request::Suspend { ref card } => {
                let mode = if matches!(&request, Request::Bury { .. }) { Mode::BuryUser } else { Mode::Suspend };
                let id = match card {
                    Some(id) => CardId(id.parse()?),
                    None => self.active.as_ref().context("No card is active")?.id,
                };
                col.bury_or_suspend_cards(&[id], mode)?;
                self.active = None;
                Ok(json!(true))
            }
            Request::Restore { card } => {
                col.unbury_or_unsuspend_cards(&[CardId(card.parse()?)])?;
                Ok(json!(true))
            }
            Request::Flag { card, value } => {
                if value > 7 { bail!("Invalid flag"); }
                let id = match card {
                    Some(id) => CardId(id.parse()?),
                    None => self.active.as_ref().context("No card is active")?.id,
                };
                col.set_card_flag(&[id], value)?;
                Ok(json!(true))
            }
            Request::Search { deck, query } => {
                select_deck(col, &deck)?;
                let query = query.trim();
                let search = if query.is_empty() { "deck:current".into() }
                    else { format!("deck:current ({query})") };
                let mut cards = col.search_cards(&search, SortMode::NoOrder)?;
                cards.sort_unstable_by_key(|id| id.0);
                self.browser = cards;
                Ok(json!(self.browser.len()))
            }
            Request::Stats { deck } => {
                select_deck(col, &deck)?;
                let graphs = StatsService::graphs(col, GraphsRequest {
                    search: "deck:current".into(), days: 7,
                })?;
                let history = (-6..=0).map(|day| {
                    graphs.reviews.as_ref().and_then(|reviews| reviews.count.get(&day))
                        .map(|counts| counts.learn + counts.relearn + counts.young + counts.mature + counts.filtered)
                        .unwrap_or(0)
                }).collect::<Vec<_>>();
                let today = graphs.today.unwrap_or_default();
                Ok(json!({"history": history, "today": today.answer_count,
                    "correct": today.correct_count, "seconds": today.answer_millis / 1000}))
            }
            Request::Practice { deck, query } => {
                let id = DeckId(deck.parse()?);
                let source = col.get_deck(id)?.context("Deck not found")?;
                if source.config_id().is_none() { bail!("Choose a regular deck for practice"); }
                let source_name = source.human_name().replace("::", " › ");
                let name = format!("Practice – {source_name}");
                let existing = col.get_deck_id(&name)?.unwrap_or(DeckId(0));
                let mut filtered = col.get_or_create_filtered_deck(existing)?;
                filtered.human_name = name;
                let search = if query.trim().is_empty() { format!("did:{}", id.0) }
                    else { format!("did:{} ({})", id.0, query.trim()) };
                filtered.config.reschedule = false;
                filtered.config.search_terms = vec![SearchTerm { search, limit: 100, order: Order::Due as i32 }];
                let id = col.add_or_update_filtered_deck(filtered)?.output;
                Ok(json!(id.0.to_string()))
            }
            Request::Browse { index } => {
                let id = *self.browser.get(index).context("No card at that position")?;
                let mut card = card_info(col, id)?;
                card["media_dir"] = json!(self.profiles.path().with_extension("media"));
                Ok(card)
            }
            Request::Edit { card, front, back } => {
                let info = card_info(col, CardId(card.parse()?))?;
                let old = info["edit"].as_array().context("This card is not a Basic note")?;
                let card = CardsService::get_card(col, CardRequest { cid: card.parse()? })?;
                let mut note = NotesService::get_note(col, NoteId { nid: card.note_id })?;
                for (i, field) in [front, back].into_iter().enumerate() {
                    if let Some(field) = field {
                        if field.trim().is_empty() || field.chars().count() > 500 {
                            bail!("Card fields need 1 to 500 characters");
                        }
                        if old[i].as_str() != Some(field.as_str()) {
                            note.fields[i] = escape(&field);
                        }
                    }
                }
                let _ = NotesService::update_notes(col, UpdateNotesRequest {
                    notes: vec![note], skip_undo_entry: false,
                })?;
                Ok(json!(true))
            }
            Request::NewDeck { name } => {
                let name = name.trim();
                if name.is_empty() || name.chars().count() > 100 { bail!("Enter a deck name"); }
                let deck = col.get_or_create_normal_deck(name)?.id;
                Ok(json!(deck.0.to_string()))
            }
            Request::RenameDeck { deck, name } => {
                let name = name.trim();
                if name.is_empty() || name.chars().count() > 100 { bail!("Enter a deck name"); }
                col.rename_deck(DeckId(deck.parse()?), name)?;
                Ok(json!(deck))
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

    let mut review = Review { collection: Some(col), profiles, active: None, browser: Vec::new() };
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
