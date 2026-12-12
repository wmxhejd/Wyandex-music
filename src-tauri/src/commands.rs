use tauri::{Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
use crate::api::{save_config, YandexApiClient};
use crate::models::{LyricsResult, YandexConfig};
use crate::AppState;

const YANDEX_OAUTH_URL: &str = "https://oauth.yandex.ru/authorize?response_type=token&display=popup&scope=music%3Acontent&scope=music%3Aread&scope=music%3Awrite&client_id=97fe03033fa34407ac9bcf91d5afed5b&redirect_uri=music-application%3A%2F%2Fdesktop%2Foauth&origin=music_desktop&language=ru";

fn client_from_state(state: &State<'_, AppState>) -> Result<YandexApiClient, String> {
    let cfg = state.config.lock().unwrap();
    let token = cfg.access_token.clone().ok_or("Not authenticated")?;
    let device_id = cfg
        .device_id
        .clone()
        .unwrap_or_else(|| "desktop".to_string());
    Ok(YandexApiClient::with_client(
        state.http_client.clone(),
        token,
        device_id,
    ))
}

fn client_and_uid(state: &State<'_, AppState>) -> Result<(YandexApiClient, u64), String> {
    let cfg = state.config.lock().unwrap();
    let token = cfg.access_token.clone().ok_or("Not authenticated")?;
    let uid = cfg
        .user_id
        .as_ref()
        .ok_or("User ID not found")?
        .parse::<u64>()
        .map_err(|e| format!("Invalid user ID: {}", e))?;
    let device_id = cfg
        .device_id
        .clone()
        .unwrap_or_else(|| "desktop".to_string());
    Ok((
        YandexApiClient::with_client(state.http_client.clone(), token, device_id),
        uid,
    ))
}

#[tauri::command]
pub async fn open_auth_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("yandex-auth") {
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }

    let app_handle = app.clone();

    let _auth_window = WebviewWindowBuilder::new(
        &app,
        "yandex-auth",
        WebviewUrl::External(YANDEX_OAUTH_URL.parse().unwrap()),
    )
    .title("Вход в Яндекс")
    .inner_size(520.0, 720.0)
    .center()
    .resizable(false)
    .on_navigation(move |url| {
        let url_str = url.as_str();

        if url_str.contains("access_token=") {
            let token_opt = url_str
                .split('#')
                .nth(1)
                .and_then(|fragment| {
                    fragment
                        .split('&')
                        .find(|param| param.starts_with("access_token="))
                        .map(|param| param.trim_start_matches("access_token=").to_string())
                })
                .or_else(|| {
                    url_str.split('?').nth(1).and_then(|query| {
                        query
                            .split('&')
                            .find(|param| param.starts_with("access_token="))
                            .map(|param| param.trim_start_matches("access_token=").to_string())
                    })
                });

            if let Some(token) = token_opt {
                let app_clone = app_handle.clone();

                tauri::async_runtime::spawn(async move {
                    let (http_client, device_id) = if let Some(st) = app_clone.try_state::<AppState>() {
                        let dev = st
                            .config
                            .lock()
                            .unwrap()
                            .device_id
                            .clone()
                            .unwrap_or_else(|| "desktop".to_string());
                        (st.http_client.clone(), dev)
                    } else {
                        (crate::api::client::build_http_client(), "desktop".to_string())
                    };

                    let api_client =
                        YandexApiClient::with_client(http_client, token.clone(), device_id.clone());

                    let user_id = if let Ok(account) = api_client.get_account_status().await {
                        Some(account.uid.to_string())
                    } else {
                        None
                    };

                    let config = YandexConfig {
                        access_token: Some(token.clone()),
                        user_id: user_id.clone(),
                        device_id: Some(device_id),
                    };

                    if save_config(&config).is_ok() {
                        if let Some(state) = app_clone.try_state::<AppState>() {
                            *state.api_client.lock().unwrap() = Some(api_client);
                            let mut state_config = state.config.lock().unwrap();
                            state_config.access_token = Some(token);
                            state_config.user_id = user_id;
                            state.stream_cache.lock().unwrap().clear();
    state.prebuffer_cache.lock().unwrap().clear();
                        }

                        let _ = app_clone.emit("auth-success", ());

                        if let Some(window) = app_clone.get_webview_window("yandex-auth") {
                            let _ = window.close();
                        }
                    }
                });

                return false;
            }
        }

        if url.scheme() == "music-application" {
            return false;
        }

        true
    })
    .build()
    .map_err(|e| format!("Failed to create auth window: {}", e))?;

    Ok(())
}

#[tauri::command]
pub async fn save_token(
    token: String,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let device_id = state
        .config
        .lock()
        .unwrap()
        .device_id
        .clone()
        .unwrap_or_else(|| "desktop".to_string());
    let api_client =
        YandexApiClient::with_client(state.http_client.clone(), token.clone(), device_id);
    let account = api_client.get_account_status().await?;

    let mut config = state.config.lock().unwrap();
    config.access_token = Some(token);
    config.user_id = Some(account.uid.to_string());

    save_config(&config)?;
    *state.api_client.lock().unwrap() = Some(api_client);
    state.stream_cache.lock().unwrap().clear();
    state.prebuffer_cache.lock().unwrap().clear();

    let _ = app.emit("auth-success", ());

    if let Some(window) = app.get_webview_window("yandex-auth") {
        let _ = window.close();
    }

    Ok(())
}

#[tauri::command]
pub async fn get_account_info(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let api_client = client_from_state(&state)?;
    let (status_res, about_res) = tokio::join!(
        api_client.get("/account/status"),
        api_client.get("/account/about")
    );

    let status_json: serde_json::Value = match status_res {
        Ok(r) => r.json().await.unwrap_or(serde_json::Value::Null),
        Err(_) => serde_json::Value::Null,
    };
    let about_json: serde_json::Value = match about_res {
        Ok(r) => r.json().await.unwrap_or(serde_json::Value::Null),
        Err(_) => serde_json::Value::Null,
    };

    if status_json.is_null() && about_json.is_null() {
        return Err("Failed to load account info".to_string());
    }

    let status_res_obj = &status_json["result"];
    let acc = &status_res_obj["account"];
    let about_obj = about_json.get("result").unwrap_or(&about_json);

    let uid = about_obj["uid"].as_u64().or_else(|| acc["uid"].as_u64());
    let login = about_obj["login"]
        .as_str()
        .or_else(|| acc["login"].as_str())
        .unwrap_or("")
        .to_string();
    let display_name = about_obj["publicName"]
        .as_str()
        .or_else(|| acc["displayName"].as_str())
        .or_else(|| acc["fullName"].as_str())
        .or_else(|| acc["firstName"].as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| login.clone());
    let has_plus = about_obj["hasPlus"]
        .as_bool()
        .or_else(|| status_res_obj["plus"]["hasPlus"].as_bool())
        .or_else(|| acc["hasPlus"].as_bool())
        .unwrap_or(false);
    let avatar_id = about_obj["avatarId"]
        .as_str()
        .or_else(|| acc["avatarId"].as_str())
        .or_else(|| acc["defaultAvatarId"].as_str())
        .filter(|s| !s.is_empty());
    let avatar_url = avatar_id.map(|id| {
        format!(
            "https://avatars.mds.yandex.net/get-yapic/{}/islands-retina-middle",
            id
        )
    });

    Ok(serde_json::json!({
        "uid": uid,
        "login": login,
        "displayName": display_name,
        "hasPlus": has_plus,
        "avatarUrl": avatar_url
    }))
}

#[tauri::command]
pub async fn get_stream_url(
    track_id: String,
    quality: Option<String>,
    refresh: Option<bool>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let clean_id = track_id.split(':').next().unwrap_or(&track_id).trim().to_string();
    let q = quality
        .filter(|s| matches!(s.as_str(), "lossless" | "hq" | "nq" | "lq"))
        .unwrap_or_else(|| "lossless".to_string());
    let force = refresh.unwrap_or(false);

    let cache_key = format!("{}:{}", clean_id, q);
    if force {
        state.stream_cache.lock().unwrap().remove(&cache_key);
        state.prebuffer_cache.lock().unwrap().remove(&cache_key);
    }

    let already_cached = !force
        && state
            .stream_cache
            .lock()
            .unwrap()
            .get(&cache_key)
            .map(|e| e.cached_at.elapsed().as_secs() < 300)
            .unwrap_or(false);

    if !already_cached {
        let client = client_from_state(&state)?;
        let info = client.resolve_stream_info(&clean_id, &q).await?;
        state.stream_cache.lock().unwrap().insert(
            cache_key,
            crate::proxy::CachedStreamInfo {
                info,
                quality: q.clone(),
                cached_at: std::time::Instant::now(),
            },
        );
    }

    Ok(format!(
        "http://127.0.0.1:{}/stream/{}?q={}",
        state.proxy_port, clean_id, q
    ))
}

#[tauri::command]
pub async fn prefetch_track(
    track_id: String,
    quality: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let clean_id = track_id.split(':').next().unwrap_or(&track_id).trim().to_string();
    if clean_id.is_empty() {
        return Ok(());
    }
    let q = quality
        .filter(|s| matches!(s.as_str(), "lossless" | "hq" | "nq" | "lq"))
        .unwrap_or_else(|| "lossless".to_string());

    let ctx = crate::proxy::ProxyContext {
        http_client: state.http_client.clone(),
        stream_client: state.stream_client.clone(),
        config: std::sync::Arc::clone(&state.config),
        stream_cache: std::sync::Arc::clone(&state.stream_cache),
        prebuffer_cache: std::sync::Arc::clone(&state.prebuffer_cache),
    };
    crate::proxy::prebuffer_track_head(&ctx, &clean_id, &q).await
}

#[tauri::command]
pub async fn get_music_history(state: State<'_, AppState>) -> Result<Vec<crate::models::Track>, String> {
    let client = client_from_state(&state)?;
    client.get_music_history().await
}

#[tauri::command]
pub async fn send_play(
    mut event: crate::api::history::PlayEventInput,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let (client, uid) = client_and_uid(&state)?;
    if (event.context == "radio" || event.context == "vibe")
        && (event.radio_session_id.is_none() || event.batch_id.is_none())
    {
        let rotor = state.rotor_session.lock().unwrap();
        if let Some(ref session) = *rotor {
            if event.radio_session_id.is_none() {
                event.radio_session_id = Some(session.session_id.clone());
            }
            if event.batch_id.is_none() {
                event.batch_id = Some(session.batch_id.clone());
            }
        }
    }
    client.send_play(uid, event).await
}

#[tauri::command]
pub async fn get_liked_track_ids(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let (client, uid) = client_and_uid(&state)?;
    client.get_liked_track_ids(uid).await
}

#[tauri::command]
pub async fn get_liked_tracks(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let (client, uid) = client_and_uid(&state)?;
    let tracks = client.get_liked_tracks(uid).await?;
    serde_json::to_value(tracks).map_err(|e| format!("Serialization failed: {}", e))
}

#[tauri::command]
pub async fn get_playlists(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let (client, uid) = client_and_uid(&state)?;
    let playlists = client.get_playlists(uid).await?;
    serde_json::to_value(playlists).map_err(|e| format!("Serialization failed: {}", e))
}

#[tauri::command]
pub async fn get_wave_tracks(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let client = client_from_state(&state)?;
    let tracks = client.get_wave_tracks().await?;
    serde_json::to_value(tracks).map_err(|e| format!("Serialization failed: {}", e))
}

#[tauri::command]
pub async fn start_wave_session(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let client = client_from_state(&state)?;
    let session_response = client.start_wave_session().await?;

    {
        let mut rotor_session = state.rotor_session.lock().unwrap();
        *rotor_session = Some(crate::RotorSession {
            session_id: session_response.radio_session_id.clone(),
            batch_id: session_response.batch_id.clone(),
        });
    }

    serde_json::to_value(session_response).map_err(|e| format!("Serialization failed: {}", e))
}

#[tauri::command]
pub async fn get_next_wave_tracks(
    recent_track_ids: Vec<String>,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let client = client_from_state(&state)?;

    let session_id = {
        let rotor_session = state.rotor_session.lock().unwrap();
        rotor_session
            .as_ref()
            .ok_or("No active rotor session")?
            .session_id
            .clone()
    };

    let tracks_response = client.get_next_wave_tracks(&session_id, recent_track_ids).await?;

    if let Some(ref batch_id) = tracks_response.batch_id {
        let mut rotor_session = state.rotor_session.lock().unwrap();
        if let Some(ref mut session) = *rotor_session {
            session.batch_id = batch_id.clone();
        }
    }

    serde_json::to_value(tracks_response).map_err(|e| format!("Serialization failed: {}", e))
}

#[tauri::command]
pub async fn send_rotor_feedback(
    event_type: String,
    track_id: String,
    played_seconds: f64,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let client = client_from_state(&state)?;

    let (session_id, batch_id) = {
        let rotor_session = state.rotor_session.lock().unwrap();
        let session = rotor_session.as_ref().ok_or("No active rotor session")?;
        (session.session_id.clone(), session.batch_id.clone())
    };

    client
        .send_rotor_feedback(&session_id, &batch_id, &event_type, &track_id, played_seconds)
        .await
}

#[tauri::command]
pub async fn like_track(track_id: String, state: State<'_, AppState>) -> Result<(), String> {
    let (client, uid) = client_and_uid(&state)?;
    client.like_track(uid, &track_id).await
}

#[tauri::command]
pub async fn unlike_track(track_id: String, state: State<'_, AppState>) -> Result<(), String> {
    let (client, uid) = client_and_uid(&state)?;
    client.unlike_track(uid, &track_id).await
}

#[tauri::command]
pub async fn get_lyrics(
    track_id: String,
    artist: String,
    title: String,
    duration_ms: u64,
    state: State<'_, AppState>,
) -> Result<LyricsResult, String> {
    let client = client_from_state(&state)?;
    client.get_lyrics(&track_id, &artist, &title, duration_ms).await
}

#[tauri::command]
pub fn check_auth(state: State<'_, AppState>) -> bool {
    state.config.lock().unwrap().access_token.is_some()
}

#[tauri::command]
pub async fn search_tracks(
    query: String,
    search_type: Option<String>,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let client = client_from_state(&state)?;
    let tracks = client.search_tracks(&query, search_type.as_deref()).await?;
    serde_json::to_value(tracks).map_err(|e| format!("Serialization failed: {}", e))
}

#[tauri::command]
pub async fn search_all(query: String, state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let client = client_from_state(&state)?;
    let results = client.search_all(&query).await?;
    serde_json::to_value(results).map_err(|e| format!("Serialization failed: {}", e))
}

#[tauri::command]
pub async fn get_playlist_tracks(kind: u64, state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let (client, uid) = client_and_uid(&state)?;
    let tracks = client.get_playlist_tracks(uid, kind).await?;
    serde_json::to_value(tracks).map_err(|e| format!("Serialization failed: {}", e))
}

#[tauri::command]
pub async fn toggle_like_track(
    track_id: String,
    liked: Option<bool>,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let (client, uid) = client_and_uid(&state)?;
    let should_like = match liked {
        Some(value) => value,
        None => !client.check_is_liked(uid, &track_id).await?,
    };

    if should_like {
        client.like_track(uid, &track_id).await?;
        Ok(true)
    } else {
        client.unlike_track(uid, &track_id).await?;
        Ok(false)
    }
}

#[tauri::command]
pub async fn check_is_liked(track_id: String, state: State<'_, AppState>) -> Result<bool, String> {
    let (client, uid) = client_and_uid(&state)?;
    client.check_is_liked(uid, &track_id).await
}

#[tauri::command]
pub fn logout(state: State<'_, AppState>) -> Result<(), String> {
    let mut config = state.config.lock().unwrap();
    config.access_token = None;
    config.user_id = None;
    *state.api_client.lock().unwrap() = None;
    *state.rotor_session.lock().unwrap() = None;
    state.stream_cache.lock().unwrap().clear();
    state.prebuffer_cache.lock().unwrap().clear();
    save_config(&config)
}

#[tauri::command]
pub async fn get_artist_info(artist_id: String, state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let client = client_from_state(&state)?;
    let info = client.get_artist_brief_info(&artist_id).await?;
    serde_json::to_value(info).map_err(|e| format!("Serialization failed: {}", e))
}

#[tauri::command]
pub async fn get_album_with_tracks(
    album_id: u64,
    state: State<'_, AppState>,
) -> Result<crate::api::albums::AlbumWithTracks, String> {
    let client = client_from_state(&state)?;
    client.get_album_with_tracks(album_id).await
}

#[tauri::command]
pub async fn search_albums(
    query: String,
    state: State<'_, AppState>,
) -> Result<Vec<crate::api::albums::SearchAlbumItem>, String> {
    let client = client_from_state(&state)?;
    client.search_albums(&query).await
}

#[tauri::command]
pub async fn get_artist_tracks(
    artist_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<crate::models::Track>, String> {
    let client = client_from_state(&state)?;
    client.get_artist_tracks(&artist_id, 0, 100).await
}

pub fn collect_system_fonts() -> Result<Vec<String>, String> {
    let output = std::process::Command::new("fc-list")
        .args(["--format", "%{family[0]}\\n"])
        .output()
        .map_err(|e| format!("fc-list unavailable: {}", e))?;

    if !output.status.success() {
        return Err("fc-list failed".to_string());
    }

    let text = String::from_utf8_lossy(&output.stdout);
    let mut fonts: Vec<String> = text
        .lines()
        .map(|family| family.trim().to_string())
        .filter(|family| !family.is_empty() && !family.starts_with('.') && !family.starts_with('@'))
        .collect();

    fonts.sort_by_key(|name| name.to_lowercase());
    fonts.dedup_by(|a, b| a.eq_ignore_ascii_case(b));

    Ok(fonts)
}

#[tauri::command]
pub async fn list_system_fonts(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    if let Some(cached) = state.fonts_cache.lock().unwrap().clone() {
        return Ok(cached);
    }

    let fonts = tauri::async_runtime::spawn_blocking(collect_system_fonts)
        .await
        .map_err(|e| format!("Font collection failed: {}", e))??;

    *state.fonts_cache.lock().unwrap() = Some(fonts.clone());
    Ok(fonts)
}
