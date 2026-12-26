use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use aes::Aes128;
use ctr::cipher::{KeyIvInit, StreamCipher};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use crate::api::YandexApiClient;
use crate::models::{FileInfoResult, YandexConfig};

type Aes128Ctr = ctr::Ctr128BE<Aes128>;

pub const STREAM_CACHE_TTL_SECS: u64 = 300;
const CACHE_TTL: Duration = Duration::from_secs(STREAM_CACHE_TTL_SECS);
const MAX_STREAM_CACHE_ENTRIES: usize = 128;
const MAX_CHUNK_BYTES: u64 = 1_048_576;
const PREBUFFER_BYTES: u64 = 1_572_864;
const MAX_PREBUFFER_ENTRIES: usize = 6;
const MAX_SHARED_AUDIO_BYTES: u64 = 16 * 1024 * 1024;
const SHARED_READ_BYTES: usize = 64 * 1024;
const MAX_SHARED_SEEK_AHEAD: u64 = 1024 * 1024;

#[derive(Clone)]
struct SharedAudioBuffer {
    data: tokio::sync::watch::Receiver<Vec<u8>>,
    total: u64,
    mime: &'static str,
    identity: Arc<()>,
}

struct SharedAudioWriter {
    sender: tokio::sync::watch::Sender<Vec<u8>>,
    limit: usize,
}

impl tokio::io::AsyncWrite for SharedAudioWriter {
    fn poll_write(
        self: std::pin::Pin<&mut Self>,
        _cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        if self.sender.is_closed() {
            return std::task::Poll::Ready(Err(
                std::io::Error::new(
                    std::io::ErrorKind::BrokenPipe,
                    "Audio buffer released",
                )
            ));
        }

        let previous = self.sender.borrow().len();

        if buf.len() > self.limit.saturating_sub(previous) {
            return std::task::Poll::Ready(Err(
                std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "Unexpected audio length",
                )
            ));
        }

        self.sender.send_modify(|data| {
            data.extend_from_slice(buf);
        });

        std::task::Poll::Ready(Ok(buf.len()))
    }

    fn poll_flush(
        self: std::pin::Pin<&mut Self>,
        _cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::task::Poll::Ready(Ok(()))
    }

    fn poll_shutdown(
        self: std::pin::Pin<&mut Self>,
        _cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::task::Poll::Ready(Ok(()))
    }
}

fn shared_audio_range(
    total: u64,
    range: Option<(u64, Option<u64>)>,
) -> Option<(u64, u64)> {
    if total == 0 {
        return None;
    }

    let start = range.map(|r| r.0).unwrap_or(0);
    let end = range
        .and_then(|r| r.1)
        .unwrap_or(total - 1)
        .min(total - 1);

    if start >= total || end < start {
        return None;
    }

    Some((start, end))
}

fn prebuffer_matches_source(
    pre: &PrebufferedHead,
    info: &FileInfoResult,
) -> bool {
    pre.source_urls.as_ref() == &info.urls
        && pre.source_codec == info.codec
        && pre.source_transport == info.transport
}

fn can_share_prebuffer(
    pre_len: u64,
    total: u64,
    start: u64,
) -> bool {
    pre_len > 0
        && pre_len < total
        && total <= MAX_SHARED_AUDIO_BYTES
        && start < pre_len
}

fn valid_prebuffer_tail(
    status: u16,
    range: Option<(u64, u64, Option<u64>)>,
    length: Option<u64>,
    offset: u64,
    total: u64,
) -> bool {
    if status != 206 || offset == 0 || offset >= total {
        return false;
    }

    let Some((start, end, Some(size))) = range else {
        return false;
    };

    start == offset
        && end == total - 1
        && size == total
        && length.is_none_or(|value| value == total - offset)
}

fn shared_seek_available(start: u64, available: u64) -> bool {
    start <= available.saturating_add(MAX_SHARED_SEEK_AHEAD)
}

async fn serve_shared_audio(
    socket: &mut (impl AsyncWriteExt + Unpin),
    mut shared: SharedAudioBuffer,
    range: Option<(u64, Option<u64>)>,
) -> Result<(), String> {
    let total = shared.total;

    let Some((start, end)) = shared_audio_range(total, range) else {
        let headers = [("Content-Range", format!("bytes */{}", total))];
        let _ = write_response(
            socket,
            "416 Range Not Satisfiable",
            &headers,
            b"",
        ).await;
        return Ok(());
    };

    let status = if range.is_some() {
        "206 Partial Content"
    } else {
        "200 OK"
    };

    let mut head = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\n",
        status,
        shared.mime,
        end - start + 1
    );

    if range.is_some() {
        head.push_str(&format!(
            "Content-Range: bytes {}-{}/{}\r\n",
            start, end, total
        ));
    }

    head.push_str("Cache-Control: no-store\r\nConnection: close\r\n\r\n");

    if socket.write_all(head.as_bytes()).await.is_err() {
        return Ok(());
    }

    let mut offset = start as usize;
    let finish = end as usize + 1;

    while offset < finish {
        let block = {
            let data = shared.data.borrow_and_update();

            if offset < data.len() {
                let stop = data.len()
                    .min(finish)
                    .min(offset + SHARED_READ_BYTES);

                Some(data[offset..stop].to_vec())
            } else {
                None
            }
        };

        if let Some(bytes) = block {
            if socket.write_all(&bytes).await.is_err() {
                return Ok(());
            }

            offset += bytes.len();
        } else {
            match tokio::time::timeout(
                Duration::from_secs(30),
                shared.data.changed(),
            ).await {
                Ok(Ok(())) => {}
                _ => return Err("Audio buffer unavailable".to_string()),
            }
        }
    }

    let _ = socket.flush().await;
    Ok(())
}

fn attach_shared_audio(
    ctx: &ProxyContext,
    cache_key: &str,
    info: &FileInfoResult,
    mime: &'static str,
    total: u64,
    response: reqwest::Response,
    prefix: &[u8],
) -> Result<SharedAudioBuffer, reqwest::Response> {
    if total == 0 || total > MAX_SHARED_AUDIO_BYTES {
        return Err(response);
    }

    if prefix.len() as u64 >= total && !prefix.is_empty() {
        return Err(response);
    }

    let mut initial = Vec::with_capacity(total as usize);
    initial.extend_from_slice(prefix);
    let (sender, receiver) = tokio::sync::watch::channel(initial);

    let identity = Arc::new(());

    let shared = SharedAudioBuffer {
        data: receiver,
        total,
        mime,
        identity: Arc::clone(&identity),
    };

    {
        let active_epoch = ctx.playback.sender.borrow();
        if ctx.request_epoch.is_some_and(|epoch| epoch != *active_epoch) {
            return Err(response);
        }

        let mut guard = crate::lock_mutex(&ctx.stream_cache);
        let valid = guard.get(cache_key).is_some_and(|entry| {
            entry.cached_at.elapsed() < CACHE_TTL
                && entry.info.urls == info.urls
                && entry.info.codec == info.codec
                && entry.info.transport == info.transport
                && entry.info.key == info.key
        });

        if !valid {
            return Err(response);
        }

        if let Some(existing) = guard
            .get(cache_key)
            .and_then(|entry| entry.shared_audio.clone())
        {
            return Ok(existing);
        }

        for entry in guard.values_mut() {
            entry.shared_audio = None;
        }

        if let Some(entry) = guard.get_mut(cache_key) {
            entry.shared_audio = Some(shared.clone());
        } else {
            return Err(response);
        }
    }

    let key = if info.transport == "encraw" {
        info.key.clone()
    } else {
        None
    };

    let cleanup_cache = Arc::clone(&ctx.stream_cache);
    let cleanup_key = cache_key.to_string();
    let cancellation = sender.clone();

    tauri::async_runtime::spawn(async move {
        let mut output = SharedAudioWriter {
            sender,
            limit: total as usize,
        };

        let result = tokio::select! {
            _ = cancellation.closed() => false,
            result = tokio::time::timeout(
                Duration::from_secs(120),
                stream_cdn_body(
                    &mut output,
                    response,
                    key.as_deref(),
                    0,
                    0,
                )
            ) => matches!(result, Ok(Ok(()))),
        };

        let received = output.sender.borrow().len();
        let complete = result && received == total as usize;

        if !complete {
            let mut guard = crate::lock_mutex(&cleanup_cache);

            if let Some(entry) = guard.get_mut(&cleanup_key) {
                if entry.shared_audio.as_ref().is_some_and(
                    |item| Arc::ptr_eq(&item.identity, &identity)
                ) {
                    entry.shared_audio = None;
                }
            }
        }
    });

    Ok(shared)
}

#[derive(Clone)]
pub struct CachedStreamInfo {
    shared_audio: Option<SharedAudioBuffer>,
    pub info: FileInfoResult,
    pub quality: String,
    pub cached_at: Instant,
}

#[derive(Clone)]
pub struct PrebufferedHead {
    pub bytes: Arc<Vec<u8>>,
    source_urls: Arc<Vec<String>>,
    source_codec: String,
    source_transport: String,
    pub total_size: Option<u64>,
    pub mime: &'static str,
    pub cached_at: Instant,
}

#[derive(Clone)]
pub struct ProxyContext {
    pub playback: PlaybackEpoch,
    pub request_epoch: Option<u32>,
    pub http_client: reqwest::Client,
    pub stream_client: reqwest::Client,
    pub config: Arc<Mutex<YandexConfig>>,
    pub stream_cache: Arc<Mutex<HashMap<String, CachedStreamInfo>>>,
    pub prebuffer_cache: Arc<Mutex<HashMap<String, PrebufferedHead>>>,
}

#[derive(Clone)]
pub struct PlaybackEpoch {
    sender: tokio::sync::watch::Sender<u32>,
}

impl PlaybackEpoch {
    pub fn new() -> Self {
        let (sender, _) = tokio::sync::watch::channel(0);
        Self { sender }
    }

    pub fn advance(
        &self,
        cache: &Mutex<HashMap<String, CachedStreamInfo>>,
    ) -> u32 {
        let mut result = 0;
        self.sender.send_modify(|epoch| {
            *epoch = epoch.wrapping_add(1).max(1);
            result = *epoch;

            let mut guard = crate::lock_mutex(cache);
            for entry in guard.values_mut() {
                let incomplete = entry.shared_audio.as_ref().is_some_and(|shared| {
                    let available = shared.data.borrow().len() as u64;
                    available < shared.total
                });

                if incomplete {
                    entry.shared_audio = None;
                }
            }
        });
        result
    }

    fn current(&self, epoch: u32) -> bool {
        epoch != 0 && *self.sender.borrow() == epoch
    }

    async fn run<F, T>(&self, epoch: u32, work: F) -> Option<T>
    where
        F: std::future::Future<Output = T>,
    {
        let mut receiver = self.sender.subscribe();

        if epoch == 0 || *receiver.borrow_and_update() != epoch {
            return None;
        }

        tokio::select! {
            biased;
            _ = receiver.changed() => None,
            result = work => {
                if self.current(epoch) {
                    Some(result)
                } else {
                    None
                }
            }
        }
    }
}

#[tauri::command]
pub fn activate_playback(state: tauri::State<'_, crate::AppState>) -> u32 {
    state.playback.advance(&state.stream_cache)
}

pub async fn start_proxy_server(ctx: ProxyContext) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("Failed to bind local audio proxy");
    let port = listener.local_addr().unwrap().port();

    tauri::async_runtime::spawn(async move {
        loop {
            if let Ok((stream, _)) = listener.accept().await {
                let c = ctx.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = handle_connection(stream, c).await;
                });
            }
        }
    });

    port
}

fn codec_mime(codec: &str) -> &'static str {
    let lower = codec.to_ascii_lowercase();
    if lower == "flac" {
        "audio/flac"
    } else if lower.ends_with("-mp4") {
        "audio/mp4"
    } else if lower == "aac" || lower == "he-aac" {
        "audio/aac"
    } else {
        "audio/mpeg"
    }
}

fn parse_range_header(raw: &str) -> Option<(u64, Option<u64>)> {
    let rest = raw.trim().strip_prefix("bytes=")?;
    let first = rest.split(',').next()?.trim();
    let (s, e) = first.split_once('-')?;
    let start = s.trim().parse::<u64>().ok()?;
    let end = if e.trim().is_empty() {
        None
    } else {
        e.trim().parse::<u64>().ok()
    };
    Some((start, end))
}

fn parse_content_range_total(header_val: &str) -> Option<(u64, u64, Option<u64>)> {
    let rest = header_val.trim().strip_prefix("bytes ")?;
    let (range_part, total_part) = rest.split_once('/')?;
    let (s, e) = range_part.split_once('-')?;
    let start = s.parse::<u64>().ok()?;
    let end = e.parse::<u64>().ok()?;
    let total = if total_part.trim() == "*" {
        None
    } else {
        total_part.trim().parse::<u64>().ok()
    };
    Some((start, end, total))
}

fn create_cipher(key_hex: &str, aligned_offset: u64) -> Result<Aes128Ctr, String> {
    let key_bytes = hex::decode(key_hex).map_err(|e| format!("Invalid key hex: {}", e))?;
    if key_bytes.len() != 16 {
        return Err("Unexpected AES key length".to_string());
    }
    let counter: u128 = (aligned_offset / 16) as u128;
    let iv = counter.to_be_bytes();
    Ok(Aes128Ctr::new(key_bytes.as_slice().into(), &iv.into()))
}

fn decrypt_encraw(key_hex: &str, aligned_offset: u64, data: &mut [u8]) -> Result<(), String> {
    let mut cipher = create_cipher(key_hex, aligned_offset)?;
    cipher.apply_keystream(data);
    Ok(())
}

pub fn insert_stream_cache(
    cache: &Mutex<HashMap<String, CachedStreamInfo>>,
    key: String,
    info: FileInfoResult,
    quality: &str,
) {
    let mut guard = crate::lock_mutex(cache);
    guard.retain(|_, v| v.cached_at.elapsed() < CACHE_TTL);
    if guard.len() >= MAX_STREAM_CACHE_ENTRIES && !guard.contains_key(&key) {
        if let Some(oldest_key) = guard
            .iter()
            .min_by_key(|(_, v)| v.cached_at)
            .map(|(k, _)| k.clone())
        {
            guard.remove(&oldest_key);
        }
    }
    guard.insert(
        key,
        CachedStreamInfo {
            shared_audio: None,
            info,
            quality: quality.to_string(),
            cached_at: Instant::now(),
        },
    );
}

async fn resolve_cached_or_fresh(
    ctx: &ProxyContext,
    track_id: &str,
    quality: &str,
    force_refresh: bool,
) -> Result<FileInfoResult, String> {
    let cache_key = format!("{}:{}", track_id, quality);
    if !force_refresh {
        let guard = crate::lock_mutex(&ctx.stream_cache);
        if let Some(entry) = guard.get(&cache_key) {
            if entry.cached_at.elapsed() < CACHE_TTL {
                return Ok(entry.info.clone());
            }
        }
    }

    let (token, device_id) = {
        let cfg = crate::lock_mutex(&ctx.config);
        let token = cfg.access_token.clone().ok_or("Not authenticated")?;
        let device_id = cfg
            .device_id
            .clone()
            .unwrap_or_else(|| "desktop".to_string());
        (token, device_id)
    };

    let client = YandexApiClient::with_client(ctx.http_client.clone(), token, device_id);
    let info = client.resolve_stream_info(track_id, quality).await?;
    {
        let active_epoch = ctx.playback.sender.borrow();

        if ctx.request_epoch.is_some_and(|epoch| epoch != *active_epoch) {
            return Err("Playback superseded".to_string());
        }

        insert_stream_cache(&ctx.stream_cache, cache_key, info.clone(), quality);
    }

    Ok(info)
}

async fn fetch_cdn_range(
    client: &reqwest::Client,
    urls: &[String],
    range_header: Option<&str>,
) -> Result<reqwest::Response, String> {
    let mut last_err = String::new();
    for url in urls {
        for attempt in 0..2 {
            let mut r_req = client.get(url);
            if let Some(r) = range_header {
                r_req = r_req.header("Range", r);
            }
            match r_req.send().await {
                Ok(resp) if resp.status().is_success() || resp.status().as_u16() == 206 => {
                    return Ok(resp);
                }
                Ok(resp) => {
                    last_err = format!("CDN HTTP {}", resp.status().as_u16());
                    break;
                }
                Err(e) => {
                    last_err = format!("CDN request error: {}", e);
                    if attempt == 1 {
                        break;
                    }
                }
            }
        }
    }
    Err(last_err)
}

async fn fetch_cdn_with_refresh(
    ctx: &ProxyContext,
    track_id: &str,
    quality: &str,
    info: &mut FileInfoResult,
    range_header: Option<&str>,
) -> Result<reqwest::Response, String> {
    match fetch_cdn_range(&ctx.stream_client, &info.urls, range_header).await {
        Ok(r) => Ok(r),
        Err(first_err) => {
            if let Ok(fresh) = resolve_cached_or_fresh(ctx, track_id, quality, true).await {
                *info = fresh;
                fetch_cdn_range(&ctx.stream_client, &info.urls, range_header).await
            } else {
                Err(first_err)
            }
        }
    }
}

pub async fn prebuffer_track_head(ctx: &ProxyContext, track_id: &str, quality: &str) -> Result<(), String> {
    let cache_key = format!("{}:{}", track_id, quality);
    {
        let guard = crate::lock_mutex(&ctx.prebuffer_cache);
        if let Some(existing) = guard.get(&cache_key) {
            if existing.cached_at.elapsed() < CACHE_TTL {
                return Ok(());
            }
        }
    }

    let mut info = resolve_cached_or_fresh(ctx, track_id, quality, false).await?;
    let range_hdr = format!("bytes=0-{}", PREBUFFER_BYTES - 1);
    let resp = fetch_cdn_with_refresh(ctx, track_id, quality, &mut info, Some(&range_hdr)).await?;
    let mime = codec_mime(&info.codec);

    if info.transport == "raw" {
        let status = resp.status().as_u16();

        if status == 200 {
            if resp.content_length().is_none_or(|n| n == 0 || n > PREBUFFER_BYTES) {
                return Ok(());
            }
        } else if status == 206 {
            let range = resp.headers()
                .get("content-range")
                .and_then(|v| v.to_str().ok())
                .and_then(parse_content_range_total);

            let Some((0, end, total)) = range else {
                return Ok(());
            };

            if end >= PREBUFFER_BYTES
                || total.is_some_and(|n| end >= n)
                || resp.content_length().is_some_and(|n| n != end + 1)
            {
                return Ok(());
            }
        } else {
            return Ok(());
        }
    }
    let total_size = resp
        .headers()
        .get("content-range")
        .and_then(|v| v.to_str().ok())
        .and_then(parse_content_range_total)
        .and_then(|(_, _, t)| t)
        .or_else(|| {
            if resp.status().as_u16() == 200 {
                resp.content_length()
            } else {
                None
            }
        });

    let mut bytes = if info.transport == "raw" {
        let expected = if resp.status().as_u16() == 206 {
            resp.headers()
                .get("content-range")
                .and_then(|v| v.to_str().ok())
                .and_then(parse_content_range_total)
                .map(|(_, end, _)| end + 1)
        } else {
            resp.content_length()
        };

        let Some(expected) = expected.filter(|n| *n > 0 && *n <= PREBUFFER_BYTES) else {
            return Ok(());
        };

        let mut response = resp;
        let mut data = Vec::with_capacity(expected as usize);

        while let Some(chunk) = response.chunk().await
            .map_err(|_| "Failed reading prebuffer body".to_string())?
        {
            if chunk.len() > (expected as usize).saturating_sub(data.len()) {
                return Ok(());
            }
            data.extend_from_slice(&chunk);
        }

        if data.len() != expected as usize {
            return Ok(());
        }

        data
    } else {
        resp.bytes()
            .await
            .map_err(|_| "Failed reading prebuffer body".to_string())?
            .to_vec()
    };

    if info.transport == "encraw" {
        if let Some(ref key_hex) = info.key {
            decrypt_encraw(key_hex, 0, &mut bytes)?;
        }
    }

    let mut guard = crate::lock_mutex(&ctx.prebuffer_cache);
    if guard.len() >= MAX_PREBUFFER_ENTRIES {
        if let Some(oldest_key) = guard
            .iter()
            .min_by_key(|(_, v)| v.cached_at)
            .map(|(k, _)| k.clone())
        {
            guard.remove(&oldest_key);
        }
    }
    guard.insert(
        cache_key,
        PrebufferedHead {
            bytes: Arc::new(bytes),
            source_urls: Arc::new(info.urls.clone()),
            source_codec: info.codec.clone(),
            source_transport: info.transport.clone(),
            total_size,
            mime,
            cached_at: Instant::now(),
        },
    );
    Ok(())
}

async fn write_response(
    socket: &mut (impl AsyncWriteExt + Unpin),
    status: &str,
    headers: &[(&str, String)],
    body: &[u8],
) -> std::io::Result<()> {
    let mut head = format!("HTTP/1.1 {}\r\n", status);
    for (k, v) in headers {
        head.push_str(&format!("{}: {}\r\n", k, v));
    }
    head.push_str(&format!("Content-Length: {}\r\n", body.len()));
    head.push_str("Cache-Control: no-store\r\nConnection: close\r\n\r\n");
    socket.write_all(head.as_bytes()).await?;
    if !body.is_empty() {
        socket.write_all(body).await?;
    }
    socket.flush().await
}

async fn stream_cdn_body(
    socket: &mut (impl AsyncWriteExt + Unpin),
    mut cdn_resp: reqwest::Response,
    key_hex: Option<&str>,
    align_base: u64,
    mut skip_prefix: usize,
) -> Result<(), String> {
    let mut cipher = match key_hex {
        Some(k) => Some(create_cipher(k, align_base)?),
        None => None,
    };

    while let Some(chunk) = cdn_resp
        .chunk()
        .await
        .map_err(|e| format!("Stream read error: {}", e))?
    {
        let mut decrypted;
        let raw: &[u8] = if let Some(ref mut c) = cipher {
            decrypted = chunk.to_vec();
            c.apply_keystream(&mut decrypted);
            &decrypted
        } else {
            &chunk
        };

        if skip_prefix >= raw.len() {
            skip_prefix -= raw.len();
            continue;
        }
        let slice = &raw[skip_prefix..];
        skip_prefix = 0;
        if socket.write_all(slice).await.is_err() {
            return Ok(());
        }
    }
    let _ = socket.flush().await;
    Ok(())
}

async fn handle_connection(mut stream: TcpStream, ctx: ProxyContext) -> Result<(), String> {
    let (reader_half, mut writer_half) = stream.split();
    let mut reader = BufReader::new(reader_half);
    let mut request_line = String::new();
    reader
        .read_line(&mut request_line)
        .await
        .map_err(|e| e.to_string())?;

    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_string();
    let target = parts.next().unwrap_or("/");

    let mut range_hdr: Option<String> = None;
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line).await.map_err(|e| e.to_string())?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("range") {
                range_hdr = Some(v.trim().to_string());
            }
        }
    }

    let (path_only, query_str) = target.split_once('?').unwrap_or((target, ""));
    let Some(track_id) = path_only.strip_prefix("/stream/").filter(|s| !s.is_empty()) else {
        let _ = write_response(&mut writer_half, "404 Not Found", &[], b"").await;
        return Ok(());
    };

    let quality = query_str
        .split('&')
        .find_map(|p| p.strip_prefix("q="))
        .filter(|q| !q.is_empty())
        .unwrap_or("lossless");

    let Some(epoch) = query_str
        .split('&')
        .find_map(|p| p.strip_prefix("v="))
        .and_then(|v| v.parse::<u32>().ok())
        .filter(|epoch| *epoch != 0)
    else {
        let _ = write_response(&mut writer_half, "400 Bad Request", &[], b"").await;
        return Ok(());
    };

    let playback = ctx.playback.clone();

    if !playback.current(epoch) {
        return Ok(());
    }

    let mut ctx = ctx;
    ctx.request_epoch = Some(epoch);

    playback.run(
        epoch,
        serve_playback_request(
            writer_half,
            ctx,
            &method,
            track_id,
            quality,
            range_hdr,
        ),
    ).await.unwrap_or(Ok(()))
}

async fn serve_playback_request(
    mut writer_half: tokio::net::tcp::WriteHalf<'_>,
    ctx: ProxyContext,
    method: &str,
    track_id: &str,
    quality: &str,
    range_hdr: Option<String>,
) -> Result<(), String> {
    let cache_key = format!("{}:{}", track_id, quality);
    let prebuffered = {
        let guard = crate::lock_mutex(&ctx.prebuffer_cache);
        guard
            .get(&cache_key)
            .filter(|p| p.cached_at.elapsed() < CACHE_TTL)
            .cloned()
    };

    let parsed_range = range_hdr.as_deref().and_then(parse_range_header);

    if method.eq_ignore_ascii_case("GET")
        && (range_hdr.is_none() || parsed_range.is_some())
    {
        let shared = {
            let guard = crate::lock_mutex(&ctx.stream_cache);

            guard
                .get(&cache_key)
                .filter(|entry| entry.cached_at.elapsed() < CACHE_TTL)
                .and_then(|entry| entry.shared_audio.clone())
        };

        if let Some(shared) = shared {
            let start = parsed_range.map(|r| r.0).unwrap_or(0);
            let available = shared.data.borrow().len() as u64;

            if start >= shared.total || shared_seek_available(start, available) {
                return serve_shared_audio(
                    &mut writer_half,
                    shared,
                    parsed_range,
                ).await;
            }
        }
    }

    if method.eq_ignore_ascii_case("HEAD") {
        if let Some(ref pre) = prebuffered {
            if let Some(total) = pre.total_size {
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                    pre.mime, total
                );
                let _ = writer_half.write_all(head.as_bytes()).await;
                let _ = writer_half.flush().await;
                return Ok(());
            }
        }
    } else if let (Some(ref pre), Some((req_start, Some(req_end)))) = (&prebuffered, parsed_range) {
        let len = pre.bytes.len() as u64;
        if req_start < len {
            let max_end = req_end.max(req_start).min(len - 1);
            let is_complete_tail = pre.total_size.map(|t| len >= t).unwrap_or(false);
            if req_end < len || is_complete_tail {
                let slice = &pre.bytes[req_start as usize..=max_end as usize];
                let total_str = pre
                    .total_size
                    .map(|t| t.to_string())
                    .unwrap_or_else(|| "*".to_string());
                let hdrs = [
                    ("Content-Type", pre.mime.to_string()),
                    ("Accept-Ranges", "bytes".to_string()),
                    ("Access-Control-Allow-Origin", "*".to_string()),
                    (
                        "Content-Range",
                        format!("bytes {}-{}/{}", req_start, max_end, total_str),
                    ),
                ];
                let _ = write_response(&mut writer_half, "206 Partial Content", &hdrs, slice).await;
                return Ok(());
            }
        }
    }

    let mut info = match resolve_cached_or_fresh(&ctx, track_id, quality, false).await {
        Ok(v) => v,
        Err(e) => {
            let _ = write_response(&mut writer_half, "502 Bad Gateway", &[], e.as_bytes()).await;
            return Ok(());
        }
    };

    let mut prebuffered = prebuffered;

    if prebuffered.as_ref().is_some_and(|pre| {
        pre.source_transport == "raw" && !prebuffer_matches_source(pre, &info)
    }) {
        prebuffered = None;
    }

    if method.eq_ignore_ascii_case("GET")
        && info.transport == "raw"
        && (range_hdr.is_none() || parsed_range.is_some())
    {
        if let Some(pre) = prebuffered.as_ref() {
            let pre_len = pre.bytes.len() as u64;
            let start = parsed_range.map(|range| range.0).unwrap_or(0);

            if let Some(total) = pre.total_size.filter(|total| {
                can_share_prebuffer(pre_len, *total, start)
            }) {
                let tail_range = format!("bytes={}-", pre_len);

                let response = fetch_cdn_with_refresh(
                    &ctx,
                    track_id,
                    quality,
                    &mut info,
                    Some(&tail_range),
                ).await;

                if let Ok(response) = response {
                    let range = response.headers()
                        .get("content-range")
                        .and_then(|v| v.to_str().ok())
                        .and_then(parse_content_range_total);

                    if info.transport == "raw"
                        && prebuffer_matches_source(pre, &info)
                        && valid_prebuffer_tail(
                            response.status().as_u16(),
                            range,
                            response.content_length(),
                            pre_len,
                            total,
                        )
                    {
                        if let Ok(shared) = attach_shared_audio(
                            &ctx,
                            &cache_key,
                            &info,
                            codec_mime(&info.codec),
                            total,
                            response,
                            pre.bytes.as_slice(),
                        ) {
                            return serve_shared_audio(
                                &mut writer_half,
                                shared,
                                parsed_range,
                            ).await;
                        }
                    }
                }

                prebuffered = None;
            }
        }
    }

    let mime = codec_mime(&info.codec);

    if method.eq_ignore_ascii_case("HEAD") {
        let resp = fetch_cdn_with_refresh(&ctx, track_id, quality, &mut info, Some("bytes=0-0")).await;
        if let Ok(r) = resp {
            let total = r
                .headers()
                .get("content-range")
                .and_then(|v| v.to_str().ok())
                .and_then(parse_content_range_total)
                .and_then(|(_, _, t)| t)
                .or_else(|| r.content_length());
            let head_len = total.map(|t| t.to_string()).unwrap_or_else(|| "0".to_string());
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                mime, head_len
            );
            let _ = writer_half.write_all(head.as_bytes()).await;
            let _ = writer_half.flush().await;
            return Ok(());
        }
        let _ = write_response(&mut writer_half, "502 Bad Gateway", &[], b"").await;
        return Ok(());
    }

    if parsed_range.is_none() {
        if let Some(ref pre) = prebuffered {
            let pre_len = pre.bytes.len() as u64;
            let is_complete = pre.total_size.map(|t| pre_len >= t).unwrap_or(false);
            if is_complete {
                let hdrs = [
                    ("Content-Type", pre.mime.to_string()),
                    ("Accept-Ranges", "bytes".to_string()),
                    ("Access-Control-Allow-Origin", "*".to_string()),
                ];
                let _ = write_response(&mut writer_half, "200 OK", &hdrs, &pre.bytes).await;
                return Ok(());
            }

            if let Some(total) = pre.total_size {
                let tail_range = format!("bytes={}-", pre_len);
                let resp = fetch_cdn_with_refresh(&ctx, track_id, quality, &mut info, Some(&tail_range)).await;
                if let Ok(cdn_resp) = resp {
                    let head = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                        pre.mime, total
                    );
                    if writer_half.write_all(head.as_bytes()).await.is_err() {
                        return Ok(());
                    }
                    if writer_half.write_all(&pre.bytes).await.is_err() {
                        return Ok(());
                    }
                    let _ = writer_half.flush().await;
                    let key_opt = if info.transport == "encraw" {
                        info.key.as_deref()
                    } else {
                        None
                    };
                    return stream_cdn_body(&mut writer_half, cdn_resp, key_opt, pre_len, 0).await;
                }
            }
        }

        let resp = fetch_cdn_with_refresh(&ctx, track_id, quality, &mut info, None).await;
        let cdn_resp = match resp {
            Ok(r) => r,
            Err(e) => {
                let _ = write_response(&mut writer_half, "502 Bad Gateway", &[], e.as_bytes()).await;
                return Ok(());
            }
        };

        let cdn_resp = if method.eq_ignore_ascii_case("GET")
            && range_hdr.is_none()
            && cdn_resp.status().as_u16() == 200
            && prebuffered.is_none()
        {
            if let Some(total) = cdn_resp.content_length()
                .filter(|n| *n > 0 && *n <= MAX_SHARED_AUDIO_BYTES)
            {
                match attach_shared_audio(
                    &ctx,
                    &cache_key,
                    &info,
                    mime,
                    total,
                    cdn_resp,
                    &[],
                ) {
                    Ok(shared) => {
                        return serve_shared_audio(
                            &mut writer_half,
                            shared,
                            None,
                        ).await;
                    }
                    Err(response) => response,
                }
            } else {
                cdn_resp
            }
        } else {
            cdn_resp
        };

        let mut head = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\n",
            mime
        );
        if let Some(len) = cdn_resp.content_length() {
            head.push_str(&format!("Content-Length: {}\r\n", len));
        }
        head.push_str("Cache-Control: no-store\r\nConnection: close\r\n\r\n");
        if writer_half.write_all(head.as_bytes()).await.is_err() {
            return Ok(());
        }
        let key_opt = if info.transport == "encraw" {
            info.key.as_deref()
        } else {
            None
        };
        return stream_cdn_body(&mut writer_half, cdn_resp, key_opt, 0, 0).await;
    }

    let (req_start, end_opt) = parsed_range.unwrap();
    let is_encraw = info.transport == "encraw" && info.key.is_some();

    if end_opt.is_none() {
        if let Some(ref pre) = prebuffered {
            if let Some(total) = pre.total_size {
                if req_start >= total {
                    let hdrs = [("Content-Range", format!("bytes */{}", total))];
                    let _ = write_response(&mut writer_half, "416 Range Not Satisfiable", &hdrs, b"").await;
                    return Ok(());
                }
            }
            let pre_len = pre.bytes.len() as u64;
            if req_start < pre_len {
                if let Some(total) = pre.total_size {
                    let is_complete = pre_len >= total;
                    if is_complete {
                        let slice = &pre.bytes[req_start as usize..];
                        let hdrs = [
                            ("Content-Type", pre.mime.to_string()),
                            ("Accept-Ranges", "bytes".to_string()),
                            ("Access-Control-Allow-Origin", "*".to_string()),
                            (
                                "Content-Range",
                                format!("bytes {}-{}/{}", req_start, total - 1, total),
                            ),
                        ];
                        let _ = write_response(&mut writer_half, "206 Partial Content", &hdrs, slice).await;
                        return Ok(());
                    }

                    let tail_range = format!("bytes={}-", pre_len);
                    let resp = fetch_cdn_with_refresh(&ctx, track_id, quality, &mut info, Some(&tail_range)).await;
                    if let Ok(cdn_resp) = resp {
                        let remain = total.saturating_sub(req_start);
                        let head = format!(
                            "HTTP/1.1 206 Partial Content\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nContent-Range: bytes {}-{}/{}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                            pre.mime,
                            req_start,
                            total - 1,
                            total,
                            remain
                        );
                        if writer_half.write_all(head.as_bytes()).await.is_err() {
                            return Ok(());
                        }
                        if writer_half.write_all(&pre.bytes[req_start as usize..]).await.is_err() {
                            return Ok(());
                        }
                        let _ = writer_half.flush().await;
                        let key_opt = if is_encraw { info.key.as_deref() } else { None };
                        return stream_cdn_body(&mut writer_half, cdn_resp, key_opt, pre_len, 0).await;
                    }
                }
            }
        }

        let fetch_start = if is_encraw {
            req_start - (req_start % 16)
        } else {
            req_start
        };
        let fetch_range_hdr = format!("bytes={}-", fetch_start);

        let resp = fetch_cdn_with_refresh(&ctx, track_id, quality, &mut info, Some(&fetch_range_hdr)).await;

        let cdn_resp = match resp {
            Ok(r) => r,
            Err(e) => {
                let _ = write_response(&mut writer_half, "502 Bad Gateway", &[], e.as_bytes()).await;
                return Ok(());
            }
        };

        let status_code = cdn_resp.status().as_u16();
        let cdn_content_range = cdn_resp
            .headers()
            .get("content-range")
            .and_then(|v| v.to_str().ok())
            .and_then(parse_content_range_total);
        let align_base = cdn_content_range.map(|(s, _, _)| s).unwrap_or(fetch_start);
        let prefix_skip = req_start.saturating_sub(align_base) as usize;

        let head = if status_code == 206 {
            let total_opt = cdn_content_range.and_then(|(_, _, t)| t);
            let end_opt_cr = cdn_content_range.map(|(_, e, _)| e);
            match (end_opt_cr, total_opt) {
                (Some(e), Some(t)) => {
                    let len = e.saturating_sub(req_start) + 1;
                    format!(
                        "HTTP/1.1 206 Partial Content\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nContent-Range: bytes {}-{}/{}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                        mime, req_start, e, t, len
                    )
                }
                (Some(e), None) => {
                    let len = e.saturating_sub(req_start) + 1;
                    format!(
                        "HTTP/1.1 206 Partial Content\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nContent-Range: bytes {}-{}/*\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                        mime, req_start, e, len
                    )
                }
                _ => {
                    let mut h = format!(
                        "HTTP/1.1 206 Partial Content\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\n",
                        mime
                    );
                    if let Some(cl) = cdn_resp.content_length() {
                        h.push_str(&format!("Content-Length: {}\r\n", cl.saturating_sub(prefix_skip as u64)));
                    }
                    h.push_str("Connection: close\r\n\r\n");
                    h
                }
            }
        } else {
            let mut h = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\n",
                mime
            );
            if let Some(cl) = cdn_resp.content_length() {
                h.push_str(&format!("Content-Length: {}\r\n", cl.saturating_sub(prefix_skip as u64)));
            }
            h.push_str("Connection: close\r\n\r\n");
            h
        };

        if writer_half.write_all(head.as_bytes()).await.is_err() {
            return Ok(());
        }
        let key_opt = if is_encraw { info.key.as_deref() } else { None };
        return stream_cdn_body(&mut writer_half, cdn_resp, key_opt, align_base, prefix_skip).await;
    }

    let req_end = end_opt.unwrap();
    let capped_end = if req_end >= req_start && (req_end - req_start + 1) <= MAX_CHUNK_BYTES {
        req_end
    } else {
        req_start + MAX_CHUNK_BYTES - 1
    };
    let fetch_start = if is_encraw {
        req_start - (req_start % 16)
    } else {
        req_start
    };
    let fetch_range_hdr = format!("bytes={}-{}", fetch_start, capped_end);

    let resp = fetch_cdn_with_refresh(&ctx, track_id, quality, &mut info, Some(&fetch_range_hdr)).await;

    let cdn_resp = match resp {
        Ok(r) => r,
        Err(e) => {
            let _ = write_response(&mut writer_half, "502 Bad Gateway", &[], e.as_bytes()).await;
            return Ok(());
        }
    };

    let status_code = cdn_resp.status().as_u16();
    let cdn_content_range = cdn_resp
        .headers()
        .get("content-range")
        .and_then(|v| v.to_str().ok())
        .and_then(parse_content_range_total);

    let mut bytes = cdn_resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading CDN body: {}", e))?
        .to_vec();

    if info.transport == "encraw" {
        if let Some(ref key_hex) = info.key {
            let align_base = cdn_content_range.map(|(s, _, _)| s).unwrap_or(fetch_start);
            decrypt_encraw(key_hex, align_base, &mut bytes)?;
        }
    }

    let prefix_skip = (req_start.saturating_sub(fetch_start)) as usize;
    let body = if prefix_skip < bytes.len() {
        &bytes[prefix_skip..]
    } else {
        &[]
    };

    if status_code == 206 || req_start > 0 {
        if status_code != 206 && req_start >= bytes.len() as u64 {
            let hdrs = [("Content-Range", format!("bytes */{}", bytes.len()))];
            let _ = write_response(&mut writer_half, "416 Range Not Satisfiable", &hdrs, b"").await;
            return Ok(());
        }
        let total_str = if status_code == 206 {
            cdn_content_range
                .and_then(|(_, _, t)| t)
                .map(|t| t.to_string())
                .unwrap_or_else(|| "*".to_string())
        } else {
            bytes.len().to_string()
        };
        let end_byte = if body.is_empty() {
            req_start
        } else {
            req_start + body.len() as u64 - 1
        };
        let hdrs = [
            ("Content-Type", mime.to_string()),
            ("Accept-Ranges", "bytes".to_string()),
            ("Access-Control-Allow-Origin", "*".to_string()),
            (
                "Content-Range",
                format!("bytes {}-{}/{}", req_start, end_byte, total_str),
            ),
        ];
        let _ = write_response(&mut writer_half, "206 Partial Content", &hdrs, body).await;
    } else {
        let hdrs = [
            ("Content-Type", mime.to_string()),
            ("Accept-Ranges", "bytes".to_string()),
            ("Access-Control-Allow-Origin", "*".to_string()),
        ];
        let _ = write_response(&mut writer_half, "200 OK", &hdrs, body).await;
    }

    Ok(())
}

#[cfg(test)]
mod shared_audio_tests {
    use super::*;

    #[test]
    fn full_audio_range() {
        assert_eq!(shared_audio_range(100, None), Some((0, 99)));
    }

    #[test]
    fn open_audio_range() {
        assert_eq!(
            shared_audio_range(100, Some((40, None))),
            Some((40, 99))
        );
    }

    #[test]
    fn bounded_audio_range() {
        assert_eq!(
            shared_audio_range(100, Some((20, Some(50)))),
            Some((20, 50))
        );
    }

    #[test]
    fn clamps_audio_range() {
        assert_eq!(
            shared_audio_range(100, Some((20, Some(500)))),
            Some((20, 99))
        );
    }

    #[test]
    fn rejects_invalid_audio_ranges() {
        assert_eq!(shared_audio_range(0, None), None);
        assert_eq!(shared_audio_range(100, Some((100, None))), None);
        assert_eq!(
            shared_audio_range(100, Some((50, Some(20)))),
            None
        );
    }

    #[test]
    fn distant_seek_uses_network() {
        assert!(shared_seek_available(100, 200));
        assert!(shared_seek_available(200, 200));
        assert!(!shared_seek_available(4 * 1024 * 1024, 100));
    }

    #[tokio::test]
    async fn shared_buffer_serves_exact_range() {
        use tokio::io::AsyncReadExt;

        let (_sender, receiver) = tokio::sync::watch::channel(
            b"0123456789".to_vec()
        );

        let shared = SharedAudioBuffer {
            data: receiver,
            total: 10,
            mime: "audio/mpeg",
            identity: Arc::new(()),
        };

        let (mut writer, mut reader) = tokio::io::duplex(4096);

        serve_shared_audio(
            &mut writer,
            shared,
            Some((2, Some(5))),
        ).await.unwrap();

        drop(writer);

        let mut result = Vec::new();
        reader.read_to_end(&mut result).await.unwrap();

        let response = String::from_utf8(result).unwrap();

        assert!(response.starts_with("HTTP/1.1 206"));
        assert!(response.contains("Content-Range: bytes 2-5/10"));
        assert!(response.contains("Content-Length: 4"));
        assert!(response.ends_with("\r\n\r\n2345"));
    }

    #[tokio::test]
    async fn shared_buffer_accepts_incremental_data() {
        let (sender, receiver) = tokio::sync::watch::channel(Vec::new());

        let mut output = SharedAudioWriter {
            sender,
            limit: 10,
        };

        output.write_all(b"01234").await.unwrap();
        assert_eq!(&*receiver.borrow(), b"01234");

        output.write_all(b"56789").await.unwrap();
        assert_eq!(&*receiver.borrow(), b"0123456789");

        assert!(output.write_all(b"X").await.is_err());
    }

    #[tokio::test]
    async fn shared_buffer_stops_without_consumers() {
        let (sender, receiver) = tokio::sync::watch::channel(Vec::new());

        let mut output = SharedAudioWriter {
            sender,
            limit: 10,
        };

        drop(receiver);

        assert!(output.write_all(b"123").await.is_err());
    }
}

#[cfg(test)]
mod playback_epoch_tests {
    use super::*;

    #[test]
    fn initial_epoch_is_inactive() {
        let playback = PlaybackEpoch::new();
        assert!(!playback.current(0));
        assert!(!playback.current(1));
    }

    #[test]
    fn advance_invalidates_previous_epoch() {
        let playback = PlaybackEpoch::new();
        let cache = Mutex::new(HashMap::new());
        let first = playback.advance(&cache);
        assert!(playback.current(first));

        let second = playback.advance(&cache);
        assert_ne!(first, second);
        assert!(!playback.current(first));
        assert!(playback.current(second));
    }

    #[test]
    fn cloned_epoch_observes_changes() {
        let playback = PlaybackEpoch::new();
        let other = playback.clone();
        let cache = Mutex::new(HashMap::new());

        let first = playback.advance(&cache);
        assert!(other.current(first));

        let second = other.advance(&cache);
        assert!(playback.current(second));
        assert!(!playback.current(first));
    }

    #[tokio::test]
    async fn stale_work_is_not_started() {
        let playback = PlaybackEpoch::new();
        let cache = Mutex::new(HashMap::new());
        let first = playback.advance(&cache);
        playback.advance(&cache);

        let started = std::sync::atomic::AtomicBool::new(false);

        let result = playback.run(first, async {
            started.store(true, std::sync::atomic::Ordering::SeqCst);
            42u32
        }).await;

        assert_eq!(result, None);
        assert!(!started.load(std::sync::atomic::Ordering::SeqCst));
    }

    #[tokio::test]
    async fn current_work_completes() {
        let playback = PlaybackEpoch::new();
        let cache = Mutex::new(HashMap::new());
        let epoch = playback.advance(&cache);
        let result = playback.run(epoch, async { 42u32 }).await;
        assert_eq!(result, Some(42));
    }

    #[tokio::test]
    async fn pending_work_is_cancelled() {
        let playback = PlaybackEpoch::new();
        let cache = Mutex::new(HashMap::new());
        let epoch = playback.advance(&cache);
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let worker = playback.clone();

        let task = tokio::spawn(async move {
            worker.run(epoch, async move {
                let _ = started_tx.send(());
                std::future::pending::<u32>().await
            }).await
        });

        tokio::time::timeout(Duration::from_secs(2), started_rx)
            .await.unwrap().unwrap();

        playback.advance(&cache);

        let result = tokio::time::timeout(Duration::from_secs(2), task)
            .await.unwrap().unwrap();

        assert_eq!(result, None);
    }

    #[tokio::test]
    async fn same_epoch_allows_multiple_requests() {
        let playback = PlaybackEpoch::new();
        let cache = Mutex::new(HashMap::new());
        let epoch = playback.advance(&cache);

        let (a, b) = tokio::join!(
            playback.run(epoch, async { 1u32 }),
            playback.run(epoch, async { 2u32 }),
        );

        assert_eq!(a, Some(1));
        assert_eq!(b, Some(2));
    }

    #[test]
    fn completed_buffer_survives_epoch_change() {
        let playback = PlaybackEpoch::new();
        let cache = Mutex::new(HashMap::new());
        let (_, receiver) = tokio::sync::watch::channel(vec![1u8, 2, 3]);

        let entry = CachedStreamInfo {
            shared_audio: Some(SharedAudioBuffer {
                data: receiver,
                total: 3,
                mime: "audio/mpeg",
                identity: Arc::new(()),
            }),
            info: FileInfoResult {
                urls: Vec::new(),
                codec: "mp3".to_string(),
                transport: "raw".to_string(),
                key: None,
            },
            quality: "hq".to_string(),
            cached_at: Instant::now(),
        };

        crate::lock_mutex(&cache).insert("test".to_string(), entry);
        playback.advance(&cache);

        let guard = crate::lock_mutex(&cache);
        assert!(guard["test"].shared_audio.is_some());
    }

    #[test]
    fn incomplete_buffer_is_released() {
        let playback = PlaybackEpoch::new();
        let cache = Mutex::new(HashMap::new());
        let (_, receiver) = tokio::sync::watch::channel(vec![1u8, 2, 3]);

        let entry = CachedStreamInfo {
            shared_audio: Some(SharedAudioBuffer {
                data: receiver,
                total: 10,
                mime: "audio/mpeg",
                identity: Arc::new(()),
            }),
            info: FileInfoResult {
                urls: Vec::new(),
                codec: "mp3".to_string(),
                transport: "raw".to_string(),
                key: None,
            },
            quality: "hq".to_string(),
            cached_at: Instant::now(),
        };

        crate::lock_mutex(&cache).insert("test".to_string(), entry);
        playback.advance(&cache);

        let guard = crate::lock_mutex(&cache);
        assert!(guard["test"].shared_audio.is_none());
    }
}

#[cfg(test)]
mod prebuffer_integration_tests {
    use super::*;

    #[test]
    fn eligible_prebuffer_can_be_shared() {
        assert!(can_share_prebuffer(100, 500, 0));
        assert!(can_share_prebuffer(100, 500, 99));
    }

    #[test]
    fn empty_prebuffer_is_rejected() {
        assert!(!can_share_prebuffer(0, 500, 0));
    }

    #[test]
    fn complete_prebuffer_needs_no_tail() {
        assert!(!can_share_prebuffer(500, 500, 0));
        assert!(!can_share_prebuffer(501, 500, 0));
    }

    #[test]
    fn oversized_audio_keeps_existing_path() {
        assert!(!can_share_prebuffer(
            100,
            MAX_SHARED_AUDIO_BYTES + 1,
            0,
        ));

        assert!(can_share_prebuffer(
            100,
            MAX_SHARED_AUDIO_BYTES,
            0,
        ));
    }

    #[test]
    fn seek_outside_prebuffer_is_not_promoted() {
        assert!(!can_share_prebuffer(100, 500, 100));
        assert!(!can_share_prebuffer(100, 500, 450));
    }

    #[test]
    fn valid_tail_is_accepted() {
        assert!(valid_prebuffer_tail(
            206,
            Some((100, 499, Some(500))),
            Some(400),
            100,
            500,
        ));

        assert!(valid_prebuffer_tail(
            206,
            Some((100, 499, Some(500))),
            None,
            100,
            500,
        ));
    }

    #[test]
    fn full_response_is_not_joined_to_prebuffer() {
        assert!(!valid_prebuffer_tail(
            200,
            Some((100, 499, Some(500))),
            Some(400),
            100,
            500,
        ));
    }

    #[test]
    fn unexpected_tail_offset_is_rejected() {
        assert!(!valid_prebuffer_tail(
            206,
            Some((0, 499, Some(500))),
            Some(500),
            100,
            500,
        ));
    }

    #[test]
    fn unexpected_tail_length_is_rejected() {
        assert!(!valid_prebuffer_tail(
            206,
            Some((100, 499, Some(500))),
            Some(399),
            100,
            500,
        ));
    }

    #[test]
    fn mismatched_total_is_rejected() {
        assert!(!valid_prebuffer_tail(
            206,
            Some((100, 499, Some(501))),
            Some(400),
            100,
            500,
        ));

        assert!(!valid_prebuffer_tail(
            206,
            Some((100, 499, None)),
            Some(400),
            100,
            500,
        ));
    }

    #[test]
    fn different_sources_are_rejected() {
        let pre = PrebufferedHead {
            bytes: Arc::new(vec![1, 2, 3]),
            source_urls: Arc::new(vec!["source-a".to_string()]),
            source_codec: "mp3".to_string(),
            source_transport: "raw".to_string(),
            total_size: Some(10),
            mime: "audio/mpeg",
            cached_at: Instant::now(),
        };

        let mut info = FileInfoResult {
            urls: vec!["source-a".to_string()],
            codec: "mp3".to_string(),
            transport: "raw".to_string(),
            key: None,
        };

        assert!(prebuffer_matches_source(&pre, &info));

        info.urls = vec!["source-b".to_string()];

        assert!(!prebuffer_matches_source(&pre, &info));
    }

    #[tokio::test]
    async fn shared_buffer_accepts_prefilled_head() {
        use tokio::io::AsyncWriteExt;

        let (sender, receiver) = tokio::sync::watch::channel(vec![1u8, 2, 3]);

        let mut output = SharedAudioWriter {
            sender,
            limit: 6,
        };

        output.write_all(&[4, 5, 6]).await.unwrap();

        assert_eq!(
            receiver.borrow().as_slice(),
            &[1, 2, 3, 4, 5, 6],
        );

        assert!(output.write_all(&[7]).await.is_err());
    }

    #[tokio::test]
    async fn shared_buffer_serves_range_across_prebuffer_boundary() {
        use tokio::io::AsyncReadExt;

        let (_sender, receiver) =
            tokio::sync::watch::channel(vec![1u8, 2, 3, 4, 5, 6]);

        let shared = SharedAudioBuffer {
            data: receiver,
            total: 6,
            mime: "audio/mpeg",
            identity: Arc::new(()),
        };

        let (mut writer, mut reader) = tokio::io::duplex(1024);

        serve_shared_audio(
            &mut writer,
            shared,
            Some((1, Some(4))),
        ).await.unwrap();

        drop(writer);

        let mut response = Vec::new();
        reader.read_to_end(&mut response).await.unwrap();

        let boundary = response.windows(4)
            .position(|w| w == b"\r\n\r\n")
            .unwrap() + 4;

        assert_eq!(&response[boundary..], &[2, 3, 4, 5]);

        let headers = String::from_utf8_lossy(&response[..boundary]);

        assert!(headers.contains("206 Partial Content"));
        assert!(headers.contains("Content-Range: bytes 1-4/6"));
        assert!(headers.contains("Content-Length: 4"));
    }
}
