use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};
use base64::Engine;
use base64::prelude::BASE64_STANDARD;
use hmac::{Hmac, Mac};
use serde::Deserialize;
use sha2::Sha256;
use crate::models::{LyricsResult, ProviderLyrics};
use super::client::YandexApiClient;

type HmacSha256 = Hmac<Sha256>;
const LYRICS_SECRET_KEY: &str = "uVNvVMAvdrvjtwN0VlhEt2";

fn clean_term(s: &str) -> String {
    let without_parentheses = s.split('(').next().unwrap_or(s);
    let without_brackets = without_parentheses.split('[').next().unwrap_or(without_parentheses);
    without_brackets
        .replace('ё', "е")
        .replace('Ё', "Е")
        .replace("feat.", "")
        .replace("ft.", "")
        .replace("prod.", "")
        .replace(['!', '?', '~'], "")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn normalize_for_match(s: &str) -> String {
    let cleaned = clean_term(s).to_lowercase();
    let latin = crate::translit::cyr_to_lat(&cleaned).replace("shch", "sch");
    latin
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn token_set(s: &str) -> HashSet<String> {
    normalize_for_match(s)
        .split_whitespace()
        .filter(|w| w.len() >= 2)
        .map(|w| w.to_string())
        .collect()
}

fn match_score(expected: &str, candidate: &str) -> bool {
    let exp_norm = normalize_for_match(expected);
    let cand_norm = normalize_for_match(candidate);
    if exp_norm.is_empty() || cand_norm.is_empty() {
        return false;
    }
    if exp_norm == cand_norm || cand_norm.contains(&exp_norm) || exp_norm.contains(&cand_norm) {
        return true;
    }
    let exp_tokens = token_set(expected);
    let cand_tokens = token_set(candidate);
    if exp_tokens.is_empty() || cand_tokens.is_empty() {
        return false;
    }
    let overlap = exp_tokens.intersection(&cand_tokens).count();
    let min_len = exp_tokens.len().min(cand_tokens.len());
    overlap > 0 && (overlap * 2 >= min_len)
}

fn matches_artist_and_title(
    expected_artist: &str,
    expected_title: &str,
    cand_artist: &str,
    cand_title: &str,
) -> bool {
    let artist_list: Vec<&str> = expected_artist
        .split(',')
        .map(|a| a.trim())
        .filter(|a| !a.is_empty())
        .collect();

    let artist_ok = if artist_list.is_empty() {
        false
    } else {
        artist_list
            .iter()
            .any(|a| match_score(a, cand_artist))
            || match_score(expected_artist, cand_artist)
    };

    artist_ok && match_score(expected_title, cand_title)
}

fn is_cjk_char(c: char) -> bool {
    matches!(
        c as u32,
        0x3040..=0x30FF | 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xAC00..=0xD7AF
    )
}

fn is_script_compatible(expected_artist: &str, expected_title: &str, lyrics: &str) -> bool {
    let expected_has_cjk = expected_artist.chars().any(is_cjk_char)
        || expected_title.chars().any(is_cjk_char);
    if expected_has_cjk {
        return true;
    }
    let mut alpha_count = 0usize;
    let mut cjk_count = 0usize;
    for c in lyrics.chars() {
        if c.is_alphabetic() {
            alpha_count += 1;
            if is_cjk_char(c) {
                cjk_count += 1;
            }
        }
    }
    if alpha_count == 0 {
        return false;
    }
    (cjk_count * 4) < alpha_count
}

fn sanitize_lrc(raw: &str) -> Option<String> {
    let mut valid_lines = Vec::new();
    let mut timestamp_count = 0;

    for line in raw.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }

        if t.starts_with("[ti:")
            || t.starts_with("[ar:")
            || t.starts_with("[al:")
            || t.starts_with("[by:")
            || t.starts_with("[offset:")
            || t.starts_with("[re:")
            || t.starts_with("[ve:")
            || t.starts_with("[length:")
        {
            continue;
        }

        if t.starts_with('[') && t.contains(']') {
            timestamp_count += 1;
            valid_lines.push(t.to_string());
        }
    }

    if timestamp_count >= 2 {
        Some(valid_lines.join("\n"))
    } else {
        None
    }
}

fn extract_plain_from_lrc(lrc: &str) -> String {
    let mut result = Vec::new();
    for line in lrc.lines() {
        if let Some(pos) = line.rfind(']') {
            let text = line[pos + 1..].trim();
            if !text.is_empty() {
                result.push(text);
            }
        }
    }
    result.join("\n")
}

fn lyrics_search_queries(
    clean_artist: &str,
    clean_title: &str,
    artist: &str,
    title: &str,
) -> Vec<String> {
    let cleaned = format!("{} {}", clean_artist, clean_title);
    let original = format!("{} {}", artist, title);
    if cleaned == original {
        vec![cleaned]
    } else {
        vec![cleaned, original]
    }
}

const LYRICS_SOURCES: [(&str, &str); 6] = [
    ("yandex", "Яндекс Музыка"),
    ("lrclib", "LRCLIB"),
    ("netease", "NetEase Cloud"),
    ("kugou", "KuGou Music"),
    ("karalyr", "Karalyr"),
    ("lyricsovh", "Lyrics.ovh"),
];

#[derive(Clone, Default)]
pub(crate) struct LyricsProgress {
    completed: [bool; 6],
    providers: [Option<ProviderLyrics>; 6],
}

impl LyricsProgress {
    fn record(
        &mut self,
        index: usize,
        plain: Option<String>,
        synced: Option<String>,
    ) {
        self.completed[index] = true;
        self.providers[index] = if plain.is_some() || synced.is_some() {
            let (source, name) = LYRICS_SOURCES[index];
            Some(ProviderLyrics {
                source: source.to_string(),
                name: name.to_string(),
                plain_lyrics: plain,
                synced_lyrics: synced,
            })
        } else {
            None
        };
    }

    fn has_synced(&self) -> bool {
        self.providers
            .iter()
            .flatten()
            .any(|provider| provider.synced_lyrics.is_some())
    }

    pub(crate) fn result(&self) -> LyricsResult {
        let mut providers: Vec<ProviderLyrics> =
            self.providers.iter().flatten().cloned().collect();

        let synced_lyrics = providers
            .iter()
            .find_map(|provider| provider.synced_lyrics.clone());

        let mut plain_lyrics = providers
            .iter()
            .find_map(|provider| provider.plain_lyrics.clone());

        if plain_lyrics.is_none() {
            if let Some(ref synced) = synced_lyrics {
                let extracted = extract_plain_from_lrc(synced);
                if !extracted.is_empty() {
                    plain_lyrics = Some(extracted);
                }
            }
        }

        providers.sort_by_key(|provider| {
            let sync_rank = if provider.synced_lyrics.is_some() { 0 } else { 1 };
            let src_rank = if provider.source == "yandex" { 0 } else { 1 };
            (sync_rank, src_rank)
        });

        LyricsResult {
            plain_lyrics,
            synced_lyrics,
            providers,
        }
    }

    pub(crate) fn ready_for(&self, preferred: &str) -> bool {
        let preferred_index = LYRICS_SOURCES
            .iter()
            .position(|(source, _)| *source == preferred);

        if let Some(index) = preferred_index {
            if self.providers[index]
                .as_ref()
                .is_some_and(|provider| provider.synced_lyrics.is_some())
            {
                return true;
            }

            if index < 5 && !self.completed[index] {
                return false;
            }
        }

        for index in 0..5 {
            if !self.completed[index] {
                return false;
            }

            if self.providers[index]
                .as_ref()
                .is_some_and(|provider| provider.synced_lyrics.is_some())
            {
                return true;
            }
        }

        false
    }
}

impl YandexApiClient {
    async fn fetch_yandex_lyrics(&self, track_id: &str) -> (Option<String>, Option<String>) {
        let clean_id = track_id.split(':').next().unwrap_or(track_id).trim();
        if clean_id.is_empty() {
            return (None, None);
        }

        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let data = format!("{}{}", clean_id, ts);
        let mut mac = HmacSha256::new_from_slice(LYRICS_SECRET_KEY.as_bytes()).expect("valid key");
        mac.update(data.as_bytes());
        let sign = BASE64_STANDARD.encode(mac.finalize().into_bytes());
        let ts_str = ts.to_string();

        if let Ok(resp) = self
            .get_query(
                &format!("/tracks/{}/lyrics", clean_id),
                &[
                    ("sign", sign.as_str()),
                    ("timeStamp", ts_str.as_str()),
                    ("format", "LRC"),
                ],
            )
            .await
        {
            if let Ok(json) = resp.json::<serde_json::Value>().await {
                let dl_url = json["result"]["downloadUrl"]
                    .as_str()
                    .or_else(|| json["downloadUrl"].as_str());
                if let Some(url) = dl_url {
                    if let Ok(txt_resp) = self
                        .client
                        .get(url)
                        .timeout(std::time::Duration::from_secs(4))
                        .send()
                        .await
                    {
                        if let Ok(raw) = txt_resp.text().await {
                            if let Some(clean_lrc) = sanitize_lrc(&raw) {
                                let plain = extract_plain_from_lrc(&clean_lrc);
                                return (Some(plain), Some(clean_lrc));
                            }
                            let trimmed = raw.trim().to_string();
                            if !trimmed.is_empty() {
                                return (Some(trimmed), None);
                            }
                        }
                    }
                }
            }
        }

        if let Ok(resp) = self
            .get_query(
                &format!("/tracks/{}/lyrics", clean_id),
                &[
                    ("sign", sign.as_str()),
                    ("timeStamp", ts_str.as_str()),
                    ("format", "TEXT"),
                ],
            )
            .await
        {
            if let Ok(json) = resp.json::<serde_json::Value>().await {
                let dl_url = json["result"]["downloadUrl"]
                    .as_str()
                    .or_else(|| json["downloadUrl"].as_str());
                if let Some(url) = dl_url {
                    if let Ok(txt_resp) = self
                        .client
                        .get(url)
                        .timeout(std::time::Duration::from_secs(4))
                        .send()
                        .await
                    {
                        if let Ok(raw) = txt_resp.text().await {
                            let trimmed = raw.trim().to_string();
                            if !trimmed.is_empty() {
                                return (Some(trimmed), None);
                            }
                        }
                    }
                }
            }
        }

        (None, None)
    }

    async fn fetch_lrclib(&self, artist: &str, title: &str, duration_secs: f64) -> (Option<String>, Option<String>) {
        let clean_artist = clean_term(artist);
        let clean_title = clean_term(title);

        let queries = lyrics_search_queries(
            &clean_artist,
            &clean_title,
            artist,
            title,
        );

        #[derive(Deserialize)]
        struct LrcItem {
            #[serde(rename = "trackName")]
            track_name: Option<String>,
            #[serde(rename = "artistName")]
            artist_name: Option<String>,
            duration: Option<f64>,
            #[serde(rename = "plainLyrics")]
            plain_lyrics: Option<String>,
            #[serde(rename = "syncedLyrics")]
            synced_lyrics: Option<String>,
        }

        let mut best_plain: Option<(f64, String)> = None;

        for q in queries {
            let resp = self
                .client
                .get("https://lrclib.net/api/search")
                .header("User-Agent", "wyandexmusic/0.2.0 (desktop)")
                .query(&[("q", &q)])
                .timeout(std::time::Duration::from_millis(6000))
                .send()
                .await;

            let Ok(r) = resp else { continue };
            if !r.status().is_success() {
                continue;
            }

            let Ok(items) = r.json::<Vec<LrcItem>>().await else { continue };

            let mut candidates: Vec<(f64, String, Option<String>)> = Vec::new();
            for item in items {
                let Some(ref cand_artist) = item.artist_name else { continue };
                let Some(ref cand_title) = item.track_name else { continue };
                if !matches_artist_and_title(artist, title, cand_artist, cand_title) {
                    continue;
                }
                let Some(cand_dur) = item.duration else { continue };
                let diff = (cand_dur - duration_secs).abs();
                if duration_secs > 0.0 && diff > 6.0 {
                    continue;
                }
                if let Some(s) = item.synced_lyrics {
                    if let Some(clean_s) = sanitize_lrc(&s) {
                        if is_script_compatible(artist, title, &clean_s) {
                            candidates.push((diff, clean_s, item.plain_lyrics));
                            continue;
                        }
                    }
                }
                if let Some(p) = item.plain_lyrics {
                    let trimmed = p.trim().to_string();
                    if trimmed.len() > 20 && is_script_compatible(artist, title, &trimmed) {
                        let replace = best_plain.as_ref().is_none_or(|(best_diff, _)| diff < *best_diff);
                        if replace {
                            best_plain = Some((diff, trimmed));
                        }
                    }
                }
            }

            candidates.sort_by(|a, b| a.0.total_cmp(&b.0));

            if let Some(best) = candidates.into_iter().next() {
                let plain = best
                    .2
                    .filter(|p| is_script_compatible(artist, title, p))
                    .or_else(|| Some(extract_plain_from_lrc(&best.1)));
                return (plain, Some(best.1));
            }
        }

        best_plain
            .map(|(_, plain)| (Some(plain), None))
            .unwrap_or((None, None))
    }

    async fn fetch_netease(&self, artist: &str, title: &str, duration_ms: u64) -> (Option<String>, Option<String>) {
        let clean_title = clean_term(title);
        let clean_artist = clean_term(artist);

        let queries = lyrics_search_queries(
            &clean_artist,
            &clean_title,
            artist,
            title,
        );

        #[derive(Deserialize)]
        struct SearchResp {
            result: Option<SearchResult>,
        }
        #[derive(Deserialize)]
        struct SearchResult {
            songs: Option<Vec<SongItem>>,
        }
        #[derive(Deserialize)]
        struct SongArtist {
            name: Option<String>,
        }
        #[derive(Deserialize)]
        struct SongItem {
            id: u64,
            name: Option<String>,
            #[serde(default)]
            artists: Vec<SongArtist>,
            dt: Option<u64>,
        }

        for q in queries {
            let s_resp = self
                .client
                .get("https://music.163.com/api/search/pc")
                .query(&[("s", &q), ("type", &"1".to_string()), ("limit", &"10".to_string())])
                .timeout(std::time::Duration::from_secs(3))
                .send()
                .await;

            let Ok(resp) = s_resp else { continue };
            let Ok(data) = resp.json::<SearchResp>().await else { continue };
            let Some(songs) = data.result.and_then(|r| r.songs) else { continue };

            let matched_song = songs.into_iter().find(|s| {
                let dur_ok = s
                    .dt
                    .map(|dt| duration_ms == 0 || (dt as i64 - duration_ms as i64).abs() <= 5000)
                    .unwrap_or(false);
                if !dur_ok {
                    return false;
                }
                let cand_title = s.name.as_deref().unwrap_or("");
                let cand_artists = s
                    .artists
                    .iter()
                    .filter_map(|a| a.name.as_deref())
                    .collect::<Vec<_>>()
                    .join(", ");
                matches_artist_and_title(artist, title, &cand_artists, cand_title)
            });

            let Some(song) = matched_song else { continue };

            let l_resp = self
                .client
                .get("https://music.163.com/api/song/lyric")
                .query(&[("id", &song.id.to_string()), ("lv", &"1".to_string())])
                .timeout(std::time::Duration::from_secs(3))
                .send()
                .await;

            let Ok(l_data_resp) = l_resp else { continue };
            #[derive(Deserialize)]
            struct LyricResp {
                lrc: Option<LrcNode>,
            }
            #[derive(Deserialize)]
            struct LrcNode {
                lyric: Option<String>,
            }

            if let Ok(l_data) = l_data_resp.json::<LyricResp>().await {
                if let Some(raw) = l_data.lrc.and_then(|l| l.lyric) {
                    if let Some(clean_lrc) = sanitize_lrc(&raw) {
                        if !is_script_compatible(artist, title, &clean_lrc) {
                            continue;
                        }
                        let plain = extract_plain_from_lrc(&clean_lrc);
                        return (Some(plain), Some(clean_lrc));
                    }
                }
            }
        }

        (None, None)
    }

    async fn fetch_kugou(&self, artist: &str, title: &str, duration_ms: u64) -> (Option<String>, Option<String>) {
        let clean_title = clean_term(title);
        let clean_artist = clean_term(artist);
        let keyword = format!("{} {}", clean_artist, clean_title);

        #[derive(Deserialize)]
        struct KgSearchResp {
            status: u32,
            candidates: Option<Vec<KgCandidate>>,
        }
        #[derive(Deserialize)]
        struct KgCandidate {
            id: String,
            accesskey: String,
            singer: Option<String>,
            song: Option<String>,
            duration: Option<u64>,
        }

        let s_url = "http://lyrics.kugou.com/search";
        let resp = self
            .client
            .get(s_url)
            .query(&[
                ("ver", "1"),
                ("man", "yes"),
                ("client", "pc"),
                ("keyword", &keyword),
                ("duration", &duration_ms.to_string()),
                ("hash", ""),
            ])
            .timeout(std::time::Duration::from_secs(3))
            .send()
            .await;

        let Ok(r) = resp else { return (None, None) };
        let Ok(data) = r.json::<KgSearchResp>().await else { return (None, None) };
        if data.status != 200 {
            return (None, None);
        }
        let Some(candidates) = data.candidates else { return (None, None) };

        let matched = candidates.into_iter().find(|c| {
            let cand_artist = c.singer.as_deref().unwrap_or("");
            let cand_title = c.song.as_deref().unwrap_or("");
            if !matches_artist_and_title(artist, title, cand_artist, cand_title) {
                return false;
            }
            if duration_ms > 0 {
                if let Some(d) = c.duration {
                    let cand_ms = if d < 10000 { d * 1000 } else { d };
                    if (cand_ms as i64 - duration_ms as i64).abs() > 5000 {
                        return false;
                    }
                } else {
                    return false;
                }
            }
            true
        });

        let Some(first) = matched else { return (None, None) };

        #[derive(Deserialize)]
        struct KgDownResp {
            status: u32,
            content: Option<String>,
        }

        let d_url = "http://lyrics.kugou.com/download";
        let d_resp = self
            .client
            .get(d_url)
            .query(&[
                ("ver", "1"),
                ("client", "pc"),
                ("id", &first.id),
                ("accesskey", &first.accesskey),
                ("fmt", "lrc"),
                ("charset", "utf8"),
            ])
            .timeout(std::time::Duration::from_secs(3))
            .send()
            .await;

        let Ok(dr) = d_resp else { return (None, None) };
        let Ok(ddata) = dr.json::<KgDownResp>().await else { return (None, None) };
        if ddata.status != 200 {
            return (None, None);
        }
        let Some(b64) = ddata.content else { return (None, None) };

        if let Ok(bytes) = BASE64_STANDARD.decode(b64.trim()) {
            if let Ok(raw_lrc) = String::from_utf8(bytes) {
                if let Some(clean_lrc) = sanitize_lrc(&raw_lrc) {
                    if !is_script_compatible(artist, title, &clean_lrc) {
                        return (None, None);
                    }
                    let plain = extract_plain_from_lrc(&clean_lrc);
                    return (Some(plain), Some(clean_lrc));
                }
            }
        }

        (None, None)
    }

    async fn fetch_karalyr(&self, artist: &str, title: &str, duration_secs: f64) -> (Option<String>, Option<String>) {
        let clean_title = clean_term(title);
        let clean_artist = clean_term(artist);
        let dur_int = duration_secs.round() as u64;

        #[derive(Deserialize)]
        struct KlResponse {
            #[serde(rename = "trackName")]
            track_name: Option<String>,
            #[serde(rename = "artistName")]
            artist_name: Option<String>,
            duration: Option<f64>,
            #[serde(rename = "plainLyrics")]
            plain_lyrics: Option<String>,
            #[serde(rename = "syncedLyrics")]
            synced_lyrics: Option<String>,
        }

        let resp = self
            .client
            .get("https://karalyr.com/api/get")
            .query(&[
                ("track_name", clean_title.as_str()),
                ("artist_name", clean_artist.as_str()),
                ("duration", &dur_int.to_string()),
            ])
            .timeout(std::time::Duration::from_secs(3))
            .send()
            .await;

        if let Ok(r) = resp {
            if r.status().is_success() {
                if let Ok(data) = r.json::<KlResponse>().await {
                    if let (Some(ca), Some(ct)) = (data.artist_name.as_deref(), data.track_name.as_deref()) {
                        if !matches_artist_and_title(artist, title, ca, ct) {
                            return (None, None);
                        }
                    }
                    if let Some(cd) = data.duration {
                        if duration_secs > 0.0 && (cd - duration_secs).abs() > 5.0 {
                            return (None, None);
                        }
                    }
                    let synced = data
                        .synced_lyrics
                        .as_deref()
                        .and_then(sanitize_lrc)
                        .filter(|s| is_script_compatible(artist, title, s));
                    let plain = data
                        .plain_lyrics
                        .filter(|p| is_script_compatible(artist, title, p));
                    if synced.is_some() || plain.is_some() {
                        return (plain, synced);
                    }
                }
            }
        }

        (None, None)
    }

    async fn fetch_lyricsovh(&self, artist: &str, title: &str) -> Option<String> {
        let clean_title = clean_term(title);
        let clean_artist = clean_term(artist);
        let mut parsed = url::Url::parse("https://api.lyrics.ovh/v1").ok()?;
        parsed
            .path_segments_mut()
            .ok()?
            .push(&clean_artist)
            .push(&clean_title);

        #[derive(Deserialize)]
        struct OvhResp {
            lyrics: Option<String>,
        }

        let resp = self
            .client
            .get(parsed)
            .timeout(std::time::Duration::from_millis(800))
            .send()
            .await
            .ok()?;

        if !resp.status().is_success() {
            return None;
        }

        let data: OvhResp = resp.json().await.ok()?;
        let txt = data.lyrics?.trim().to_string();
        if txt.len() > 30 && is_script_compatible(artist, title, &txt) {
            Some(txt)
        } else {
            None
        }
    }

    pub async fn get_lyrics(
        &self,
        track_id: &str,
        artist: &str,
        title: &str,
        duration_ms: u64,
    ) -> Result<LyricsResult, String> {
        self.get_lyrics_with_progress(
            track_id,
            artist,
            title,
            duration_ms,
            |_| {},
        )
        .await
    }

    pub(crate) async fn get_lyrics_with_progress<F>(
        &self,
        track_id: &str,
        artist: &str,
        title: &str,
        duration_ms: u64,
        on_progress: F,
    ) -> Result<LyricsResult, String>
    where
        F: Fn(LyricsProgress) + Send + Sync,
    {
        let duration_secs = (duration_ms as f64) / 1000.0;
        let progress = std::sync::Mutex::new(LyricsProgress::default());

        let publish = |index: usize, value: (Option<String>, Option<String>)| {
            let snapshot = {
                let mut state = progress
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());

                state.record(index, value.0, value.1);

                if state.has_synced() && !state.completed.iter().all(|done| *done) {
                    Some(state.clone())
                } else {
                    None
                }
            };

            if let Some(snapshot) = snapshot {
                on_progress(snapshot);
            }
        };

        tokio::join!(
            async {
                let value = tokio::time::timeout(
                    std::time::Duration::from_millis(5000),
                    self.fetch_yandex_lyrics(track_id),
                )
                .await
                .unwrap_or((None, None));
                publish(0, value);
            },
            async {
                let value = self.fetch_lrclib(artist, title, duration_secs).await;
                publish(1, value);
            },
            async {
                let value = tokio::time::timeout(
                    std::time::Duration::from_millis(3500),
                    self.fetch_netease(artist, title, duration_ms),
                )
                .await
                .unwrap_or((None, None));
                publish(2, value);
            },
            async {
                let value = tokio::time::timeout(
                    std::time::Duration::from_millis(3500),
                    self.fetch_kugou(artist, title, duration_ms),
                )
                .await
                .unwrap_or((None, None));
                publish(3, value);
            },
            async {
                let value = tokio::time::timeout(
                    std::time::Duration::from_millis(2500),
                    self.fetch_karalyr(artist, title, duration_secs),
                )
                .await
                .unwrap_or((None, None));
                publish(4, value);
            },
            async {
                let value = tokio::time::timeout(
                    std::time::Duration::from_millis(2000),
                    self.fetch_lyricsovh(artist, title),
                )
                .await
                .unwrap_or(None);
                publish(5, (value, None));
            },
        );

        let result = progress
            .into_inner()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        Ok(result.result())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_term_strips_decorations() {
        assert_eq!(clean_term("Song (Remastered 2011)"), "Song");
        assert_eq!(clean_term("Song [Live]"), "Song");
        assert_eq!(clean_term("Ёлка"), "Елка");
        assert_eq!(clean_term("Artist  feat.   Other "), "Artist Other");
        assert_eq!(clean_term("  Loud!!!  "), "Loud");
    }

    #[test]
    fn sanitize_lrc_requires_at_least_two_timed_lines() {
        assert_eq!(sanitize_lrc("[00:01.00]one"), None);
        assert_eq!(sanitize_lrc("no timestamps at all"), None);
        assert!(sanitize_lrc("[00:01.00]one\n[00:02.00]two").is_some());
    }

    #[test]
    fn sanitize_lrc_drops_meta_tags() {
        let raw = "[ar:A]\n[ti:T]\n[offset:100]\n[00:01.00]one\n[00:02.00]two";
        let clean = sanitize_lrc(raw).expect("two timed lines must survive");
        assert!(!clean.contains("[ar:"));
        assert!(!clean.contains("[offset:"));
        assert!(clean.contains("[00:01.00]one"));
    }

    #[test]
    fn extract_plain_from_lrc_keeps_only_text() {
        let out = extract_plain_from_lrc("[00:01.00]one\n[00:02.00]two\n[00:03.00]");
        assert_eq!(out, "one\ntwo");
    }

    #[test]
    fn strict_match_handles_translit_and_rejects_mismatch() {
        assert!(matches_artist_and_title("Сати Акура", "Ночь", "Sati Akura", "Noch"));
        assert!(!matches_artist_and_title("Сати Акура", "Ночь", "Other Artist", "Noch"));
        assert!(!matches_artist_and_title("Сати Акура", "Ночь", "Sati Akura", "Completely Different"));
    }

    #[test]
    fn script_check_rejects_unexpected_kanji() {
        assert!(!is_script_compatible("Сати Акура", "Трек", "[00:01.00]日本語の歌詞テスト\n[00:02.00]漢字ばかり"));
        assert!(is_script_compatible("Сати Акура", "Трек", "[00:01.00]Обычный русский текст\n[00:02.00]Вторая строка"));
    }
}

#[cfg(test)]
mod progressive_lyrics_tests {
    use super::*;

    fn synced(value: &str) -> Option<String> {
        Some(format!("[00:01.00]{}\n[00:02.00]next", value))
    }

    fn plain(value: &str) -> Option<String> {
        Some(value.to_string())
    }

    #[test]
    fn identical_queries_are_not_repeated() {
        assert_eq!(
            lyrics_search_queries("Artist", "Song", "Artist", "Song"),
            vec!["Artist Song"]
        );
    }

    #[test]
    fn different_queries_remain_available() {
        assert_eq!(
            lyrics_search_queries("Artist", "Song", "Artist", "Song (Live)"),
            vec!["Artist Song", "Artist Song (Live)"]
        );
    }

    #[test]
    fn empty_progress_is_not_ready() {
        let state = LyricsProgress::default();
        assert!(!state.has_synced());
        assert!(!state.ready_for("lrclib"));
        assert!(state.result().providers.is_empty());
    }

    #[test]
    fn preferred_lrclib_can_be_used_immediately() {
        let mut state = LyricsProgress::default();
        state.record(1, plain("LRCLIB"), synced("LRCLIB"));
        assert!(state.ready_for("lrclib"));
        assert_eq!(state.result().providers.len(), 1);
        assert_eq!(state.result().providers[0].source, "lrclib");
    }

    #[test]
    fn preferred_yandex_can_be_used_immediately() {
        let mut state = LyricsProgress::default();
        state.record(0, plain("Yandex"), synced("Yandex"));
        assert!(state.ready_for("yandex"));
    }

    #[test]
    fn pending_preferred_provider_is_respected() {
        let mut state = LyricsProgress::default();
        state.record(1, plain("LRCLIB"), synced("LRCLIB"));
        assert!(!state.ready_for("yandex"));
        state.record(0, None, None);
        assert!(state.ready_for("yandex"));
    }

    #[test]
    fn pending_lower_priority_sources_do_not_block_lrclib() {
        let mut state = LyricsProgress::default();
        state.record(0, None, None);
        state.record(1, plain("LRCLIB"), synced("LRCLIB"));
        assert!(state.ready_for("yandex"));
        assert!(state.ready_for("lrclib"));
        assert!(!state.completed[5]);
    }

    #[test]
    fn preferred_netease_is_respected() {
        let mut state = LyricsProgress::default();
        state.record(0, None, None);
        state.record(1, plain("LRCLIB"), synced("LRCLIB"));
        assert!(!state.ready_for("netease"));
        state.record(2, plain("NetEase"), synced("NetEase"));
        assert!(state.ready_for("netease"));
    }

    #[test]
    fn plain_only_source_does_not_block_karaoke() {
        let mut state = LyricsProgress::default();
        state.record(0, None, None);
        state.record(1, plain("LRCLIB"), synced("LRCLIB"));
        assert!(state.ready_for("lyricsovh"));
    }

    #[test]
    fn plain_result_does_not_override_future_karaoke() {
        let mut state = LyricsProgress::default();
        state.record(5, plain("OVH"), None);
        assert!(!state.ready_for("lyricsovh"));
        assert!(!state.has_synced());
    }

    #[test]
    fn fallback_waits_for_higher_priority_sources() {
        let mut state = LyricsProgress::default();
        state.record(0, None, None);
        state.record(2, plain("NetEase"), synced("NetEase"));
        assert!(!state.ready_for("yandex"));
        state.record(1, None, None);
        assert!(state.ready_for("yandex"));
    }

    #[test]
    fn provider_order_is_independent_of_arrival_order() {
        let mut state = LyricsProgress::default();
        state.record(5, plain("OVH"), None);
        state.record(3, plain("KuGou"), synced("KuGou"));
        state.record(1, plain("LRCLIB"), synced("LRCLIB"));
        state.record(0, plain("Yandex"), synced("Yandex"));

        let result = state.result();
        let names: Vec<_> = result.providers
            .iter()
            .map(|provider| provider.source.as_str())
            .collect();

        assert_eq!(
            names,
            vec!["yandex", "lrclib", "kugou", "lyricsovh"]
        );
        assert_eq!(result.synced_lyrics, synced("Yandex"));
        assert_eq!(result.plain_lyrics, plain("Yandex"));
    }

    #[test]
    fn synchronized_results_sort_before_plain_yandex() {
        let mut state = LyricsProgress::default();
        state.record(0, plain("Yandex"), None);
        state.record(1, plain("LRCLIB"), synced("LRCLIB"));

        let result = state.result();

        assert_eq!(result.providers[0].source, "lrclib");
        assert_eq!(result.providers[1].source, "yandex");
        assert_eq!(result.synced_lyrics, synced("LRCLIB"));
        assert_eq!(result.plain_lyrics, plain("Yandex"));
        assert!(state.ready_for("yandex"));
    }

    #[test]
    fn plain_lyrics_can_be_extracted_from_timestamps() {
        let mut state = LyricsProgress::default();
        state.record(4, None, synced("First"));

        assert_eq!(
            state.result().plain_lyrics,
            Some("First\nnext".to_string())
        );
    }

    #[test]
    fn all_six_sources_remain_available() {
        let mut state = LyricsProgress::default();

        for index in 0..5 {
            state.record(index, plain("Text"), synced("Text"));
        }

        state.record(5, plain("OVH"), None);

        let result = state.result();
        assert_eq!(result.providers.len(), 6);

        for (source, _) in LYRICS_SOURCES {
            assert!(result.providers.iter().any(|provider| {
                provider.source == source
            }));
        }
    }

    #[test]
    fn late_results_do_not_mutate_early_snapshot() {
        let mut state = LyricsProgress::default();
        state.record(1, plain("LRCLIB"), synced("LRCLIB"));

        let early = state.clone();

        state.record(5, plain("OVH"), None);
        state.record(2, plain("NetEase"), synced("NetEase"));

        assert_eq!(early.result().providers.len(), 1);
        assert_eq!(state.result().providers.len(), 3);
    }

    #[test]
    fn all_empty_providers_return_empty_result() {
        let mut state = LyricsProgress::default();

        for index in 0..6 {
            state.record(index, None, None);
        }

        let result = state.result();

        assert!(result.providers.is_empty());
        assert!(result.plain_lyrics.is_none());
        assert!(result.synced_lyrics.is_none());
        assert!(!state.ready_for("yandex"));
    }
}
