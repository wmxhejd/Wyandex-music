use std::time::Duration;
use mpris_server::{Metadata, PlaybackStatus, Player, Time, TrackId};
use tauri::{Emitter, Manager};
use tokio::sync::mpsc;

pub enum MprisCommand {
    UpdateMetadata {
        track_id: String,
        title: String,
        artist: String,
        art_url: Option<String>,
        duration_ms: u64,
    },
    SetPlaying(bool),
    SetPosition(u64),
    Seeked(u64),
    SetVolume(f64),
    Clear,
}

fn build_track_path(raw_id: &str) -> TrackId {
    let clean: String = raw_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .collect();
    if clean.is_empty() {
        return TrackId::NO_TRACK;
    }
    let path = format!("/com/wyandexmusic/track/{}", clean);
    TrackId::try_from(path).unwrap_or(TrackId::NO_TRACK)
}

fn build_metadata(
    track_id: &str,
    title: String,
    artist: String,
    art_url: Option<String>,
    duration_ms: u64,
) -> Metadata {
    let mut builder = Metadata::builder()
        .trackid(build_track_path(track_id))
        .title(title)
        .artist(vec![artist]);
    if duration_ms > 0 {
        builder = builder.length(Time::from_millis(duration_ms as i64));
    }
    if let Some(url) = art_url.filter(|u| !u.is_empty()) {
        builder = builder.art_url(url);
    }
    builder.build()
}

async fn apply_track_state(
    player: &Player,
    meta: Metadata,
    playing: bool,
    position_ms: u64,
) {
    let pos = Time::from_millis(position_ms as i64);
    player.set_position(pos);
    let _ = player.set_metadata(meta).await;
    let _ = player.set_can_play(true).await;
    let _ = player.set_can_pause(true).await;
    let _ = player.set_can_go_next(true).await;
    let _ = player.set_can_go_previous(true).await;
    let _ = player.set_can_seek(true).await;
    let status = if playing {
        PlaybackStatus::Playing
    } else {
        PlaybackStatus::Paused
    };
    let _ = player.set_playback_status(status).await;
    if position_ms > 0 {
        let _ = player.seeked(pos).await;
    }
}

async fn create_player(app: &tauri::AppHandle) -> Option<(Player, tokio::task::JoinHandle<()>)> {
    let player = Player::builder("wyandexmusic")
        .identity("Wyandexmusic")
        .desktop_entry("wyandexmusic")
        .can_raise(true)
        .can_quit(true)
        .can_play(true)
        .can_pause(true)
        .can_go_next(true)
        .can_go_previous(true)
        .can_seek(true)
        .playback_status(PlaybackStatus::Paused)
        .build()
        .await
        .ok()?;

    let app_raise = app.clone();
    player.connect_raise(move |_| {
        if let Some(window) = app_raise.get_webview_window("main") {
            let _ = window.show();
            let _ = window.set_focus();
        }
    });

    let app_quit = app.clone();
    player.connect_quit(move |_| {
        app_quit.exit(0);
    });

    let app_pp = app.clone();
    player.connect_play_pause(move |_| {
        let _ = app_pp.emit("tray-play-pause", ());
    });

    let app_play = app.clone();
    player.connect_play(move |_| {
        let _ = app_play.emit("mpris-play", ());
    });

    let app_pause = app.clone();
    player.connect_pause(move |_| {
        let _ = app_pause.emit("mpris-pause", ());
    });

    let app_stop = app.clone();
    player.connect_stop(move |_| {
        let _ = app_stop.emit("mpris-pause", ());
    });

    let app_next = app.clone();
    player.connect_next(move |_| {
        let _ = app_next.emit("tray-next", ());
    });

    let app_prev = app.clone();
    player.connect_previous(move |_| {
        let _ = app_prev.emit("tray-prev", ());
    });

    let app_seek = app.clone();
    player.connect_seek(move |_, offset| {
        let delta_secs = (offset.as_micros() as f64) / 1_000_000.0;
        let _ = app_seek.emit("mpris-seek-relative", delta_secs);
    });

    let app_pos = app.clone();
    player.connect_set_position(move |_, _track_id, position| {
        let pos_secs = (position.as_micros().max(0) as f64) / 1_000_000.0;
        let _ = app_pos.emit("mpris-set-position", pos_secs);
    });

    let app_vol = app.clone();
    player.connect_set_volume(move |_, vol| {
        let pct = (vol.clamp(0.0, 1.0) * 100.0).round();
        let _ = app_vol.emit("mpris-set-volume", pct);
    });

    let task = tokio::task::spawn_local(player.run());
    Some((player, task))
}

pub fn start_mpris(app: tauri::AppHandle) -> mpsc::UnboundedSender<MprisCommand> {
    let (tx, mut rx) = mpsc::unbounded_channel::<MprisCommand>();

    std::thread::Builder::new()
        .name("mpris".to_string())
        .spawn(move || {
            let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            else {
                return;
            };

            let local = tokio::task::LocalSet::new();
            local.block_on(&rt, async move {
                let mut active: Option<(Player, tokio::task::JoinHandle<()>)> = None;
                let mut last_volume: f64 = 0.8;
                let mut last_playing: bool = false;
                let mut last_position_ms: u64 = 0;

                while let Some(cmd) = rx.recv().await {
                    match cmd {
                        MprisCommand::UpdateMetadata {
                            track_id,
                            title,
                            artist,
                            art_url,
                            duration_ms,
                        } => {
                            let meta = build_metadata(&track_id, title, artist, art_url, duration_ms);
                            if active.is_none() {
                                active = create_player(&app).await;
                                if let Some((ref p, _)) = active {
                                    tokio::time::sleep(Duration::from_millis(60)).await;
                                    let _ = p.set_volume(last_volume).await;
                                    apply_track_state(p, meta, last_playing, last_position_ms).await;
                                }
                            } else if let Some((ref p, _)) = active {
                                last_position_ms = 0;
                                apply_track_state(p, meta, last_playing, 0).await;
                            }
                        }
                        MprisCommand::SetPlaying(playing) => {
                            last_playing = playing;
                            if let Some((ref p, _)) = active {
                                let status = if playing {
                                    PlaybackStatus::Playing
                                } else {
                                    PlaybackStatus::Paused
                                };
                                let _ = p.set_playback_status(status).await;
                            }
                        }
                        MprisCommand::SetPosition(pos_ms) => {
                            last_position_ms = pos_ms;
                            if let Some((ref p, _)) = active {
                                p.set_position(Time::from_millis(pos_ms as i64));
                            }
                        }
                        MprisCommand::Seeked(pos_ms) => {
                            last_position_ms = pos_ms;
                            if let Some((ref p, _)) = active {
                                let t = Time::from_millis(pos_ms as i64);
                                p.set_position(t);
                                let _ = p.seeked(t).await;
                            }
                        }
                        MprisCommand::SetVolume(vol) => {
                            last_volume = vol.clamp(0.0, 1.0);
                            if let Some((ref p, _)) = active {
                                let _ = p.set_volume(last_volume).await;
                            }
                        }
                        MprisCommand::Clear => {
                            last_playing = false;
                            last_position_ms = 0;
                            if let Some((p, task)) = active.take() {
                                let _ = p.set_playback_status(PlaybackStatus::Stopped).await;
                                task.abort();
                                drop(p);
                            }
                        }
                    }
                }
            });
        })
        .ok();

    tx
}
