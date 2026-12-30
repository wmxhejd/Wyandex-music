use std::io::{self, Read, Seek, SeekFrom, Write};
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample, Stream, StreamConfig};
use ringbuf::traits::{Consumer, Observer, Producer, Split};
use ringbuf::{HeapCons, HeapProd, HeapRb};
use serde::Serialize;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{Decoder, DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphError;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::{Time, TimeBase};

const RING_SECONDS_NUM: usize = 3;
const RING_SECONDS_DEN: usize = 2;
const TIME_UPDATE_INTERVAL: Duration = Duration::from_millis(100);
const GAIN_RAMP_COEFF: f32 = 0.008;
const FADE_HOLD_SECS: f64 = 0.1;
const FADE_RAMP_SECS: f64 = 0.4;
const FADE_SAFETY_TIMEOUT: Duration = Duration::from_millis(650);
const FADE_CMD_NONE: u32 = 0;
const FADE_CMD_IN: u32 = 1;
const FADE_CMD_OUT: u32 = 2;

fn smoothstep(t: f32) -> f32 {
    let x = t.clamp(0.0, 1.0);
    x * x * (3.0 - 2.0 * x)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum FadeStage {
    Silent,
    InHold { done: u64 },
    InRamp { done: u64, start: u32 },
    Steady,
    OutRamp { done: u64, start: u32 },
    OutHold { done: u64 },
}

struct FadeEnvelope {
    hold_frames: u64,
    ramp_frames: u64,
    stage: FadeStage,
    current: f32,
}

impl FadeEnvelope {
    fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(1) as f64;
        Self {
            hold_frames: (sr * FADE_HOLD_SECS).round().max(1.0) as u64,
            ramp_frames: (sr * FADE_RAMP_SECS).round().max(1.0) as u64,
            stage: FadeStage::Silent,
            current: 0.0,
        }
    }

    fn trigger_in(&mut self) {
        if self.current <= 0.001 {
            self.current = 0.0;
            self.stage = FadeStage::InHold { done: 0 };
        } else {
            self.stage = FadeStage::InRamp {
                done: 0,
                start: self.current.clamp(0.0, 1.0).to_bits(),
            };
        }
    }

    fn trigger_out(&mut self) {
        if self.current <= 0.001 {
            self.current = 0.0;
            self.stage = FadeStage::OutHold { done: 0 };
        } else {
            self.stage = FadeStage::OutRamp {
                done: 0,
                start: self.current.clamp(0.0, 1.0).to_bits(),
            };
        }
    }

    fn next_frame(&mut self) -> (f32, bool) {
        match self.stage {
            FadeStage::Silent => {
                self.current = 0.0;
                (0.0, false)
            }
            FadeStage::Steady => {
                self.current = 1.0;
                (1.0, false)
            }
            FadeStage::InHold { done } => {
                self.current = 0.0;
                let next = done + 1;
                if next >= self.hold_frames {
                    self.stage = FadeStage::InRamp { done: 0, start: 0.0_f32.to_bits() };
                } else {
                    self.stage = FadeStage::InHold { done: next };
                }
                (0.0, false)
            }
            FadeStage::InRamp { done, start } => {
                let start_v = f32::from_bits(start);
                let next = done + 1;
                let t = (next as f32) / (self.ramp_frames as f32);
                let v = start_v + (1.0 - start_v) * smoothstep(t);
                self.current = v;
                if next >= self.ramp_frames {
                    self.current = 1.0;
                    self.stage = FadeStage::Steady;
                } else {
                    self.stage = FadeStage::InRamp { done: next, start };
                }
                (self.current, false)
            }
            FadeStage::OutRamp { done, start } => {
                let start_v = f32::from_bits(start);
                let next = done + 1;
                let t = (next as f32) / (self.ramp_frames as f32);
                let v = start_v * (1.0 - smoothstep(t));
                self.current = v;
                if next >= self.ramp_frames {
                    self.current = 0.0;
                    self.stage = FadeStage::OutHold { done: 0 };
                } else {
                    self.stage = FadeStage::OutRamp { done: next, start };
                }
                (self.current, false)
            }
            FadeStage::OutHold { done } => {
                self.current = 0.0;
                let next = done + 1;
                if next >= self.hold_frames {
                    self.stage = FadeStage::Silent;
                    (0.0, true)
                } else {
                    self.stage = FadeStage::OutHold { done: next };
                    (0.0, false)
                }
            }
        }
    }
}
const MAX_HTTP_HEADER_BYTES: usize = 64 * 1024;
const READ_BUF_BYTES: usize = 16 * 1024;

#[derive(Clone, Copy)]
struct SampleSlot {
    gen: u32,
    val: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AudioEvent {
    Loaded {
        #[serde(rename = "trackId")]
        track_id: String,
        gen: u64,
        duration: f64,
    },
    Playing {
        #[serde(rename = "trackId")]
        track_id: String,
        gen: u64,
    },
    Paused {
        #[serde(rename = "trackId")]
        track_id: String,
        gen: u64,
    },
    Seeked {
        #[serde(rename = "trackId")]
        track_id: String,
        gen: u64,
        position: f64,
    },
    TimeUpdate {
        #[serde(rename = "trackId")]
        track_id: String,
        gen: u64,
        position: f64,
        duration: f64,
    },
    Ended {
        #[serde(rename = "trackId")]
        track_id: String,
        gen: u64,
        position: f64,
    },
    Error {
        #[serde(rename = "trackId")]
        track_id: String,
        gen: u64,
        message: String,
    },
}

enum EngineCmd {
    Load {
        url: String,
        track_id: String,
        gen: u64,
        autoplay: bool,
        volume: f32,
    },
    Play,
    Pause,
    Seek(f64),
    SetVolume(f32),
    Stop,
}

struct SharedOutput {
    target_gain_bits: AtomicU32,
    active_sample_gen: AtomicU32,
    base_pos_bits: AtomicU64,
    current_pos_bits: AtomicU64,
    eof_sample_gen: AtomicU32,
    drained_sample_gen: AtomicU32,
    is_playing: AtomicBool,
    fade_cmd: AtomicU32,
    fade_seq: AtomicU32,
    fade_out_done_seq: AtomicU32,
}

impl SharedOutput {
    fn new() -> Self {
        Self {
            target_gain_bits: AtomicU32::new(0.5_f32.to_bits()),
            active_sample_gen: AtomicU32::new(0),
            base_pos_bits: AtomicU64::new(0.0_f64.to_bits()),
            current_pos_bits: AtomicU64::new(0.0_f64.to_bits()),
            eof_sample_gen: AtomicU32::new(0),
            drained_sample_gen: AtomicU32::new(0),
            is_playing: AtomicBool::new(false),
            fade_cmd: AtomicU32::new(FADE_CMD_NONE),
            fade_seq: AtomicU32::new(0),
            fade_out_done_seq: AtomicU32::new(0),
        }
    }

    fn request_fade_in(&self) -> u32 {
        self.fade_cmd.store(FADE_CMD_IN, Ordering::Release);
        self.fade_seq.fetch_add(1, Ordering::AcqRel) + 1
    }

    fn request_fade_out(&self) -> u32 {
        self.fade_cmd.store(FADE_CMD_OUT, Ordering::Release);
        self.fade_seq.fetch_add(1, Ordering::AcqRel) + 1
    }

    fn set_gain(&self, gain: f32) {
        let clamped = gain.clamp(0.0, 1.0);
        self.target_gain_bits.store(clamped.to_bits(), Ordering::Relaxed);
    }

    fn set_position_reset(&self, sample_gen: u32, pos_secs: f64) {
        let safe_pos = if pos_secs.is_finite() && pos_secs >= 0.0 { pos_secs } else { 0.0 };
        self.eof_sample_gen.store(0, Ordering::Release);
        self.base_pos_bits.store(safe_pos.to_bits(), Ordering::Release);
        self.current_pos_bits.store(safe_pos.to_bits(), Ordering::Release);
        self.active_sample_gen.store(sample_gen, Ordering::Release);
    }

    fn current_pos(&self) -> f64 {
        let v = f64::from_bits(self.current_pos_bits.load(Ordering::Relaxed));
        if v.is_finite() && v >= 0.0 { v } else { 0.0 }
    }
}

pub struct AudioEngine {
    cmd_tx: mpsc::Sender<EngineCmd>,
    next_gen: AtomicU64,
    active_gen: Arc<AtomicU64>,
    #[cfg_attr(target_os = "linux", allow(dead_code))]
    shared: Arc<SharedOutput>,
}

impl AudioEngine {
    pub fn new(on_event: Arc<dyn Fn(AudioEvent) + Send + Sync>) -> Self {
        let (cmd_tx, cmd_rx) = mpsc::channel::<EngineCmd>();
        let active_gen = Arc::new(AtomicU64::new(0));
        let active_gen_thread = Arc::clone(&active_gen);
        let shared = Arc::new(SharedOutput::new());
        let shared_thread = Arc::clone(&shared);

        std::thread::Builder::new()
            .name("audio-engine".to_string())
            .spawn(move || {
                engine_thread(cmd_rx, active_gen_thread, shared_thread, on_event);
            })
            .expect("Failed to spawn audio-engine thread");

        Self {
            cmd_tx,
            next_gen: AtomicU64::new(0),
            active_gen,
            shared,
        }
    }

    pub fn load(&self, url: String, track_id: String, autoplay: bool, volume: f32) -> u64 {
        let gen = self.next_gen.fetch_add(1, Ordering::AcqRel) + 1;
        self.active_gen.store(gen, Ordering::Release);
        #[cfg(not(target_os = "linux"))]
        self.shared.set_gain(volume);
        let _ = self.cmd_tx.send(EngineCmd::Load {
            url,
            track_id,
            gen,
            autoplay,
            volume,
        });
        gen
    }

    pub fn play(&self) {
        let _ = self.cmd_tx.send(EngineCmd::Play);
    }

    pub fn pause(&self) {
        let _ = self.cmd_tx.send(EngineCmd::Pause);
    }

    pub fn seek(&self, position_secs: f64) {
        let _ = self.cmd_tx.send(EngineCmd::Seek(position_secs));
    }

    pub fn set_volume(&self, volume: f32) {
        #[cfg(not(target_os = "linux"))]
        self.shared.set_gain(volume);
        let _ = self.cmd_tx.send(EngineCmd::SetVolume(volume));
    }

    pub fn stop(&self) {
        let gen = self.next_gen.fetch_add(1, Ordering::AcqRel) + 1;
        self.active_gen.store(gen, Ordering::Release);
        let _ = self.cmd_tx.send(EngineCmd::Stop);
    }
}

fn parse_content_range_len(header: &str) -> Option<u64> {
    let (_, total) = header.trim().rsplit_once("/")?;
    let t = total.trim();
    if t == "*" { None } else { t.parse::<u64>().ok() }
}

fn parse_local_http_url(url: &str) -> Result<(String, String), String> {
    let rest = url
        .strip_prefix("http://")
        .ok_or_else(|| "Only http:// proxy URLs are supported".to_string())?;
    let (host_port, path) = match rest.find("/") {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    if host_port.is_empty() {
        return Err("Empty proxy host".to_string());
    }
    Ok((host_port.to_string(), path.to_string()))
}

struct ParsedHttpHead {
    status: u16,
    mime: Option<String>,
    content_length: Option<u64>,
    total_from_range: Option<u64>,
    body_prefix: Vec<u8>,
}

fn parse_http_head(raw: &[u8], header_end: usize) -> Result<ParsedHttpHead, String> {
    let head_str = std::str::from_utf8(&raw[..header_end])
        .map_err(|_| "Invalid HTTP header encoding".to_string())?;
    let mut lines = head_str.split("\r\n");
    let status_line = lines.next().ok_or_else(|| "Empty HTTP response".to_string())?;
    let status = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| format!("Invalid HTTP status line: {}", status_line))?;

    let mut mime = None;
    let mut content_length = None;
    let mut total_from_range = None;

    for line in lines {
        if let Some((k, v)) = line.split_once(":") {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            if key == "content-type" {
                mime = Some(val.to_string());
            } else if key == "content-length" {
                content_length = val.parse::<u64>().ok();
            } else if key == "content-range" {
                total_from_range = parse_content_range_len(val);
            }
        }
    }

    Ok(ParsedHttpHead {
        status,
        mime,
        content_length,
        total_from_range,
        body_prefix: raw[header_end + 4..].to_vec(),
    })
}

fn http_get_raw(host_port: &str, path: &str, start: u64) -> Result<(TcpStream, ParsedHttpHead), String> {
    let mut stream = TcpStream::connect(host_port)
        .map_err(|e| format!("Proxy connect failed ({}): {}", host_port, e))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(20)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_nodelay(true);

    let mut req = format!(
        "GET {} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n",
        path, host_port
    );
    if start > 0 {
        req.push_str(&format!("Range: bytes={}-\r\n", start));
    }
    req.push_str("\r\n");
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("Proxy write failed: {}", e))?;

    let mut raw = Vec::with_capacity(1024);
    let mut tmp = [0u8; 2048];
    let header_end = loop {
        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
        if raw.len() >= MAX_HTTP_HEADER_BYTES {
            return Err("Proxy response headers too large".to_string());
        }
        let n = stream
            .read(&mut tmp)
            .map_err(|e| format!("Proxy header read failed: {}", e))?;
        if n == 0 {
            return Err("Proxy closed connection before headers".to_string());
        }
        raw.extend_from_slice(&tmp[..n]);
    };

    let head = parse_http_head(&raw, header_end)?;
    Ok((stream, head))
}

struct ProxyInner {
    stream: Option<TcpStream>,
    buf: Vec<u8>,
    buf_offset: usize,
    buf_start_pos: u64,
    pos: u64,
    skip_bytes: u64,
    eof: bool,
}

struct ProxyMediaSource {
    host_port: String,
    path: String,
    total_len: Option<u64>,
    my_gen: u64,
    active_gen: Arc<AtomicU64>,
    inner: Mutex<ProxyInner>,
}

impl ProxyMediaSource {
    fn open(
        url: &str,
        my_gen: u64,
        active_gen: Arc<AtomicU64>,
    ) -> Result<(Self, Option<String>), String> {
        let (host_port, path) = parse_local_http_url(url)?;
        let (stream, head) = http_get_raw(&host_port, &path, 0)?;
        if head.status >= 400 {
            return Err(format!("Stream HTTP {}", head.status));
        }
        let total_len = head
            .total_from_range
            .or_else(|| if head.status == 200 { head.content_length } else { None });

        Ok((
            Self {
                host_port,
                path,
                total_len,
                my_gen,
                active_gen,
                inner: Mutex::new(ProxyInner {
                    stream: Some(stream),
                    buf: head.body_prefix,
                    buf_offset: 0,
                    buf_start_pos: 0,
                    pos: 0,
                    skip_bytes: 0,
                    eof: false,
                }),
            },
            head.mime,
        ))
    }

    fn reconnect_at(&self, inner: &mut ProxyInner, target: u64) -> io::Result<()> {
        if self.active_gen.load(Ordering::Acquire) != self.my_gen {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "superseded"));
        }
        let (stream, head) = http_get_raw(&self.host_port, &self.path, target)
            .map_err(|e| io::Error::new(io::ErrorKind::Other, e))?;

        if head.status == 416 {
            inner.stream = None;
            inner.buf.clear();
            inner.buf_offset = 0;
            inner.buf_start_pos = target;
            inner.pos = target;
            inner.skip_bytes = 0;
            inner.eof = true;
            return Ok(());
        }
        if head.status >= 400 {
            return Err(io::Error::new(io::ErrorKind::Other, format!("Seek HTTP {}", head.status)));
        }

        inner.buf = head.body_prefix;
        inner.buf_offset = 0;
        inner.buf_start_pos = target;
        inner.pos = target;
        inner.skip_bytes = if target > 0 && head.status == 200 { target } else { 0 };
        inner.eof = false;
        inner.stream = Some(stream);
        Ok(())
    }
}

impl Read for ProxyMediaSource {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if self.active_gen.load(Ordering::Acquire) != self.my_gen {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "superseded"));
        }
        let mut inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        loop {
            if inner.skip_bytes > 0 && inner.buf_offset < inner.buf.len() {
                let avail = (inner.buf.len() - inner.buf_offset) as u64;
                if inner.skip_bytes >= avail {
                    inner.skip_bytes -= avail;
                    inner.buf_offset = inner.buf.len();
                } else {
                    inner.buf_offset += inner.skip_bytes as usize;
                    inner.skip_bytes = 0;
                }
            }
            if inner.buf_offset < inner.buf.len() {
                let avail = inner.buf.len() - inner.buf_offset;
                let n = avail.min(out.len());
                out[..n].copy_from_slice(&inner.buf[inner.buf_offset..inner.buf_offset + n]);
                inner.buf_offset += n;
                inner.pos += n as u64;
                return Ok(n);
            }
            if inner.eof {
                return Ok(0);
            }
            if inner.stream.is_none() {
                let target = inner.pos;
                self.reconnect_at(&mut inner, target)?;
                if inner.eof {
                    return Ok(0);
                }
                continue;
            }
            if self.active_gen.load(Ordering::Acquire) != self.my_gen {
                return Err(io::Error::new(io::ErrorKind::Interrupted, "superseded"));
            }
            let mut tmp = [0u8; READ_BUF_BYTES];
            let read_res = inner.stream.as_mut().unwrap().read(&mut tmp);
            match read_res {
                Ok(0) => {
                    inner.stream = None;
                    inner.eof = true;
                    return Ok(0);
                }
                Ok(n) => {
                    inner.buf_start_pos = inner.pos;
                    inner.buf.clear();
                    inner.buf.extend_from_slice(&tmp[..n]);
                    inner.buf_offset = 0;
                }
                Err(e) => {
                    inner.stream = None;
                    return Err(e);
                }
            }
        }
    }
}

impl Seek for ProxyMediaSource {
    fn seek(&mut self, style: SeekFrom) -> io::Result<u64> {
        let mut inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let next = match style {
            SeekFrom::Start(p) => p,
            SeekFrom::Current(off) => {
                if off >= 0 {
                    inner.pos.saturating_add(off as u64)
                } else {
                    inner.pos.saturating_sub(off.unsigned_abs())
                }
            }
            SeekFrom::End(off) => {
                let total = self.total_len.ok_or_else(|| {
                    io::Error::new(io::ErrorKind::Unsupported, "Unknown stream length")
                })?;
                if off >= 0 {
                    total.saturating_add(off as u64)
                } else {
                    total.saturating_sub(off.unsigned_abs())
                }
            }
        };

        if let Some(total) = self.total_len {
            if next > total {
                inner.buf.clear();
                inner.buf_offset = 0;
                inner.buf_start_pos = next;
                inner.pos = next;
                inner.stream = None;
                inner.eof = true;
                return Ok(next);
            }
        }

        if next == inner.pos {
            return Ok(next);
        }

        let buf_end = inner.buf_start_pos + inner.buf.len() as u64;
        if inner.skip_bytes == 0 && !inner.buf.is_empty() && next >= inner.buf_start_pos && next <= buf_end {
            inner.buf_offset = (next - inner.buf_start_pos) as usize;
            inner.pos = next;
            inner.eof = false;
            return Ok(next);
        }

        inner.buf.clear();
        inner.buf_offset = 0;
        inner.buf_start_pos = next;
        inner.pos = next;
        inner.skip_bytes = 0;
        inner.stream = None;
        inner.eof = false;
        Ok(next)
    }
}

impl MediaSource for ProxyMediaSource {
    fn is_seekable(&self) -> bool {
        self.total_len.is_some()
    }

    fn byte_len(&self) -> Option<u64> {
        self.total_len
    }
}

struct LinearResampler {
    in_rate: u32,
    out_rate: u32,
    prev: (f32, f32),
    has_prev: bool,
    frac: f64,
}

impl LinearResampler {
    fn new(in_rate: u32, out_rate: u32) -> Self {
        Self {
            in_rate: in_rate.max(1),
            out_rate: out_rate.max(1),
            prev: (0.0, 0.0),
            has_prev: false,
            frac: 0.0,
        }
    }

    fn reset(&mut self) {
        self.prev = (0.0, 0.0);
        self.has_prev = false;
        self.frac = 0.0;
    }

    fn push_frame(&mut self, frame: (f32, f32), out: &mut Vec<(f32, f32)>) {
        if self.in_rate == self.out_rate {
            out.push(frame);
            return;
        }
        if !self.has_prev {
            self.prev = frame;
            self.has_prev = true;
            self.frac = 0.0;
            return;
        }
        let ratio = self.in_rate as f64 / self.out_rate as f64;
        while self.frac < 1.0 {
            let t = self.frac as f32;
            let l = self.prev.0 + (frame.0 - self.prev.0) * t;
            let r = self.prev.1 + (frame.1 - self.prev.1) * t;
            out.push((l, r));
            self.frac += ratio;
        }
        self.frac -= 1.0;
        self.prev = frame;
    }
}

fn frame_to_stereo(frame: &[f32]) -> (f32, f32) {
    match frame.len() {
        0 => (0.0, 0.0),
        1 => (frame[0], frame[0]),
        _ => (frame[0], frame[1]),
    }
}

fn stereo_to_output_sample(stereo: (f32, f32), ch: usize, out_channels: usize) -> f32 {
    if out_channels == 1 {
        (stereo.0 + stereo.1) * 0.5
    } else if ch == 0 {
        stereo.0
    } else if ch == 1 {
        stereo.1
    } else {
        0.0
    }
}

fn hint_from_mime(mime: Option<&str>) -> Hint {
    let mut hint = Hint::new();
    if let Some(m) = mime {
        let lower = m.to_ascii_lowercase();
        if lower.contains("flac") {
            hint.with_extension("flac");
        } else if lower.contains("mp4") || lower.contains("m4a") {
            hint.with_extension("m4a");
        } else if lower.contains("aac") {
            hint.with_extension("aac");
        } else if lower.contains("ogg") {
            hint.with_extension("ogg");
        } else if lower.contains("wav") {
            hint.with_extension("wav");
        } else if lower.contains("mpeg") || lower.contains("mp3") {
            hint.with_extension("mp3");
        }
    }
    hint
}

struct OutputHandle {
    stream: Stream,
    sample_rate: u32,
    channels: usize,
    prod: HeapProd<SampleSlot>,
}

fn build_typed_stream<T>(
    device: &cpal::Device,
    config: StreamConfig,
    channels: usize,
    out_rate: u32,
    mut cons: HeapCons<SampleSlot>,
    shared: Arc<SharedOutput>,
) -> Result<Stream, String>
where
    T: SizedSample + FromSample<f32>,
{
    let mut cur_gain = f32::from_bits(shared.target_gain_bits.load(Ordering::Relaxed));
    let mut cb_gen: u32 = 0;
    let mut cb_base_pos: f64 = 0.0;
    let mut cb_frames: u64 = 0;
    let mut fade = FadeEnvelope::new(out_rate);
    let mut cb_fade_seq: u32 = 0;
    let mut cb_fade_val: f32 = 0.0;
    let ch = channels.max(1) as f64;
    let rate = out_rate.max(1) as f64;

    device
        .build_output_stream(
            config,
            move |data: &mut [T], _| {
                let target_gen = shared.active_sample_gen.load(Ordering::Acquire);
                if target_gen != cb_gen {
                    cb_gen = target_gen;
                    cb_base_pos = f64::from_bits(shared.base_pos_bits.load(Ordering::Acquire));
                    cb_frames = 0;
                }
                let fseq = shared.fade_seq.load(Ordering::Acquire);
                if fseq != cb_fade_seq {
                    cb_fade_seq = fseq;
                    match shared.fade_cmd.load(Ordering::Acquire) {
                        FADE_CMD_IN => fade.trigger_in(),
                        FADE_CMD_OUT => fade.trigger_out(),
                        _ => {}
                    }
                }
                let target_gain = f32::from_bits(shared.target_gain_bits.load(Ordering::Relaxed));
                let playing = shared.is_playing.load(Ordering::Acquire);
                let mut frame_sample_idx = 0usize;
                let mut played_samples = 0u64;

                for slot in data.iter_mut() {
                    if !playing || target_gen == 0 {
                        *slot = T::from_sample(0.0);
                        continue;
                    }
                    let mut val = 0.0_f32;
                    while let Some(s) = cons.try_pop() {
                        if s.gen == target_gen {
                            val = s.val;
                            played_samples += 1;
                            break;
                        }
                    }
                    if frame_sample_idx == 0 {
                        cur_gain += (target_gain - cur_gain) * GAIN_RAMP_COEFF;
                        let (fv, out_done) = fade.next_frame();
                        cb_fade_val = fv;
                        if out_done {
                            shared.fade_out_done_seq.store(cb_fade_seq, Ordering::Release);
                        }
                    }
                    frame_sample_idx += 1;
                    if frame_sample_idx >= channels.max(1) {
                        frame_sample_idx = 0;
                    }
                    *slot = T::from_sample((val * cur_gain * cb_fade_val).clamp(-1.0, 1.0));
                }

                if playing && target_gen != 0 {
                    if played_samples > 0 {
                        cb_frames += played_samples;
                        let pos = cb_base_pos + (cb_frames as f64) / (ch * rate);
                        shared.current_pos_bits.store(pos.to_bits(), Ordering::Relaxed);
                    }
                    if shared.eof_sample_gen.load(Ordering::Acquire) == target_gen && cons.is_empty() {
                        shared.drained_sample_gen.store(target_gen, Ordering::Release);
                    }
                }
            },
            move |err| {
                eprintln!("[audio] cpal output stream error: {}", err);
            },
            None,
        )
        .map_err(|e| format!("Failed building output stream: {}", e))
}

fn linear_to_volume_pct(linear: f32) -> u32 {
    (linear.clamp(0.0, 1.0).cbrt() * 100.0).round().clamp(0.0, 100.0) as u32
}

fn apply_engine_volume(linear: f32, shared: &SharedOutput) {
    #[cfg(target_os = "linux")]
    {
        let pct = linear_to_volume_pct(linear);
        if crate::commands::set_rust_sink_input_volume(pct) {
            shared.set_gain(1.0);
        } else {
            shared.set_gain(linear);
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        shared.set_gain(linear);
    }
}

fn open_output(shared: Arc<SharedOutput>) -> Result<OutputHandle, String> {
    let host = cpal::default_host();
    let device = host
        .default_output_device()
        .ok_or_else(|| "No audio output device available".to_string())?;
    let supported = device
        .default_output_config()
        .map_err(|e| format!("Output config error: {}", e))?;
    let sample_rate = supported.sample_rate();
    let channels = (supported.channels() as usize).max(1);
    let fmt = supported.sample_format();
    let config: StreamConfig = supported.into();

    let cap = ((sample_rate as usize) * channels * RING_SECONDS_NUM / RING_SECONDS_DEN).max(8192);
    let rb = HeapRb::<SampleSlot>::new(cap);
    let (prod, cons) = rb.split();

    let stream = match fmt {
        SampleFormat::F32 => build_typed_stream::<f32>(&device, config, channels, sample_rate, cons, shared)?,
        SampleFormat::I16 => build_typed_stream::<i16>(&device, config, channels, sample_rate, cons, shared)?,
        SampleFormat::U16 => build_typed_stream::<u16>(&device, config, channels, sample_rate, cons, shared)?,
        SampleFormat::I32 => build_typed_stream::<i32>(&device, config, channels, sample_rate, cons, shared)?,
        SampleFormat::I8 => build_typed_stream::<i8>(&device, config, channels, sample_rate, cons, shared)?,
        SampleFormat::U8 => build_typed_stream::<u8>(&device, config, channels, sample_rate, cons, shared)?,
        other => return Err(format!("Unsupported output sample format: {:?}", other)),
    };

    Ok(OutputHandle {
        stream,
        sample_rate,
        channels,
        prod,
    })
}

struct LoadedTrack {
    url: String,
    track_id: String,
    gen: u64,
    sample_gen: u32,
    format: Box<dyn FormatReader>,
    decoder: Box<dyn Decoder>,
    audio_track_id: u32,
    time_base: Option<TimeBase>,
    duration: f64,
    resampler: LinearResampler,
    pending_samples: Vec<f32>,
    pending_idx: usize,
    sample_buf: Option<SampleBuffer<f32>>,
    stereo_scratch: Vec<(f32, f32)>,
    eof: bool,
    ended_emitted: bool,
    is_playing: bool,
}

fn open_track(
    url: String,
    track_id: String,
    gen: u64,
    sample_gen: u32,
    active_gen: &Arc<AtomicU64>,
    out_rate: u32,
) -> Result<LoadedTrack, String> {
    let (source, mime) = ProxyMediaSource::open(&url, gen, Arc::clone(active_gen))?;
    let mss = MediaSourceStream::new(Box::new(source), Default::default());
    let hint = hint_from_mime(mime.as_deref());
    let probed = symphonia::default::get_probe()
        .format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default())
        .map_err(|e| format!("Audio probe failed: {}", e))?;

    let format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or_else(|| "No supported audio track".to_string())?;

    let audio_track_id = track.id;
    let time_base = track.codec_params.time_base;
    let in_rate = track.codec_params.sample_rate.unwrap_or(44100);
    let duration = match (track.codec_params.n_frames, time_base) {
        (Some(n_frames), Some(tb)) => {
            let t = tb.calc_time(n_frames);
            (t.seconds as f64 + t.frac).max(0.0)
        }
        _ => 0.0,
    };

    let decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| format!("Decoder init failed: {}", e))?;

    Ok(LoadedTrack {
        url,
        track_id,
        gen,
        sample_gen,
        format,
        decoder,
        audio_track_id,
        time_base,
        duration,
        resampler: LinearResampler::new(in_rate, out_rate),
        pending_samples: Vec::new(),
        pending_idx: 0,
        sample_buf: None,
        stereo_scratch: Vec::new(),
        eof: false,
        ended_emitted: false,
        is_playing: false,
    })
}

fn time_from_seeked(seeked_ts: u64, time_base: Option<TimeBase>, fallback: f64) -> f64 {
    if let Some(tb) = time_base {
        let t = tb.calc_time(seeked_ts);
        (t.seconds as f64 + t.frac).max(0.0)
    } else {
        fallback.max(0.0)
    }
}

struct PendingLoad {
    url: String,
    track_id: String,
    gen: u64,
    autoplay: bool,
    volume: f32,
}

enum PendingAfterFade {
    Pause,
    Stop,
    Load(PendingLoad),
}

fn engine_thread(
    cmd_rx: mpsc::Receiver<EngineCmd>,
    active_gen: Arc<AtomicU64>,
    shared: Arc<SharedOutput>,
    on_event: Arc<dyn Fn(AudioEvent) + Send + Sync>,
) {
    let mut output: Option<OutputHandle> = None;
    let mut loaded: Option<LoadedTrack> = None;
    let mut sample_gen_counter: u32 = 0;
    let mut last_time_emit = Instant::now();
    let mut target_linear_vol: f32 = 0.5;
    let mut pending_after_fade: Option<(u32, Instant, PendingAfterFade)> = None;

    let mut next_sample_gen = || -> u32 {
        sample_gen_counter = sample_gen_counter.wrapping_add(1).max(1);
        sample_gen_counter
    };

    let ensure_output = |output: &mut Option<OutputHandle>| -> Result<(), String> {
        if output.is_none() {
            *output = Some(open_output(Arc::clone(&shared))?);
        }
        Ok(())
    };

    let execute_load = |req: PendingLoad,
                        output: &mut Option<OutputHandle>,
                        loaded: &mut Option<LoadedTrack>,
                        target_linear_vol: &mut f32,
                        last_time_emit: &mut Instant,
                        sg: u32| {
        if active_gen.load(Ordering::Acquire) != req.gen {
            return;
        }
        shared.is_playing.store(false, Ordering::Release);
        *target_linear_vol = req.volume.clamp(0.0, 1.0);
        apply_engine_volume(*target_linear_vol, &shared);
        if let Some(ref out) = output {
            let _ = out.stream.pause();
        }
        *loaded = None;

        if let Err(err) = ensure_output(output) {
            if active_gen.load(Ordering::Acquire) == req.gen {
                on_event(AudioEvent::Error {
                    track_id: req.track_id,
                    gen: req.gen,
                    message: err,
                });
            }
            return;
        }
        apply_engine_volume(*target_linear_vol, &shared);
        if !req.autoplay {
            if let Some(ref out) = output {
                let _ = out.stream.pause();
            }
        }

        let out_rate = output.as_ref().map(|o| o.sample_rate).unwrap_or(48000);
        match open_track(req.url, req.track_id.clone(), req.gen, sg, &active_gen, out_rate) {
            Ok(mut track) => {
                if active_gen.load(Ordering::Acquire) != req.gen {
                    return;
                }
                let dur = track.duration;
                shared.set_position_reset(sg, 0.0);
                on_event(AudioEvent::Loaded {
                    track_id: req.track_id.clone(),
                    gen: req.gen,
                    duration: dur,
                });
                if req.autoplay {
                    track.is_playing = true;
                    shared.request_fade_in();
                    shared.is_playing.store(true, Ordering::Release);
                    if let Some(ref out) = output {
                        if let Err(e) = out.stream.play() {
                            on_event(AudioEvent::Error {
                                track_id: req.track_id,
                                gen: req.gen,
                                message: format!("Stream play failed: {}", e),
                            });
                            return;
                        }
                    }
                    apply_engine_volume(*target_linear_vol, &shared);
                    *last_time_emit = Instant::now();
                    on_event(AudioEvent::Playing {
                        track_id: req.track_id,
                        gen: req.gen,
                    });
                }
                *loaded = Some(track);
            }
            Err(err) => {
                if active_gen.load(Ordering::Acquire) == req.gen && !err.contains("superseded") {
                    on_event(AudioEvent::Error {
                        track_id: req.track_id,
                        gen: req.gen,
                        message: err,
                    });
                }
            }
        }
    };

    loop {
        if let Some((expected_seq, started_at, _)) = pending_after_fade.as_ref() {
            let done_seq = shared.fade_out_done_seq.load(Ordering::Acquire);
            let old_ended = loaded.as_ref().is_none_or(|t| t.ended_emitted || !t.is_playing);
            if done_seq == *expected_seq || started_at.elapsed() >= FADE_SAFETY_TIMEOUT || old_ended {
                let (_, _, action) = pending_after_fade.take().unwrap();
                match action {
                    PendingAfterFade::Pause => {
                        shared.is_playing.store(false, Ordering::Release);
                        if let Some(ref out) = output {
                            let _ = out.stream.pause();
                        }
                        if let Some(ref mut t) = loaded {
                            t.is_playing = false;
                        }
                    }
                    PendingAfterFade::Stop => {
                        shared.is_playing.store(false, Ordering::Release);
                        shared.set_position_reset(0, 0.0);
                        if let Some(ref out) = output {
                            let _ = out.stream.pause();
                        }
                        loaded = None;
                    }
                    PendingAfterFade::Load(req) => {
                        execute_load(req, &mut output, &mut loaded, &mut target_linear_vol, &mut last_time_emit, next_sample_gen());
                    }
                }
            }
        }

        let is_active_playing = loaded
            .as_ref()
            .is_some_and(|t| t.is_playing && !t.ended_emitted);

        let pending_cmd = if is_active_playing {
            cmd_rx.try_recv().ok()
        } else {
            match cmd_rx.recv_timeout(Duration::from_millis(25)) {
                Ok(c) => Some(c),
                Err(mpsc::RecvTimeoutError::Timeout) => None,
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        };

        if let Some(cmd) = pending_cmd {
            match cmd {
                EngineCmd::SetVolume(vol) => {
                    target_linear_vol = vol.clamp(0.0, 1.0);
                    apply_engine_volume(target_linear_vol, &shared);
                }
                EngineCmd::Stop => {
                    let playing_now = loaded.as_ref().is_some_and(|t| t.is_playing && !t.ended_emitted);
                    if playing_now {
                        if let Some((seq, started, _)) = pending_after_fade.take() {
                            pending_after_fade = Some((seq, started, PendingAfterFade::Stop));
                        } else {
                            let seq = shared.request_fade_out();
                            pending_after_fade = Some((seq, Instant::now(), PendingAfterFade::Stop));
                        }
                    } else {
                        pending_after_fade = None;
                        shared.is_playing.store(false, Ordering::Release);
                        shared.set_position_reset(0, 0.0);
                        if let Some(ref out) = output {
                            let _ = out.stream.pause();
                        }
                        loaded = None;
                    }
                }
                EngineCmd::Pause => {
                    let playing_now = loaded.as_ref().is_some_and(|t| t.is_playing && !t.ended_emitted);
                    if playing_now {
                        if let Some((seq, started, _)) = pending_after_fade.take() {
                            pending_after_fade = Some((seq, started, PendingAfterFade::Pause));
                        } else {
                            let seq = shared.request_fade_out();
                            pending_after_fade = Some((seq, Instant::now(), PendingAfterFade::Pause));
                        }
                        if let Some(ref t) = loaded {
                            on_event(AudioEvent::Paused {
                                track_id: t.track_id.clone(),
                                gen: t.gen,
                            });
                        }
                    } else {
                        shared.is_playing.store(false, Ordering::Release);
                        if let Some(ref out) = output {
                            let _ = out.stream.pause();
                        }
                        if let Some(ref mut t) = loaded {
                            t.is_playing = false;
                            on_event(AudioEvent::Paused {
                                track_id: t.track_id.clone(),
                                gen: t.gen,
                            });
                        }
                    }
                }
                EngineCmd::Play => {
                    let resuming_from_fade_out = matches!(pending_after_fade, Some((_, _, PendingAfterFade::Pause)));
                    if resuming_from_fade_out {
                        pending_after_fade = None;
                    }
                    if let Some(ref mut t) = loaded {
                        if let Err(err) = ensure_output(&mut output) {
                            on_event(AudioEvent::Error {
                                track_id: t.track_id.clone(),
                                gen: t.gen,
                                message: err,
                            });
                            continue;
                        }
                        if t.ended_emitted {
                            let new_sg = next_sample_gen();
                            let target = Time::from(0.0_f64);
                            let seek_ok = t
                                .format
                                .seek(SeekMode::Accurate, SeekTo::Time { time: target, track_id: Some(t.audio_track_id) })
                                .or_else(|_| t.format.seek(SeekMode::Coarse, SeekTo::Time { time: target, track_id: Some(t.audio_track_id) }));
                            if seek_ok.is_err() {
                                let out_rate = output.as_ref().map(|o| o.sample_rate).unwrap_or(48000);
                                if let Ok(reopened) = open_track(
                                    t.url.clone(),
                                    t.track_id.clone(),
                                    t.gen,
                                    new_sg,
                                    &active_gen,
                                    out_rate,
                                ) {
                                    *t = reopened;
                                }
                            } else {
                                t.sample_gen = new_sg;
                                t.decoder.reset();
                                t.resampler.reset();
                                t.pending_samples.clear();
                                t.pending_idx = 0;
                                t.eof = false;
                                t.ended_emitted = false;
                            }
                            shared.set_position_reset(t.sample_gen, 0.0);
                        }
                        t.is_playing = true;
                        shared.request_fade_in();
                        shared.is_playing.store(true, Ordering::Release);
                        if let Some(ref out) = output {
                            if let Err(e) = out.stream.play() {
                                on_event(AudioEvent::Error {
                                    track_id: t.track_id.clone(),
                                    gen: t.gen,
                                    message: format!("Stream play failed: {}", e),
                                });
                                continue;
                            }
                        }
                        apply_engine_volume(target_linear_vol, &shared);
                        last_time_emit = Instant::now();
                        on_event(AudioEvent::Playing {
                            track_id: t.track_id.clone(),
                            gen: t.gen,
                        });
                    }
                }
                EngineCmd::Seek(target_secs) => {
                    if let Some(ref mut t) = loaded {
                        let clamped = if target_secs.is_finite() && target_secs >= 0.0 {
                            if t.duration > 0.0 { target_secs.min(t.duration) } else { target_secs }
                        } else {
                            0.0
                        };
                        let new_sg = next_sample_gen();
                        let seek_res = t
                            .format
                            .seek(
                                SeekMode::Accurate,
                                SeekTo::Time {
                                    time: Time::from(clamped),
                                    track_id: Some(t.audio_track_id),
                                },
                            )
                            .or_else(|_| {
                                t.format.seek(
                                    SeekMode::Coarse,
                                    SeekTo::Time {
                                        time: Time::from(clamped),
                                        track_id: Some(t.audio_track_id),
                                    },
                                )
                            });
                        match seek_res {
                            Ok(seeked) => {
                                let actual = time_from_seeked(seeked.actual_ts, t.time_base, clamped);
                                t.sample_gen = new_sg;
                                t.decoder.reset();
                                t.resampler.reset();
                                t.pending_samples.clear();
                                t.pending_idx = 0;
                                t.eof = false;
                                t.ended_emitted = false;
                                shared.set_position_reset(new_sg, actual);
                                on_event(AudioEvent::Seeked {
                                    track_id: t.track_id.clone(),
                                    gen: t.gen,
                                    position: actual,
                                });
                            }
                            Err(_se) => {
                                let out_rate = output.as_ref().map(|o| o.sample_rate).unwrap_or(48000);
                                let was_playing = t.is_playing;
                                if let Ok(mut reopened) = open_track(
                                    t.url.clone(),
                                    t.track_id.clone(),
                                    t.gen,
                                    new_sg,
                                    &active_gen,
                                    out_rate,
                                ) {
                                    let _ = reopened.format.seek(
                                        SeekMode::Coarse,
                                        SeekTo::Time {
                                            time: Time::from(clamped),
                                            track_id: Some(reopened.audio_track_id),
                                        },
                                    );
                                    reopened.is_playing = was_playing;
                                    *t = reopened;
                                    shared.set_position_reset(new_sg, clamped);
                                    on_event(AudioEvent::Seeked {
                                        track_id: t.track_id.clone(),
                                        gen: t.gen,
                                        position: clamped,
                                    });
                                }
                            }
                        }
                    }
                }
                EngineCmd::Load {
                    url,
                    track_id,
                    gen,
                    autoplay,
                    volume,
                } => {
                    if active_gen.load(Ordering::Acquire) != gen {
                        continue;
                    }
                    let req = PendingLoad {
                        url,
                        track_id,
                        gen,
                        autoplay,
                        volume,
                    };
                    let playing_now = loaded.as_ref().is_some_and(|t| t.is_playing && !t.ended_emitted);
                    if playing_now {
                        if let Some((seq, started, _)) = pending_after_fade.take() {
                            pending_after_fade = Some((seq, started, PendingAfterFade::Load(req)));
                        } else {
                            let seq = shared.request_fade_out();
                            pending_after_fade = Some((seq, Instant::now(), PendingAfterFade::Load(req)));
                        }
                    } else {
                        pending_after_fade = None;
                        execute_load(req, &mut output, &mut loaded, &mut target_linear_vol, &mut last_time_emit, next_sample_gen());
                    }
                }
            }
            continue;
        }

        let (Some(ref mut t), Some(ref mut out)) = (loaded.as_mut(), output.as_mut()) else {
            continue;
        };
        if !t.is_playing || t.ended_emitted {
            continue;
        }

        let mut pushed_any = false;
        while t.pending_idx < t.pending_samples.len() {
            let slot = SampleSlot {
                gen: t.sample_gen,
                val: t.pending_samples[t.pending_idx],
            };
            if out.prod.try_push(slot).is_ok() {
                t.pending_idx += 1;
                pushed_any = true;
            } else {
                break;
            }
        }
        if t.pending_idx >= t.pending_samples.len() {
            t.pending_samples.clear();
            t.pending_idx = 0;
        }

        if pending_after_fade.is_none() && t.pending_samples.is_empty() && !t.eof {
            match t.format.next_packet() {
                Ok(packet) => {
                    if packet.track_id() != t.audio_track_id {
                        continue;
                    }
                    match t.decoder.decode(&packet) {
                        Ok(decoded) => {
                            let spec = *decoded.spec();
                            let src_ch = spec.channels.count().max(1);
                            let needed_rate = spec.rate.max(1);
                            if t.resampler.in_rate != needed_rate {
                                t.resampler = LinearResampler::new(needed_rate, out.sample_rate);
                            }
                            let cap = decoded.capacity() as u64;
                            let need_new_buf = t
                                .sample_buf
                                .as_ref()
                                .is_none_or(|b| (b.capacity() as u64) < cap * (src_ch as u64));
                            if need_new_buf {
                                t.sample_buf = Some(SampleBuffer::<f32>::new(cap, spec));
                            }
                            if let Some(ref mut sbuf) = t.sample_buf {
                                sbuf.copy_interleaved_ref(decoded);
                                let samples = sbuf.samples();
                                t.stereo_scratch.clear();
                                for frame in samples.chunks_exact(src_ch) {
                                    t.resampler.push_frame(frame_to_stereo(frame), &mut t.stereo_scratch);
                                }
                                t.pending_samples.clear();
                                t.pending_samples.reserve(t.stereo_scratch.len() * out.channels);
                                for &(l, r) in &t.stereo_scratch {
                                    for ch in 0..out.channels {
                                        t.pending_samples.push(stereo_to_output_sample((l, r), ch, out.channels));
                                    }
                                }
                                t.pending_idx = 0;
                            }
                        }
                        Err(SymphError::DecodeError(_)) => {}
                        Err(SymphError::IoError(_)) => {
                            t.eof = true;
                            shared.eof_sample_gen.store(t.sample_gen, Ordering::Release);
                        }
                        Err(SymphError::ResetRequired) => {
                            t.decoder.reset();
                        }
                        Err(e) => {
                            t.is_playing = false;
                            shared.is_playing.store(false, Ordering::Release);
                            let _ = out.stream.pause();
                            if pending_after_fade.is_none() {
                                on_event(AudioEvent::Error {
                                    track_id: t.track_id.clone(),
                                    gen: t.gen,
                                    message: format!("Decode error: {}", e),
                                });
                            }
                            continue;
                        }
                    }
                }
                Err(SymphError::IoError(e)) => {
                    if e.kind() == io::ErrorKind::Interrupted {
                        continue;
                    }
                    t.eof = true;
                    shared.eof_sample_gen.store(t.sample_gen, Ordering::Release);
                }
                Err(SymphError::ResetRequired) => {
                    t.decoder.reset();
                }
                Err(e) => {
                    t.is_playing = false;
                    shared.is_playing.store(false, Ordering::Release);
                    let _ = out.stream.pause();
                    if pending_after_fade.is_none() {
                        on_event(AudioEvent::Error {
                            track_id: t.track_id.clone(),
                            gen: t.gen,
                            message: format!("Packet error: {}", e),
                        });
                    }
                    continue;
                }
            }
        }

        if t.eof && t.pending_samples.is_empty() && shared.drained_sample_gen.load(Ordering::Acquire) == t.sample_gen {
            t.ended_emitted = true;
            t.is_playing = false;
            shared.is_playing.store(false, Ordering::Release);
            let _ = out.stream.pause();
            if pending_after_fade.is_none() {
                let pos = if t.duration > 0.0 { t.duration } else { shared.current_pos() };
                on_event(AudioEvent::Ended {
                    track_id: t.track_id.clone(),
                    gen: t.gen,
                    position: pos,
                });
            }
            continue;
        }

        if pending_after_fade.is_none() && last_time_emit.elapsed() >= TIME_UPDATE_INTERVAL {
            last_time_emit = Instant::now();
            on_event(AudioEvent::TimeUpdate {
                track_id: t.track_id.clone(),
                gen: t.gen,
                position: shared.current_pos(),
                duration: t.duration,
            });
        }

        if !pushed_any && (pending_after_fade.is_some() || !t.pending_samples.is_empty() || t.eof) {
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_content_range_total_len() {
        assert_eq!(parse_content_range_len("bytes 0-100/500"), Some(500));
        assert_eq!(parse_content_range_len("bytes 0-100/*"), None);
        assert_eq!(parse_content_range_len("invalid"), None);
    }

    #[test]
    fn parses_local_proxy_url() {
        let (hp, path) = parse_local_http_url("http://127.0.0.1:41234/stream/42?q=lossless&v=3").unwrap();
        assert_eq!(hp, "127.0.0.1:41234");
        assert_eq!(path, "/stream/42?q=lossless&v=3");
        assert!(parse_local_http_url("https://example.com/a").is_err());
    }

    #[test]
    fn parses_http_response_head_and_prefix() {
        let raw = b"HTTP/1.1 206 Partial Content\r\nContent-Type: audio/mpeg\r\nContent-Range: bytes 0-9/100\r\nContent-Length: 10\r\n\r\n0123456789";
        let end = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        let head = parse_http_head(raw, end).unwrap();
        assert_eq!(head.status, 206);
        assert_eq!(head.mime.as_deref(), Some("audio/mpeg"));
        assert_eq!(head.content_length, Some(10));
        assert_eq!(head.total_from_range, Some(100));
        assert_eq!(head.body_prefix, b"0123456789");
    }

    #[test]
    fn resampler_passthrough_same_rate() {
        let mut r = LinearResampler::new(48000, 48000);
        let mut out = Vec::new();
        r.push_frame((0.25, -0.25), &mut out);
        r.push_frame((0.5, -0.5), &mut out);
        assert_eq!(out, vec![(0.25, -0.25), (0.5, -0.5)]);
    }

    #[test]
    fn resampler_upsamples_44100_to_48000() {
        let mut r = LinearResampler::new(44100, 48000);
        let mut out = Vec::new();
        for i in 0..4410 {
            let v = (i as f32) * 0.0001;
            r.push_frame((v, v), &mut out);
        }
        assert!((out.len() as i32 - 4800).abs() <= 2);
    }

    #[test]
    fn channel_mapping_mono_and_stereo() {
        assert_eq!(frame_to_stereo(&[0.4]), (0.4, 0.4));
        assert_eq!(frame_to_stereo(&[0.2, 0.8]), (0.2, 0.8));
        assert_eq!(stereo_to_output_sample((0.2, 0.8), 0, 1), 0.5);
        assert_eq!(stereo_to_output_sample((0.2, 0.8), 0, 2), 0.2);
        assert_eq!(stereo_to_output_sample((0.2, 0.8), 1, 2), 0.8);
        assert_eq!(stereo_to_output_sample((0.2, 0.8), 2, 4), 0.0);
    }

    #[test]
    fn fade_in_holds_zero_100ms_then_ramps_to_one() {
        let mut f = FadeEnvelope::new(1000);
        f.trigger_in();
        for _ in 0..100 {
            let (v, done) = f.next_frame();
            assert_eq!(v, 0.0);
            assert!(!done);
        }
        let mut last = 0.0;
        for _ in 0..399 {
            let (v, done) = f.next_frame();
            assert!(v >= last && v <= 1.0);
            assert!(!done);
            last = v;
        }
        let (final_v, done) = f.next_frame();
        assert_eq!(final_v, 1.0);
        assert!(!done);
    }

    #[test]
    fn fade_out_ramps_400ms_then_holds_zero_100ms() {
        let mut f = FadeEnvelope::new(1000);
        f.current = 1.0;
        f.stage = FadeStage::Steady;
        f.trigger_out();
        let mut prev = 1.0;
        for _ in 0..400 {
            let (v, done) = f.next_frame();
            assert!(v <= prev && v >= 0.0);
            assert!(!done);
            prev = v;
        }
        assert_eq!(prev, 0.0);
        for _ in 0..99 {
            let (v, done) = f.next_frame();
            assert_eq!(v, 0.0);
            assert!(!done);
        }
        let (last_v, done) = f.next_frame();
        assert_eq!(last_v, 0.0);
        assert!(done);
    }
    #[test]
    fn cubic_volume_roundtrip() {
        assert_eq!(linear_to_volume_pct(0.0), 0);
        assert_eq!(linear_to_volume_pct(1.0), 100);
        assert_eq!(linear_to_volume_pct(0.7_f32.powi(3)), 70);
        assert_eq!(linear_to_volume_pct(0.35_f32.powi(3)), 35);
    }
}
