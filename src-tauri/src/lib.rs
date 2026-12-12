pub mod models;
pub mod translit;
pub mod api;
pub mod proxy;
pub mod commands;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::{
    menu::{MenuBuilder, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder},
    Emitter, Manager,
};
use models::YandexConfig;
use api::{client::{build_http_client, build_stream_client}, load_config, YandexApiClient};
use proxy::{start_proxy_server, CachedStreamInfo, PrebufferedHead, ProxyContext};

pub struct AppState {
    pub http_client: reqwest::Client,
    pub stream_client: reqwest::Client,
    pub api_client: Mutex<Option<YandexApiClient>>,
    pub config: Arc<Mutex<YandexConfig>>,
    pub rotor_session: Mutex<Option<RotorSession>>,
    pub fonts_cache: Mutex<Option<Vec<String>>>,
    pub stream_cache: Arc<Mutex<HashMap<String, CachedStreamInfo>>>,
    pub prebuffer_cache: Arc<Mutex<HashMap<String, PrebufferedHead>>>,
    pub proxy_port: u16,
}

#[derive(Clone)]
pub struct RotorSession {
    pub session_id: String,
    pub batch_id: String,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let config = load_config().unwrap_or(YandexConfig {
        access_token: None,
        user_id: None,
        device_id: None,
    });

    let http_client = build_http_client();
    let stream_client = build_stream_client();
    let device_id = config
        .device_id
        .clone()
        .unwrap_or_else(|| "desktop".to_string());
    let api_client = config
        .access_token
        .as_ref()
        .map(|token| YandexApiClient::with_client(http_client.clone(), token.clone(), device_id));

    let shared_config = Arc::new(Mutex::new(config));
    let stream_cache = Arc::new(Mutex::new(HashMap::new()));
    let prebuffer_cache = Arc::new(Mutex::new(HashMap::new()));

    let proxy_port = tauri::async_runtime::block_on(start_proxy_server(ProxyContext {
        http_client: http_client.clone(),
        stream_client: stream_client.clone(),
        config: Arc::clone(&shared_config),
        stream_cache: Arc::clone(&stream_cache),
        prebuffer_cache: Arc::clone(&prebuffer_cache),
    }));

    let app_state = AppState {
        http_client,
        stream_client,
        api_client: Mutex::new(api_client),
        config: shared_config,
        rotor_session: Mutex::new(None),
        fonts_cache: Mutex::new(None),
        stream_cache,
        prebuffer_cache,
        proxy_port,
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_shell::init())
        .manage(app_state)
        .setup(|app| {
            {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let collected = tauri::async_runtime::spawn_blocking(commands::collect_system_fonts)
                        .await
                        .ok()
                        .and_then(|result| result.ok());

                    if let (Some(fonts), Some(state)) = (collected, handle.try_state::<AppState>()) {
                        if let Ok(mut cache) = state.fonts_cache.lock() {
                            *cache = Some(fonts);
                        }
                    }
                });
            }

            let show_item = MenuItemBuilder::with_id("show", "Открыть Wyandexmusic").build(app)?;
            let play_pause_item =
                MenuItemBuilder::with_id("play_pause", "Воспроизведение / Пауза").build(app)?;
            let next_item = MenuItemBuilder::with_id("next", "Следующий трек").build(app)?;
            let prev_item = MenuItemBuilder::with_id("prev", "Предыдущий трек").build(app)?;
            let quit_item = MenuItemBuilder::with_id("quit", "Выход").build(app)?;

            let menu = MenuBuilder::new(app)
                .item(&show_item)
                .separator()
                .item(&play_pause_item)
                .item(&next_item)
                .item(&prev_item)
                .separator()
                .item(&quit_item)
                .build()?;

            let tray_icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))
                .unwrap_or_else(|_| app.default_window_icon().unwrap().clone());

            let _tray = TrayIconBuilder::new()
                .menu(&menu)
                .icon(tray_icon)
                .tooltip("Wyandexmusic")
                .on_menu_event(move |app, event| match event.id().as_ref() {
                    "show" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                    "play_pause" => {
                        let _ = app.emit("tray-play-pause", ());
                    }
                    "next" => {
                        let _ = app.emit("tray-next", ());
                    }
                    "prev" => {
                        let _ = app.emit("tray-prev", ());
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let tauri::tray::TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                })
                .build(app)?;

            if let Some(window) = app.get_webview_window("main") {
                let window_clone = window.clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        let _ = window_clone.hide();
                        api.prevent_close();
                    }
                });
                let _ = window.show();
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::open_auth_window,
            commands::save_token,
            commands::get_account_info,
            commands::get_stream_url,
            commands::prefetch_track,
            commands::get_music_history,
            commands::send_play,
            commands::get_liked_tracks,
            commands::get_liked_track_ids,
            commands::get_playlists,
            commands::get_playlist_tracks,
            commands::search_tracks,
            commands::search_all,
            commands::get_wave_tracks,
            commands::start_wave_session,
            commands::get_next_wave_tracks,
            commands::send_rotor_feedback,
            commands::like_track,
            commands::unlike_track,
            commands::toggle_like_track,
            commands::check_is_liked,
            commands::get_lyrics,
            commands::check_auth,
            commands::logout,
            commands::get_artist_info,
            commands::get_artist_tracks,
            commands::get_album_with_tracks,
            commands::search_albums,
            commands::list_system_fonts,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
