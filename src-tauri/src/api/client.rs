use std::collections::HashMap;
use std::time::Duration;
use serde::Serialize;

pub const API_BASE: &str = "https://api.music.yandex.net";
pub const CLIENT_HEADER: &str = "YandexMusicDesktopAppLinux/5.128.0";
pub const USER_AGENT: &str = "YandexMusic/5.128.0 (Linux; Desktop)";

#[derive(Clone)]
pub struct YandexApiClient {
    pub client: reqwest::Client,
    pub token: String,
    pub device_header: String,
}

pub fn build_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        .pool_idle_timeout(Duration::from_secs(30))
        .build()
        .expect("Failed to create HTTP client")
}

pub fn build_stream_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(120))
        .pool_idle_timeout(Duration::from_secs(30))
        .build()
        .expect("Failed to create stream HTTP client")
}

pub fn format_device_header(device_id: &str) -> String {
    format!(
        "manufacturer=; model=; uuid={}; os=linux; os_version=; device_id={}; clid=0",
        device_id, device_id
    )
}

impl YandexApiClient {
    pub fn new(token: String) -> Self {
        Self::with_client(build_http_client(), token, "desktop".to_string())
    }

    pub fn with_client(client: reqwest::Client, token: String, device_id: String) -> Self {
        let device_header = format_device_header(&device_id);
        Self {
            client,
            token,
            device_header,
        }
    }

    async fn check(response: reqwest::Response) -> Result<reqwest::Response, String> {
        let status = response.status();
        if status.is_success() {
            return Ok(response);
        }

        let body = response.text().await.unwrap_or_default();
        let body = body.chars().take(200).collect::<String>();
        Err(format!("HTTP {} for API request: {}", status.as_u16(), body))
    }

    fn apply_headers(&self, req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        req.header("Authorization", format!("OAuth {}", self.token))
            .header("x-yandex-music-client", CLIENT_HEADER)
            .header("x-yandex-music-device", &self.device_header)
            .header("Accept-Language", "ru")
            .header("Accept", "application/json")
    }

    async fn send_with_retry<F>(&self, build: F) -> Result<reqwest::Response, String>
    where
        F: Fn() -> reqwest::RequestBuilder,
    {
        match self.apply_headers(build()).send().await {
            Ok(resp) => Self::check(resp).await,
            Err(first_err) => {
                match self.apply_headers(build()).send().await {
                    Ok(resp) => Self::check(resp).await,
                    Err(second_err) => Err(format!("Request failed: {} (retry: {})", first_err, second_err)),
                }
            }
        }
    }

    pub async fn get(&self, endpoint: &str) -> Result<reqwest::Response, String> {
        let url = format!("{}{}", API_BASE, endpoint);
        self.send_with_retry(|| self.client.get(&url)).await
    }

    pub async fn get_query<T: Serialize + ?Sized>(
        &self,
        endpoint: &str,
        query: &T,
    ) -> Result<reqwest::Response, String> {
        let url = format!("{}{}", API_BASE, endpoint);
        self.send_with_retry(|| self.client.get(&url).query(query)).await
    }

    pub async fn post(
        &self,
        endpoint: &str,
        body: &HashMap<String, String>,
    ) -> Result<reqwest::Response, String> {
        let url = format!("{}{}", API_BASE, endpoint);
        self.send_with_retry(|| self.client.post(&url).form(body)).await
    }

    pub async fn post_json<T: Serialize>(
        &self,
        endpoint: &str,
        body: &T,
    ) -> Result<reqwest::Response, String> {
        let url = format!("{}{}", API_BASE, endpoint);
        self.send_with_retry(|| {
            self.client
                .post(&url)
                .header("Content-Type", "application/json")
                .json(body)
        })
        .await
    }

    pub async fn post_json_query<T: Serialize + ?Sized, Q: Serialize + ?Sized>(
        &self,
        endpoint: &str,
        query: &Q,
        body: &T,
    ) -> Result<reqwest::Response, String> {
        self.post_json_query_with_uid(endpoint, query, body, None).await
    }

    pub async fn post_json_query_with_uid<T: Serialize + ?Sized, Q: Serialize + ?Sized>(
        &self,
        endpoint: &str,
        query: &Q,
        body: &T,
        uid: Option<u64>,
    ) -> Result<reqwest::Response, String> {
        let url = format!("{}{}", API_BASE, endpoint);
        self.send_with_retry(|| {
            let req = self
                .client
                .post(&url)
                .query(query)
                .header("Content-Type", "application/json")
                .json(body);
            if let Some(u) = uid {
                req.header("x-yandex-music-multi-auth-user-id", u.to_string())
            } else {
                req
            }
        })
        .await
    }
}
