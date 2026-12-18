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
) -> Result<SharedAudioBuffer, reqwest::Response> {
    if total == 0 || total > MAX_SHARED_AUDIO_BYTES {
        return Err(response);
    }

    let (sender, receiver) = tokio::sync::watch::channel(
        Vec::with_capacity(total as usize)
    );

    let identity = Arc::new(());

    let shared = SharedAudioBuffer {
        data: receiver,
        total,
        mime,
        identity: Arc::clone(&identity),
    };

    {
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
    pub bytes: Vec<u8>,
    pub total_size: Option<u64>,
    pub mime: &'static str,
    pub cached_at: Instant,
}

#[derive(Clone)]
pub struct ProxyContext {
    pub http_client: reqwest::Client,
    pub stream_client: reqwest::Client,
    pub config: Arc<Mutex<YandexConfig>>,
    pub stream_cache: Arc<Mutex<HashMap<String, CachedStreamInfo>>>,
    pub prebuffer_cache: Arc<Mutex<HashMap<String, PrebufferedHead>>>,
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
    insert_stream_cache(&ctx.stream_cache, cache_key, info.clone(), quality);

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
    let mime = codec_mime(&info.codec);
    let range_hdr = format!("bytes=0-{}", PREBUFFER_BYTES - 1);
    let resp = fetch_cdn_with_refresh(ctx, track_id, quality, &mut info, Some(&range_hdr)).await?;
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

    let mut bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading prebuffer body: {}", e))?
        .to_vec();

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
            bytes,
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
