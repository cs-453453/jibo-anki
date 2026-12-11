// SPDX-License-Identifier: AGPL-3.0-or-later
use std::path::Path;
use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;

#[derive(Serialize)]
pub struct Side {
    pub text: String,
    pub visuals: Vec<Visual>,
    pub audio: Vec<String>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Visual {
    Image { file: String },
    Math { tex: String },
}

static VISUAL: LazyLock<Regex> = LazyLock::new(|| Regex::new(
    r#"(?is)\\\((.*?)\\\)|\\\[(.*?)\\\]|<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>"#
).unwrap());
static AUDIO: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\[sound:([^\]\r\n]+)\]").unwrap());

fn filename(value: &str, extensions: &[&str]) -> Option<String> {
    let decoded = htmlescape::decode_html(value).unwrap_or_else(|_| value.to_owned());
    let value = decoded.trim();
    if value.is_empty() || value.len() > 255 || value.contains(['/', '\\', ':']) ||
        value.chars().any(char::is_control) {
        return None;
    }
    let extension = Path::new(value).extension()?.to_str()?.to_ascii_lowercase();
    extensions.contains(&extension.as_str()).then(|| value.to_owned())
}

pub fn side(html: &str, fallback: &str) -> Side {
    let mut visuals = Vec::new();
    let plain = VISUAL.replace_all(html, |captures: &regex::Captures| {
        if visuals.len() >= 20 {
            return " ";
        }
        if let Some(tex) = captures.get(1).or_else(|| captures.get(2)) {
            let tex = htmlescape::decode_html(tex.as_str()).unwrap_or_else(|_| tex.as_str().to_owned());
            if tex.len() <= 4096 && !tex.trim().is_empty() {
                visuals.push(Visual::Math { tex });
            }
        } else if let Some(file) = (3..=5).find_map(|i| captures.get(i))
            .and_then(|value| filename(value.as_str(), &["png", "jpg", "jpeg", "gif", "webp", "svg"])) {
            visuals.push(Visual::Image { file });
        }
        " "
    });
    let audio = AUDIO.captures_iter(html).filter_map(|capture| {
        filename(&capture[1], &["mp3", "wav", "ogg", "m4a", "aac", "opus", "flac"])
    }).take(20).collect::<Vec<_>>();
    let text = super::text(&plain, if visuals.is_empty() && audio.is_empty() { fallback } else { "" });
    Side { text, visuals, audio }
}
