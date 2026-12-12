use std::collections::{HashMap, HashSet};
use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use crate::models::{Track, YandexResponse};
use super::client::YandexApiClient;

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PlayEventInput {
    pub play_id: String,
    pub track_id: String,
    pub album_id: Option<String>,
    pub from: String,
    pub context: String,
    pub context_item: Option<String>,
    pub playlist_kind: Option<u64>,
    pub radio_session_id: Option<String>,
    pub batch_id: Option<String>,
    pub play_type: String,
    pub total_played_seconds: f64,
    pub end_position_seconds: f64,
    pub track_length_seconds: f64,
    pub add_tracks_to_player_time: String,
    pub start_timestamp: Option<String>,
    pub max_player_stage: Option<String>,
    pub seek: bool,
    pub pause: bool,
    pub is_repeated: bool,
    pub change_reason: Option<String>,
    pub is_live_playable_index: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PlayPayload {
    play_id: String,
    from: String,
    total_played_seconds: f64,
    end_position_seconds: f64,
    track_length_seconds: f64,
    timestamp: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    album_id: Option<String>,
    context: String,
    context_item: Option<String>,
    add_tracks_to_player_time: String,
    from_cache: bool,
    is_restored: bool,
    audio_auto: String,
    audio_output_name: String,
    audio_output_type: String,
    track_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    radio_session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    batch_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    is_from_autoflow: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    is_from_pumpkin: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    playlist_id: Option<String>,
    seek: bool,
    pause: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    start_timestamp: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max_player_stage: Option<String>,
    is_repeated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    change_reason: Option<String>,
    is_live_playable_index: bool,
}

fn payload_track_id_dbg(body: &PlaysRequestBody) -> &str {
    body.plays.first().map(|p| p.track_id.as_str()).unwrap_or("")
}

#[derive(Debug, Serialize)]
struct PlaysRequestBody {
    plays: Vec<PlayPayload>,
}

fn parse_track_value(item: &serde_json::Value) -> Option<Track> {
    let id = match &item["id"] {
        serde_json::Value::Number(n) => n.to_string(),
        serde_json::Value::String(s) => s.clone(),
        _ => return None,
    };
    let title = item["title"].as_str().unwrap_or("").to_string();
    if title.is_empty() {
        return None;
    }
    let duration_ms = item["durationMs"].as_u64().unwrap_or(0);
    let first_album = item["albums"].as_array().and_then(|a| a.first());
    let cover_uri = item["coverUri"]
        .as_str()
        .or_else(|| first_album.and_then(|a| a["coverUri"].as_str()))
        .map(|s| s.to_string());
    let album_id = first_album.and_then(|a| match &a["id"] {
        serde_json::Value::Number(n) => Some(n.to_string()),
        serde_json::Value::String(s) => Some(s.clone()),
        _ => None,
    });

    let artists = item["artists"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .map(|a| crate::models::Artist {
                    id: a["id"].as_u64().unwrap_or(0),
                    name: a["name"].as_str().unwrap_or("").to_string(),
                    cover: None,
                })
                .collect()
        })
        .unwrap_or_default();

    Some(Track {
        id,
        title,
        artists,
        cover_uri,
        duration_ms,
        album_id,
        albums: Vec::new(),
    })
}

impl YandexApiClient {
    pub async fn get_music_history(&self) -> Result<Vec<Track>, String> {
        let resp = self
            .get_query("/music-history", &[("fullModelsCount", "50")])
            .await?;

        let json: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("Failed to parse music history: {}", e))?;

        let tabs = json["result"]["historyTabs"]
            .as_array()
            .or_else(|| json["historyTabs"].as_array());

        let Some(tabs) = tabs else {
            return Ok(Vec::new());
        };

        let mut ordered_keys: Vec<String> = Vec::new();
        let mut seen_ids: HashSet<String> = HashSet::new();
        let mut resolved_map: HashMap<String, Track> = HashMap::new();
        let mut missing_ids: Vec<String> = Vec::new();

        for tab in tabs {
            let Some(items) = tab["items"].as_array() else {
                continue;
            };
            for block in items {
                let Some(tracks) = block["tracks"].as_array() else {
                    continue;
                };
                for entry in tracks {
                    let full_model = entry
                        .get("data")
                        .and_then(|d| d.get("fullModel"))
                        .or_else(|| entry.get("fullModel"))
                        .or_else(|| entry.get("track"));

                    if let Some(fm) = full_model {
                        if let Some(tr) = parse_track_value(fm) {
                            if seen_ids.insert(tr.id.clone()) {
                                ordered_keys.push(tr.id.clone());
                                resolved_map.insert(tr.id.clone(), tr);
                            }
                            continue;
                        }
                    }

                    let item_id = entry
                        .get("data")
                        .and_then(|d| d.get("itemId"))
                        .or_else(|| entry.get("itemId"))
                        .unwrap_or(entry);

                    let tid = match item_id.get("trackId").or_else(|| item_id.get("id")) {
                        Some(serde_json::Value::Number(n)) => Some(n.to_string()),
                        Some(serde_json::Value::String(s)) => Some(s.clone()),
                        _ => None,
                    };

                    if let Some(id_raw) = tid {
                        let clean_id = id_raw.split(':').next().unwrap_or(&id_raw).to_string();
                        if seen_ids.insert(clean_id.clone()) {
                            ordered_keys.push(clean_id.clone());
                            let album_id = match item_id.get("albumId") {
                                Some(serde_json::Value::Number(n)) => Some(n.to_string()),
                                Some(serde_json::Value::String(s)) => Some(s.clone()),
                                _ => None,
                            };
                            if let Some(aid) = album_id {
                                missing_ids.push(format!("{}:{}", clean_id, aid));
                            } else {
                                missing_ids.push(clean_id);
                            }
                        }
                    }

                    if ordered_keys.len() >= 150 {
                        break;
                    }
                }
                if ordered_keys.len() >= 150 {
                    break;
                }
            }
            if ordered_keys.len() >= 150 {
                break;
            }
        }

        for chunk in missing_ids.chunks(50) {
            let mut body = HashMap::new();
            body.insert("track-ids".to_string(), chunk.join(","));
            if let Ok(r) = self.post("/tracks", &body).await {
                if let Ok(wrapper) = r.json::<YandexResponse<Vec<Track>>>().await {
                    for t in wrapper.result {
                        let t = t.normalize_cover();
                        resolved_map.insert(t.id.clone(), t);
                    }
                }
            }
        }

        let result: Vec<Track> = ordered_keys
            .into_iter()
            .filter_map(|id| resolved_map.remove(&id))
            .collect();

        Ok(result)
    }

    pub async fn send_play(&self, uid: u64, input: PlayEventInput) -> Result<(), String> {
        let now_iso = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
        let clean_track_id = input
            .track_id
            .split(':')
            .next()
            .unwrap_or(&input.track_id)
            .trim()
            .to_string();

        let track_len = input.track_length_seconds.max(0.0);
        let mut total_played = input.total_played_seconds.max(0.0);
        let mut end_pos = input.end_position_seconds.max(0.0);

        if track_len > 0.0 {
            if (track_len - total_played).abs() < 0.5 {
                total_played = track_len;
            }
            if (track_len - end_pos).abs() < 0.5 {
                end_pos = track_len;
            }
        }

        let is_radio = input.context == "radio" || input.context == "vibe";
        let is_playlist = input.context == "playlist";

        let playlist_id = if is_playlist {
            input
                .playlist_kind
                .map(|k| format!("{}:{}", uid, k))
                .or(input.context_item.clone())
        } else {
            None
        };

        let context = if is_radio {
            "radio".to_string()
        } else {
            input.context.clone()
        };

        let context_item = if is_playlist {
            playlist_id.clone()
        } else if context == "search" || context == "other" {
            None
        } else if is_radio {
            Some(
                input
                    .context_item
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "user:onyourwave".to_string()),
            )
        } else {
            input.context_item.filter(|s| !s.is_empty())
        };

        let max_player_stage = if input.play_type == "start" {
            None
        } else {
            Some(
                input
                    .max_player_stage
                    .unwrap_or_else(|| "play".to_string()),
            )
        };

        let change_reason = match input.play_type.as_str() {
            "playing" => Some("in_progress".to_string()),
            "end" => input.change_reason.or_else(|| Some("other_track".to_string())),
            _ => None,
        };

        let payload = PlayPayload {
            play_id: input.play_id,
            from: input.from,
            total_played_seconds: total_played,
            end_position_seconds: end_pos,
            track_length_seconds: track_len,
            timestamp: now_iso.clone(),
            album_id: input.album_id.filter(|s| !s.is_empty()),
            context,
            context_item,
            add_tracks_to_player_time: input.add_tracks_to_player_time,
            from_cache: false,
            is_restored: false,
            audio_auto: "none".to_string(),
            audio_output_name: "Динамик".to_string(),
            audio_output_type: "Speaker".to_string(),
            track_id: clean_track_id,
            radio_session_id: if is_radio { input.radio_session_id } else { None },
            batch_id: if is_radio { input.batch_id } else { None },
            is_from_autoflow: if is_radio { Some(false) } else { None },
            is_from_pumpkin: if is_radio { Some(false) } else { None },
            playlist_id,
            seek: input.seek,
            pause: input.pause,
            start_timestamp: input.start_timestamp,
            max_player_stage,
            is_repeated: input.is_repeated,
            change_reason,
            is_live_playable_index: if is_radio { input.is_live_playable_index } else { false },
        };

        let body = PlaysRequestBody {
            plays: vec![payload],
        };

        let res = self
            .post_json_query_with_uid("/plays", &[("clientNow", now_iso.as_str())], &body, Some(uid))
            .await;

        if let Err(ref e) = res {
            eprintln!("[plays] error type={} track={} err={}", input.play_type, payload_track_id_dbg(&body), e);
        }
        res.map(|_| ())
    }
}
