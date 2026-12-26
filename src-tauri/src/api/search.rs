use crate::models::{Album, Artist, ArtistBriefInfo, ArtistCover, ArtistDetails, SearchAllResult, Track};
use super::client::YandexApiClient;

fn parse_track_item(
    item: &serde_json::Value,
    default_title: &str,
    default_artist: Option<&str>,
) -> Option<Track> {
    let id = match &item["id"] {
        serde_json::Value::Number(n) => n.to_string(),
        serde_json::Value::String(s) => s.clone(),
        _ => return None,
    };

    let title = item["title"].as_str().unwrap_or(default_title).to_string();
    let duration_ms = item["durationMs"].as_u64().unwrap_or(0);

    let first_album = item["albums"].as_array().and_then(|albums| albums.first());
    let cover_uri = item["coverUri"]
        .as_str()
        .or_else(|| first_album.and_then(|album| album["coverUri"].as_str()))
        .map(|s| s.to_string());
    let album_id = first_album.and_then(|album| match &album["id"] {
        serde_json::Value::Number(n) => Some(n.to_string()),
        serde_json::Value::String(s) => Some(s.clone()),
        _ => None,
    });

    let mut artists: Vec<Artist> = item["artists"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .map(|a| {
                    let artist_id = crate::models::parse_positive_id(&a["id"]).unwrap_or_default();
                    let artist_name = a["name"]
                        .as_str()
                        .unwrap_or(default_artist.unwrap_or(""))
                        .to_string();
                    let cover = a["cover"]["uri"].as_str().map(|uri| ArtistCover {
                        uri: Some(uri.to_string()),
                    });
                    Artist {
                        id: artist_id,
                        name: artist_name,
                        cover,
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    if artists.is_empty() {
        if let Some(fallback) = default_artist {
            artists.push(Artist {
                id: 0,
                name: fallback.to_string(),
                cover: None,
            });
        }
    }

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

fn parse_search_tracks(json: &serde_json::Value) -> Vec<Track> {
    let tracks_arr = json["result"]["tracks"]["results"]
        .as_array()
        .or_else(|| json["result"]["tracks"]["items"].as_array());

    tracks_arr
        .map(|items| {
            items
                .iter()
                .filter_map(|item| parse_track_item(item, "Без названия", Some("Неизвестный исполнитель")))
                .collect()
        })
        .unwrap_or_default()
}

impl YandexApiClient {
    pub async fn search_tracks(&self, query: &str, search_type: Option<&str>, page: Option<u32>) -> Result<Vec<Track>, String> {
        let search_type = search_type.unwrap_or("all");
        let page = page.unwrap_or(0);

        let tracks = self.search_tracks_once(query, search_type, page).await?;

        if page == 0 && tracks.is_empty() {
            for variant in crate::translit::query_variants(query) {
                let fallback = self.search_tracks_once(&variant, search_type, 0).await?;
                if !fallback.is_empty() {
                    return Ok(fallback);
                }
            }
        }

        Ok(tracks)
    }

    async fn search_tracks_once(&self, query: &str, search_type: &str, page: u32) -> Result<Vec<Track>, String> {
        let page_str = page.to_string();
        let response = self
            .get_query("/search", &[("text", query), ("type", search_type), ("page", page_str.as_str())])
            .await?;

        let text = response
            .text()
            .await
            .map_err(|e| format!("Failed to read search response: {}", e))?;

        let json: serde_json::Value = serde_json::from_str(&text)
            .map_err(|e| format!("Failed to parse search results: {}", e))?;

        Ok(parse_search_tracks(&json))
    }

    pub async fn search_all(&self, query: &str, page: Option<u32>) -> Result<SearchAllResult, String> {
        let page = page.unwrap_or(0);
        let primary = self.search_all_once(query, page).await?;

        if page > 0 || !primary.tracks.is_empty() || !primary.artists.is_empty() {
            return Ok(primary);
        }

        for variant in crate::translit::query_variants(query) {
            let fallback = self.search_all_once(&variant, 0).await?;
            if !fallback.tracks.is_empty() || !fallback.artists.is_empty() {
                return Ok(fallback);
            }
        }

        Ok(primary)
    }

    async fn search_all_once(&self, query: &str, page: u32) -> Result<SearchAllResult, String> {
        let page_str = page.to_string();
        let response = self
            .get_query("/search", &[("text", query), ("type", "all"), ("page", page_str.as_str())])
            .await?;

        let text = response
            .text()
            .await
            .map_err(|e| format!("Failed to read response text: {}", e))?;

        let json: serde_json::Value = serde_json::from_str(&text)
            .map_err(|e| format!("Failed to parse search JSON: {}", e))?;

        let tracks = parse_search_tracks(&json);

        let artists_arr = json["result"]["artists"]["results"]
            .as_array()
            .or_else(|| json["result"]["artists"]["items"].as_array());

        let artists: Vec<Artist> = artists_arr
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| {
                        let id = crate::models::parse_positive_id(&item["id"])?;

                        let name = item["name"].as_str().unwrap_or("").to_string();
                        if name.is_empty() {
                            return None;
                        }

                        let cover = item["cover"]["uri"].as_str().map(|uri| ArtistCover {
                            uri: Some(uri.to_string()),
                        });

                        Some(Artist { id, name, cover })
                    })
                    .collect()
            })
            .unwrap_or_default();

        Ok(SearchAllResult { tracks, artists })
    }

    pub async fn get_artist_brief_info(&self, artist_id: &str) -> Result<ArtistBriefInfo, String> {
        let response = self.get(&format!("/artists/{}/brief-info", artist_id)).await?;

        let json: serde_json::Value = response
            .json()
            .await
            .map_err(|e| format!("Failed to parse artist brief info: {}", e))?;

        let result = &json["result"];
        let artist_data = &result["artist"];
        let artist = ArtistDetails {
            id: crate::models::parse_positive_id(&artist_data["id"])
                .or_else(|| artist_id.trim().parse::<u64>().ok().filter(|id| *id > 0))
                .ok_or_else(|| "Invalid artist identifier".to_string())?,
            name: artist_data["name"].as_str().unwrap_or("").to_string(),
            cover: artist_data["cover"]["uri"].as_str().map(|uri| ArtistCover {
                uri: Some(uri.to_string()),
            }),
            genres: artist_data["genres"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|g| g.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default(),
        };

        let popular_tracks = result["popularTracks"]
            .as_array()
            .map(|tracks| {
                tracks
                    .iter()
                    .filter_map(|item| parse_track_item(item, "", None))
                    .collect()
            })
            .unwrap_or_default();

        let albums = result["albums"]
            .as_array()
            .map(|albums| {
                albums
                    .iter()
                    .map(|item| Album {
                        id: crate::models::parse_positive_id(&item["id"]).unwrap_or_default(),
                        title: item["title"].as_str().unwrap_or("").to_string(),
                        year: item["year"].as_u64().map(|y| y as u32),
                        cover_uri: item["coverUri"].as_str().map(|s| s.to_string()),
                    })
                    .collect()
            })
            .unwrap_or_default();

        Ok(ArtistBriefInfo {
            artist,
            popular_tracks,
            albums,
        })
    }

    pub async fn get_artist_tracks(&self, artist_id: &str, page: u32, page_size: u32) -> Result<Vec<Track>, String> {
        let page_str = page.to_string();
        let size_str = page_size.to_string();
        let resp = self
            .get_query(
                &format!("/artists/{}/tracks", artist_id),
                &[("page", page_str.as_str()), ("page-size", size_str.as_str())],
            )
            .await?;

        let json: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("JSON parse failed: {}", e))?;
        let Some(tracks_arr) = json["result"]["tracks"].as_array() else {
            return Ok(Vec::new());
        };

        let tracks: Vec<Track> = tracks_arr
            .iter()
            .filter_map(|item| parse_track_item(item, "", None))
            .collect();

        Ok(tracks)
    }

    pub async fn get_artist_albums(&self, artist_id: &str, page: u32, page_size: u32) -> Result<Vec<Album>, String> {
        let page_str = page.to_string();
        let size_str = page_size.to_string();
        let resp = self
            .get_query(
                &format!("/artists/{}/direct-albums", artist_id),
                &[("page", page_str.as_str()), ("page-size", size_str.as_str())],
            )
            .await?;

        let json: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("JSON parse failed: {}", e))?;

        let Some(albums_arr) = json["result"]["albums"].as_array() else {
            return Ok(Vec::new());
        };

        Ok(albums_arr
            .iter()
            .filter_map(|item| {
                let id = item["id"].as_u64()?;
                Some(Album {
                    id,
                    title: item["title"].as_str().unwrap_or("").to_string(),
                    year: item["year"].as_u64().map(|y| y as u32),
                    cover_uri: item["coverUri"].as_str().map(|s| s.to_string()),
                })
            })
            .collect())
    }
}
