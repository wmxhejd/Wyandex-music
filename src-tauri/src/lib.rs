pub mod models;
pub mod translit;
pub mod api;
pub mod proxy;
pub mod audio_engine;
#[cfg(target_os = "linux")]
pub mod mpris;
pub mod commands;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::{
    menu::{MenuBuilder, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder},
    Emitter, Manager,
};
use models::YandexConfig;
use api::{client::{build_http_client, build_stream_client}, load_config};
use proxy::{start_proxy_server, CachedStreamInfo, PrebufferedHead, ProxyContext};

pub fn lock_mutex<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Clone)]
pub struct CachedLyrics {
    pub result: models::LyricsResult,
    pub cached_at: std::time::Instant,
}

pub struct AppState {
    pub playback: proxy::PlaybackEpoch,
    pub http_client: reqwest::Client,
    pub stream_client: reqwest::Client,
    pub config: Arc<Mutex<YandexConfig>>,
    pub rotor_session: Mutex<Option<RotorSession>>,
    pub rotor_generation: std::sync::atomic::AtomicU64,
    pub fonts_cache: Mutex<Option<Vec<String>>>,
    pub stream_cache: Arc<Mutex<HashMap<String, CachedStreamInfo>>>,
    pub prebuffer_cache: Arc<Mutex<HashMap<String, PrebufferedHead>>>,
    pub lyrics_generation: std::sync::atomic::AtomicU64,
    pub lyrics_cache: Arc<Mutex<HashMap<String, CachedLyrics>>>,
    pub(crate) lyrics_inflight: Arc<Mutex<HashMap<String, commands::LyricsReceiver>>>,
    pub proxy_port: u16,
    #[cfg(target_os = "linux")]
    pub mpris_tx: Mutex<Option<tokio::sync::mpsc::UnboundedSender<mpris::MprisCommand>>>,
    pub audio: Mutex<Option<Arc<audio_engine::AudioEngine>>>,
}

#[derive(Clone)]
pub struct RotorSession {
    pub session_id: String,
    pub batch_id: String,
}

fn show_main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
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

    let shared_config = Arc::new(Mutex::new(config));
    let playback = proxy::PlaybackEpoch::new();
    let stream_cache = Arc::new(Mutex::new(HashMap::new()));
    let prebuffer_cache = Arc::new(Mutex::new(HashMap::new()));
    let lyrics_cache = Arc::new(Mutex::new(HashMap::new()));
    let lyrics_inflight = Arc::new(Mutex::new(HashMap::new()));

    let proxy_port = tauri::async_runtime::block_on(start_proxy_server(ProxyContext {
        playback: playback.clone(),
        request_epoch: None,
        http_client: http_client.clone(),
        stream_client: stream_client.clone(),
        config: Arc::clone(&shared_config),
        stream_cache: Arc::clone(&stream_cache),
        prebuffer_cache: Arc::clone(&prebuffer_cache),
    }));

    let app_state = AppState {
        playback,
        http_client,
        stream_client,
        config: shared_config,
        rotor_session: Mutex::new(None),
        rotor_generation: std::sync::atomic::AtomicU64::new(0),
        fonts_cache: Mutex::new(None),
        stream_cache,
        prebuffer_cache,
        lyrics_generation: std::sync::atomic::AtomicU64::new(0),
        lyrics_cache,
        lyrics_inflight,
        proxy_port,
        #[cfg(target_os = "linux")]
        mpris_tx: Mutex::new(None),
        audio: Mutex::new(None),
    };

    let builder = tauri::Builder::default();

    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(
        |app, _args, _cwd| {
            show_main_window(app);
        },
    ));

    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_shell::init())
        .manage(app_state)
        .setup(|app| {
            #[cfg(target_os = "linux")]
            {
                let tx = mpris::start_mpris(app.handle().clone());
                *lock_mutex(&app.state::<AppState>().mpris_tx) = Some(tx);
            }
            {
                let emit_handle = app.handle().clone();
                let engine = Arc::new(audio_engine::AudioEngine::new(
                    Arc::new(move |ev| {
                        let _ = emit_handle.emit("audio-event", &ev);
                    }),
                ));
                *lock_mutex(&app.state::<AppState>().audio) = Some(engine);
            }
            {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let collected = tauri::async_runtime::spawn_blocking(commands::collect_system_fonts)
                        .await
                        .ok()
                        .and_then(|result| result.ok());

                    if let (Some(fonts), Some(state)) = (collected, handle.try_state::<AppState>()) {
                        *lock_mutex(&state.fonts_cache) = Some(fonts);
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
                        show_main_window(app);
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
                        show_main_window(app);
                    }
                })
                .build(app)?;

            if let Some(window) = app.get_webview_window("main") {
                #[cfg(target_os = "linux")]
                let _ = window.with_webview(|webview| {
                    use webkit2gtk::{CacheModel, SettingsExt, WebContextExt, WebViewExt};
                    let wv = webview.inner();
                    if let Some(ctx) = wv.context() {
                        ctx.set_cache_model(CacheModel::DocumentViewer);
                    }
                    if let Some(settings) = wv.settings() {
                        settings.set_enable_media(false);
                        settings.set_enable_mediasource(false);
                        settings.set_enable_webaudio(false);
                        settings.set_enable_media_stream(false);
                        settings.set_enable_media_capabilities(false);
                        settings.set_enable_encrypted_media(false);
                        settings.set_enable_dns_prefetching(false);
                    }
                });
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
            proxy::activate_playback,
            commands::prefetch_track,
            commands::get_music_history,
            commands::get_music_history_grouped,
            commands::send_play,
            commands::get_liked_tracks,
            commands::get_liked_track_ids,
            commands::get_liked_track_index,
            commands::get_liked_track_batch,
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
            commands::get_ready_lyrics,
            commands::get_lyrics,
            commands::prefetch_lyrics,
            commands::check_auth,
            commands::logout,
            commands::get_artist_info,
            commands::get_artist_tracks,
            commands::get_artist_albums,
            commands::get_album_with_tracks,
            commands::search_albums,
            commands::list_system_fonts,
            commands::update_mpris_metadata,
            commands::update_mpris_playback,
            commands::update_mpris_position,
            commands::update_mpris_volume,
            commands::get_system_stream_volume,
            commands::clear_mpris,
            commands::audio_load,
            commands::audio_play,
            commands::audio_pause,
            commands::audio_seek,
            commands::audio_set_volume,
            commands::audio_stop,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
