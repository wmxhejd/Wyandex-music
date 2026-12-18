use serde::{Deserialize, Deserializer, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SearchAllResult {
    pub tracks: Vec<Track>,
    pub artists: Vec<Artist>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct YandexConfig {
    pub access_token: Option<String>,
    pub user_id: Option<String>,
    #[serde(default)]
    pub device_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct YandexResponse<T> {
    pub result: T,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct AccountStatusResult {
    pub account: Account,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Account {
    pub uid: u64,
    pub login: String,
    #[serde(rename = "displayName")]
    pub display_name: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadInfo {
    pub codec: String,
    pub bitrate_in_kbps: u32,
    pub download_info_url: String,
    pub direct: Option<bool>,
}

#[derive(Debug, Clone)]
pub struct FileInfoResult {
    pub urls: Vec<String>,
    pub codec: String,
    pub transport: String,
    pub key: Option<String>,
}

fn deserialize_track_id<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: Deserializer<'de>,
{
    let value: serde_json::Value = Deserialize::deserialize(deserializer)?;
    match value {
        serde_json::Value::Number(n) => Ok(n.to_string()),
        serde_json::Value::String(s) => Ok(s),
        _ => Err(serde::de::Error::custom("Track ID must be number or string")),
    }
}

fn deserialize_optional_track_id<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let value: Option<serde_json::Value> = Option::deserialize(deserializer)?;
    Ok(match value {
        Some(serde_json::Value::Number(n)) => Some(n.to_string()),
        Some(serde_json::Value::String(s)) => Some(s),
        _ => None,
    })
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct TrackAlbumStub {
    #[serde(default, deserialize_with = "deserialize_optional_track_id")]
    pub id: Option<String>,
    #[serde(rename = "coverUri")]
    pub cover_uri: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Track {
    #[serde(deserialize_with = "deserialize_track_id")]
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub artists: Vec<Artist>,
    #[serde(rename = "coverUri", default)]
    pub cover_uri: Option<String>,
    #[serde(rename = "durationMs", default)]
    pub duration_ms: u64,
    #[serde(
        rename = "albumId",
        default,
        deserialize_with = "deserialize_optional_track_id"
    )]
    pub album_id: Option<String>,
    #[serde(default, skip_serializing)]
    pub albums: Vec<TrackAlbumStub>,
}

impl Track {
    pub fn normalize_cover(mut self) -> Self {
        if self.cover_uri.is_none() {
            self.cover_uri = self.albums.first().and_then(|a| a.cover_uri.clone());
        }
        if self.album_id.is_none() {
            self.album_id = self.albums.first().and_then(|a| a.id.clone());
        }
        self
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Artist {
    #[serde(default)]
    pub id: u64,
    #[serde(default)]
    pub name: String,
    pub cover: Option<ArtistCover>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ArtistCover {
    pub uri: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ArtistBriefInfo {
    pub artist: ArtistDetails,
    pub popular_tracks: Vec<Track>,
    pub albums: Vec<Album>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ArtistDetails {
    pub id: u64,
    pub name: String,
    pub cover: Option<ArtistCover>,
    #[serde(default)]
    pub genres: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Album {
    pub id: u64,
    pub title: String,
    pub year: Option<u32>,
    #[serde(rename = "coverUri")]
    pub cover_uri: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RotorStationTracks {
    pub sequence: Vec<RotorSequenceItem>,
    #[serde(rename = "batchId")]
    pub batch_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RotorSequenceItem {
    #[serde(rename = "type")]
    pub item_type: Option<String>,
    pub track: Track,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RotorSessionResponse {
    pub radio_session_id: String,
    pub batch_id: String,
    pub sequence: Vec<RotorSequenceItem>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RotorSessionNewRequest {
    pub seeds: Vec<String>,
    #[serde(rename = "includeTracksInResponse")]
    pub include_tracks_in_response: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct LikedTracksResult {
    pub library: Library,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Library {
    pub tracks: Vec<LikedTrackItem>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct LikedTrackItem {
    #[serde(deserialize_with = "deserialize_track_id")]
    pub id: String,
    #[serde(
        rename = "albumId",
        default,
        deserialize_with = "deserialize_optional_track_id"
    )]
    pub album_id: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
    pub kind: u64,
    pub title: String,
    pub track_count: u32,
    pub cover: Option<PlaylistCover>,
    pub og_image: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistCover {
    pub uri: Option<String>,
    pub items_uri: Option<Vec<String>>,
    pub dir: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProviderLyrics {
    pub source: String,
    pub name: String,
    pub plain_lyrics: Option<String>,
    pub synced_lyrics: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LyricsResult {
    pub plain_lyrics: Option<String>,
    pub synced_lyrics: Option<String>,
    pub providers: Vec<ProviderLyrics>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HistoryBlock {
    pub context_type: String,
    pub context_title: String,
    pub context_cover: Option<String>,
    pub context_id: Option<String>,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HistoryDay {
    pub date: String,
    pub blocks: Vec<HistoryBlock>,
}

pub fn parse_positive_id(value: &serde_json::Value) -> Option<u64> {
    match value {
        serde_json::Value::Number(number) => number.as_u64(),
        serde_json::Value::String(text) => text.trim().parse::<u64>().ok(),
        _ => None,
    }
    .filter(|id| *id > 0)
}

#[cfg(test)]
mod positive_id_tests {
    use super::parse_positive_id;
    use serde_json::json;

    #[test]
    fn accepts_numeric_id() {
        assert_eq!(parse_positive_id(&json!(41052)), Some(41052));
    }

    #[test]
    fn accepts_string_id() {
        assert_eq!(parse_positive_id(&json!("41052")), Some(41052));
    }

    #[test]
    fn accepts_trimmed_string_id() {
        assert_eq!(parse_positive_id(&json!(" 41052 ")), Some(41052));
    }

    #[test]
    fn rejects_zero_id() {
        assert_eq!(parse_positive_id(&json!(0)), None);
        assert_eq!(parse_positive_id(&json!("0")), None);
    }

    #[test]
    fn rejects_invalid_id() {
        assert_eq!(parse_positive_id(&json!(null)), None);
        assert_eq!(parse_positive_id(&json!("")), None);
        assert_eq!(parse_positive_id(&json!("invalid")), None);
        assert_eq!(parse_positive_id(&json!(-1)), None);
        assert_eq!(parse_positive_id(&json!(12.5)), None);
        assert_eq!(parse_positive_id(&json!(false)), None);
    }
}
