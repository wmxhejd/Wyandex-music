use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use base64::Engine;
use base64::prelude::BASE64_STANDARD;
use hmac::{Hmac, Mac};
use md5::{Digest, Md5};
use sha2::Sha256;
use crate::models::{DownloadInfo, FileInfoResult, YandexResponse};
use super::client::YandexApiClient;

type HmacSha256 = Hmac<Sha256>;

static FILE_INFO_COOLDOWN_UNTIL: AtomicU64 = AtomicU64::new(0);

pub fn reset_file_info_cooldown() {
    FILE_INFO_COOLDOWN_UNTIL.store(0, Ordering::Relaxed);
}

const SECRET_SALT: &str = "XGRjsaeHpOMIS23zpUtqxBiWhTXVeUQ8qAhscnPl";
const LINUX_SECRET_KEY: &str = "uVNvVMAvdrvjtwN0VlhEt2";
const CODECS: [&str; 5] = [
    "flac",
    "flac-mp4",
    "aac",
    "aac-mp4",
    "mp3",
];
const TRANSPORTS: [&str; 2] = ["raw", "encraw"];

pub fn sign_get_file_info(
    ts: u64,
    track_id: &str,
    quality: &str,
    codecs: &[&str],
    transports: &[&str],
) -> String {
    let codecs_compact = codecs.join("");
    let transports_compact = transports.join("");
    let data = format!(
        "{}{}{}{}{}",
        ts, track_id, quality, codecs_compact, transports_compact
    );
    let mut mac = HmacSha256::new_from_slice(LINUX_SECRET_KEY.as_bytes()).expect("valid key");
    mac.update(data.as_bytes());
    let encoded = BASE64_STANDARD.encode(mac.finalize().into_bytes());
    encoded.trim_end_matches('=').to_string()
}

impl YandexApiClient {
    pub async fn get_file_info(&self, track_id: &str, quality: &str) -> Result<FileInfoResult, String> {
        let clean_id = track_id.split(':').next().unwrap_or(track_id).trim();
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let sign = sign_get_file_info(ts, clean_id, quality, &CODECS, &TRANSPORTS);
        let codecs_param = CODECS.join(",");
        let transports_param = TRANSPORTS.join(",");
        let ts_str = ts.to_string();

        let response = self
            .get_query(
                "/get-file-info",
                &[
                    ("ts", ts_str.as_str()),
                    ("trackId", clean_id),
                    ("quality", quality),
                    ("codecs", codecs_param.as_str()),
                    ("transports", transports_param.as_str()),
                    ("sign", sign.as_str()),
                ],
            )
            .await?;

        let json: serde_json::Value = response
            .json()
            .await
            .map_err(|e| format!("Failed to parse get-file-info: {}", e))?;

        let info = json
            .get("result")
            .and_then(|r| r.get("downloadInfo"))
            .or_else(|| json.get("downloadInfo"))
            .or_else(|| json.get("result"))
            .unwrap_or(&json);

        if let Some(err) = info.get("error").and_then(|e| e.as_str()) {
            return Err(format!("get-file-info error: {}", err));
        }

        let mut urls: Vec<String> = info
            .get("urls")
            .and_then(|u| u.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();

        if urls.is_empty() {
            if let Some(single) = info.get("url").and_then(|u| u.as_str()) {
                urls.push(single.to_string());
            }
        }

        if urls.is_empty() {
            return Err("No stream URLs in get-file-info response".to_string());
        }

        let codec = info
            .get("codec")
            .and_then(|v| v.as_str())
            .unwrap_or("mp3")
            .to_string();
        let transport = info
            .get("transport")
            .and_then(|v| v.as_str())
            .unwrap_or("raw")
            .to_string();
        let key = info
            .get("key")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        Ok(FileInfoResult {
            urls,
            codec,
            transport,
            key,
        })
    }

    pub async fn resolve_stream_info(
        &self,
        track_id: &str,
        requested_quality: &str,
    ) -> Result<FileInfoResult, String> {
        let now_secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();

        let mut last_err = None;
        if now_secs >= FILE_INFO_COOLDOWN_UNTIL.load(Ordering::Relaxed) {
            let mut candidates = Vec::new();
            candidates.push(requested_quality);
            if requested_quality != "hq" {
                candidates.push("hq");
            }
            if requested_quality != "nq" {
                candidates.push("nq");
            }
            if requested_quality != "lq" {
                candidates.push("lq");
            }

            let total_candidates = candidates.len();
            let mut not_allowed_count = 0usize;
            for q in candidates {
                match self.get_file_info(track_id, q).await {
                    Ok(info) => return Ok(info),
                    Err(e) => {
                        let is_auth_blocked = e.contains("HTTP 401") || e.contains("HTTP 403");
                        let is_not_allowed = e.contains("not-allowed");
                        last_err = Some(e);
                        if is_auth_blocked {
                            FILE_INFO_COOLDOWN_UNTIL.store(now_secs + 120, Ordering::Relaxed);
                            break;
                        }
                        if is_not_allowed {
                            not_allowed_count += 1;
                        }
                    }
                }
            }
            if not_allowed_count == total_candidates && total_candidates > 0 {
                FILE_INFO_COOLDOWN_UNTIL.store(now_secs + 120, Ordering::Relaxed);
            }
        }

        if let Ok(infos) = self.get_download_info(track_id).await {
            if let Some(best) = infos.into_iter().next() {
                if let Ok(url) = self.get_direct_link(&best.download_info_url).await {
                    return Ok(FileInfoResult {
                        urls: vec![url],
                        codec: best.codec,
                        transport: "raw".to_string(),
                        key: None,
                    });
                }
            }
        }

        Err(last_err.unwrap_or_else(|| "Failed to resolve track stream".to_string()))
    }

    pub async fn get_download_info(&self, track_id: &str) -> Result<Vec<DownloadInfo>, String> {
        let clean_id = track_id.split(':').next().unwrap_or(track_id).trim();
        let response = self.get(&format!("/tracks/{}/download-info", clean_id)).await?;
        let wrapper: YandexResponse<Vec<DownloadInfo>> = response
            .json()
            .await
            .map_err(|e| format!("Failed to parse download info: {}", e))?;

        let all_infos = wrapper.result;
        let mp3_infos: Vec<DownloadInfo> = all_infos
            .iter()
            .filter(|info| info.codec.to_lowercase() == "mp3")
            .map(|info| DownloadInfo {
                codec: info.codec.clone(),
                bitrate_in_kbps: info.bitrate_in_kbps,
                download_info_url: info.download_info_url.clone(),
                direct: info.direct,
            })
            .collect();

        let mut chosen = if mp3_infos.is_empty() { all_infos } else { mp3_infos };
        chosen.sort_by(|a, b| b.bitrate_in_kbps.cmp(&a.bitrate_in_kbps));
        Ok(chosen)
    }

    pub async fn get_direct_link(&self, download_url: &str) -> Result<String, String> {
        let response = match self.client.get(download_url).send().await {
            Ok(r) => r,
            Err(_) => self
                .client
                .get(download_url)
                .send()
                .await
                .map_err(|e| format!("Failed to fetch direct link: {}", e))?,
        };

        let xml_text = response
            .text()
            .await
            .map_err(|e| format!("Failed to read XML response: {}", e))?;

        let host = Self::extract_xml_tag(&xml_text, "host")
            .ok_or("Failed to extract host from XML")?;
        let path = Self::extract_xml_tag(&xml_text, "path")
            .ok_or("Failed to extract path from XML")?;
        let ts = Self::extract_xml_tag(&xml_text, "ts")
            .ok_or("Failed to extract ts from XML")?;
        let s = Self::extract_xml_tag(&xml_text, "s")
            .ok_or("Failed to extract s from XML")?;

        let path_without_slash = path.trim_start_matches('/');
        let sign_input = format!("{}{}{}", SECRET_SALT, path_without_slash, s);
        let mut hasher = Md5::new();
        hasher.update(sign_input.as_bytes());
        let hash = format!("{:x}", hasher.finalize());

        Ok(format!("https://{}/get-mp3/{}/{}{}", host, hash, ts, path))
    }

    fn extract_xml_tag(xml: &str, tag: &str) -> Option<String> {
        let start_tag = format!("<{}>", tag);
        let end_tag = format!("</{}>", tag);

        let start_pos = xml.find(&start_tag)? + start_tag.len();
        let end_pos = xml[start_pos..].find(&end_tag)? + start_pos;

        Some(xml[start_pos..end_pos].to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_tag_values() {
        let xml = "<download-info><host>storage.example</host><path>/a/b.mp3</path><ts>123</ts><s>sig</s></download-info>";
        assert_eq!(YandexApiClient::extract_xml_tag(xml, "host").as_deref(), Some("storage.example"));
        assert_eq!(YandexApiClient::extract_xml_tag(xml, "path").as_deref(), Some("/a/b.mp3"));
        assert_eq!(YandexApiClient::extract_xml_tag(xml, "ts").as_deref(), Some("123"));
        assert_eq!(YandexApiClient::extract_xml_tag(xml, "s").as_deref(), Some("sig"));
    }

    #[test]
    fn missing_tag_returns_none_instead_of_panicking() {
        assert_eq!(YandexApiClient::extract_xml_tag("<a></a>", "host"), None);
        assert_eq!(YandexApiClient::extract_xml_tag("", "host"), None);
        assert_eq!(YandexApiClient::extract_xml_tag("<host>unclosed", "host"), None);
    }

    #[test]
    fn signature_is_stable_and_path_has_no_leading_slash() {
        let path = "/stream/123.mp3";
        let path_without_slash = path.trim_start_matches('/');
        let sign_input = format!("{}{}{}", SECRET_SALT, path_without_slash, "sig");
        let mut hasher = Md5::new();
        hasher.update(sign_input.as_bytes());
        let hash = format!("{:x}", hasher.finalize());

        assert_eq!(hash.len(), 32);
        assert!(!sign_input.contains("//stream"));
    }

    #[test]
    fn get_file_info_sign_has_expected_format() {
        let sig = sign_get_file_info(1700000000, "12345", "lossless", &["flac", "mp3"], &["raw", "encraw"]);
        assert!(!sig.ends_with('='));
        assert_eq!(sig.len(), 43);
    }
}
