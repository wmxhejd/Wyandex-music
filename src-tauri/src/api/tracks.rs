use std::collections::HashMap;
use crate::models::{LikedTracksResult, Track, YandexResponse};
use super::client::YandexApiClient;

const MAX_LIKED_TRACK_BATCH: usize = 100;

fn build_liked_track_batch_ids(
    items: &[crate::models::LikedTrackItem],
) -> Result<Vec<String>, String> {
    if items.is_empty() || items.len() > MAX_LIKED_TRACK_BATCH {
        return Err("Invalid liked track batch size".to_string());
    }

    let valid_id = |value: &str| {
        !value.is_empty()
            && value.len() <= 128
            && !value.chars().any(|c| {
                c.is_whitespace() || c.is_control() || c == ',' || c == ':'
            })
    };

    items
        .iter()
        .map(|item| {
            if !valid_id(&item.id) {
                return Err("Invalid liked track ID".to_string());
            }

            match item.album_id.as_deref() {
                Some(album_id) if valid_id(album_id) => {
                    Ok(format!("{}:{}", item.id, album_id))
                }
                Some(_) => Err("Invalid liked track album ID".to_string()),
                None => Ok(item.id.clone()),
            }
        })
        .collect()
}

impl YandexApiClient {
    pub async fn get_liked_track_index(
        &self,
        uid: u64,
    ) -> Result<Vec<crate::models::LikedTrackItem>, String> {
        let response = self.get(&format!("/users/{}/likes/tracks", uid)).await?;
        let wrapper: YandexResponse<LikedTracksResult> = response
            .json()
            .await
            .map_err(|e| format!("Failed to parse liked tracks: {}", e))?;

        Ok(wrapper.result.library.tracks)
    }

    pub async fn get_liked_track_ids(&self, uid: u64) -> Result<Vec<String>, String> {
        Ok(self
            .get_liked_track_index(uid)
            .await?
            .into_iter()
            .map(|item| item.id)
            .collect())
    }

    async fn fetch_liked_track_metadata(
        &self,
        track_ids: &[String],
    ) -> Result<Vec<Track>, String> {
        let mut body = HashMap::new();
        body.insert("track-ids".to_string(), track_ids.join(","));

        let response = self.post("/tracks", &body).await?;
        let wrapper: YandexResponse<Vec<Track>> = response
            .json()
            .await
            .map_err(|e| format!("Failed to parse track metadata: {}", e))?;

        Ok(wrapper
            .result
            .into_iter()
            .map(|track| track.normalize_cover())
            .collect())
    }

    pub async fn get_liked_track_batch(
        &self,
        items: &[crate::models::LikedTrackItem],
    ) -> Result<Vec<Track>, String> {
        let track_ids = build_liked_track_batch_ids(items)?;
        self.fetch_liked_track_metadata(&track_ids).await
    }

    pub async fn get_liked_tracks(&self, uid: u64) -> Result<Vec<Track>, String> {
        let track_ids: Vec<String> = self
            .get_liked_track_index(uid)
            .await?
            .into_iter()
            .map(|item| {
                if let Some(album_id) = item.album_id {
                    format!("{}:{}", item.id, album_id)
                } else {
                    item.id
                }
            })
            .collect();

        let mut all_tracks = Vec::new();

        for chunk in track_ids.chunks(MAX_LIKED_TRACK_BATCH) {
            all_tracks.extend(self.fetch_liked_track_metadata(chunk).await?);
        }

        Ok(all_tracks)
    }

    pub async fn like_track(&self, uid: u64, track_id: &str) -> Result<(), String> {
        let clean_id = track_id.split(':').next().unwrap_or(track_id).trim();
        let mut body = HashMap::new();
        body.insert("track-ids".to_string(), clean_id.to_string());

        self.post(&format!("/users/{}/likes/tracks/add-multiple", uid), &body).await?;
        Ok(())
    }

    pub async fn unlike_track(&self, uid: u64, track_id: &str) -> Result<(), String> {
        let clean_id = track_id.split(':').next().unwrap_or(track_id).trim();
        let mut body = HashMap::new();
        body.insert("track-ids".to_string(), clean_id.to_string());

        self.post(&format!("/users/{}/likes/tracks/remove", uid), &body).await?;
        Ok(())
    }

    pub async fn check_is_liked(&self, uid: u64, track_id: &str) -> Result<bool, String> {
        let clean_id = track_id.split(':').next().unwrap_or(track_id).trim();
        let response = self.get(&format!("/users/{}/likes/tracks", uid)).await?;
        let wrapper: YandexResponse<LikedTracksResult> = response
            .json()
            .await
            .map_err(|e| format!("Failed to parse liked tracks: {}", e))?;

        Ok(wrapper.result.library.tracks.iter().any(|t| t.id == clean_id))
    }
}

#[cfg(test)]
mod liked_track_batch_tests {
    use super::{build_liked_track_batch_ids, MAX_LIKED_TRACK_BATCH};
    use crate::models::LikedTrackItem;

    fn item(id: &str, album_id: Option<&str>) -> LikedTrackItem {
        LikedTrackItem {
            id: id.to_string(),
            album_id: album_id.map(str::to_string),
        }
    }

    #[test]
    fn formats_tracks_with_and_without_album_ids() {
        let items = vec![
            item("123", Some("456")),
            item("789", None),
            item("321", Some("654")),
        ];

        let result = build_liked_track_batch_ids(&items).unwrap();

        assert_eq!(result, vec!["123:456", "789", "321:654"]);
    }

    #[test]
    fn preserves_input_order_and_duplicates() {
        let items = vec![
            item("9", None),
            item("2", Some("7")),
            item("9", None),
            item("2", Some("8")),
        ];

        let result = build_liked_track_batch_ids(&items).unwrap();

        assert_eq!(result, vec!["9", "2:7", "9", "2:8"]);
    }

    #[test]
    fn accepts_first_page_of_twenty_five() {
        let items: Vec<_> = (1..=25)
            .map(|id| item(&id.to_string(), None))
            .collect();

        let result = build_liked_track_batch_ids(&items).unwrap();

        assert_eq!(result.len(), 25);
        assert_eq!(result.first().unwrap(), "1");
        assert_eq!(result.last().unwrap(), "25");
    }

    #[test]
    fn accepts_maximum_batch_size() {
        let items: Vec<_> = (1..=MAX_LIKED_TRACK_BATCH)
            .map(|id| item(&id.to_string(), Some("7")))
            .collect();

        let result = build_liked_track_batch_ids(&items).unwrap();

        assert_eq!(result.len(), MAX_LIKED_TRACK_BATCH);
    }

    #[test]
    fn rejects_oversized_batch() {
        let items: Vec<_> = (0..=MAX_LIKED_TRACK_BATCH)
            .map(|id| item(&id.to_string(), None))
            .collect();

        assert!(build_liked_track_batch_ids(&items).is_err());
    }

    #[test]
    fn rejects_empty_batch() {
        assert!(build_liked_track_batch_ids(&[]).is_err());
    }

    #[test]
    fn rejects_malformed_track_ids() {
        for id in ["", " ", "1,2", "1:2", "1\n2", "1\t2", " 123"] {
            assert!(build_liked_track_batch_ids(&[item(id, None)]).is_err());
        }

        let long_id = "1".repeat(129);
        assert!(build_liked_track_batch_ids(&[item(&long_id, None)]).is_err());
    }

    #[test]
    fn rejects_malformed_album_ids() {
        for id in ["", " ", "1,2", "1:2", "1\n2", "1\t2"] {
            assert!(
                build_liked_track_batch_ids(&[item("1", Some(id))]).is_err()
            );
        }
    }

    #[test]
    fn serializes_index_with_frontend_album_id_name() {
        let value = serde_json::to_value(item("123", Some("456"))).unwrap();

        assert_eq!(value["id"], "123");
        assert_eq!(value["albumId"], "456");
        assert!(value.get("album_id").is_none());
    }

    #[test]
    fn accepts_numeric_and_string_ids_from_index() {
        let first: LikedTrackItem = serde_json::from_str(
            r#"{"id":123,"albumId":456}"#,
        )
        .unwrap();

        let second: LikedTrackItem = serde_json::from_str(
            r#"{"id":"789","albumId":"321"}"#,
        )
        .unwrap();

        let third: LikedTrackItem = serde_json::from_str(
            r#"{"id":"333"}"#,
        )
        .unwrap();

        let result = build_liked_track_batch_ids(&[first, second, third]).unwrap();

        assert_eq!(result, vec!["123:456", "789:321", "333"]);
    }
}
