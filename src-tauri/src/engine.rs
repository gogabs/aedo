//! OmniVoice engine: runs omnivoice.cpp's `tts-server` as a child process,
//! keeps a synthesis queue and a content-addressed WAV cache on disk.

use anyhow::{anyhow, bail, Context, Result};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{Mutex as AsyncMutex, Notify};

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Voice {
    pub name: String,
    pub ref_text: String,
    pub wav_path: String,
}

/// Narrator voices shipped with Aedo (OmniVoice voice-design outputs used as
/// cloning references, so every chunk keeps the same voice).
const BUILTIN_VOICES: [(&str, &[u8]); 4] = [
    ("narradora-1", include_bytes!("../../voices/voz-1-feminina.wav")),
    ("narradora-2", include_bytes!("../../voices/voz-2-feminina.wav")),
    ("narrador-3", include_bytes!("../../voices/voz-3-masculina.wav")),
    ("narrador-4", include_bytes!("../../voices/voz-4-masculina.wav")),
];
const BUILTIN_REF_TEXT: &str = include_str!("../../voices/referencia.txt");

pub fn is_builtin_voice(name: &str) -> bool {
    BUILTIN_VOICES.iter().any(|(n, _)| *n == name)
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Config {
    pub server_exe: String,
    pub model_path: String,
    pub codec_path: String,
    /// "" = best available, otherwise CPU, Vulkan0, CUDA0...
    pub device: String,
    pub port: u16,
    pub language: String,
    pub seed: i64,
    pub voices: Vec<Voice>,
    pub autostart: bool,
}

impl Config {
    fn defaults(engine_dir: &Path) -> Self {
        let p = |s: &str| engine_dir.join(s).to_string_lossy().into_owned();
        Config {
            // Empty = the engine bundled with the app (resources/engine).
            server_exe: String::new(),
            model_path: p("models/omnivoice-base-Q8_0.gguf"),
            codec_path: p("models/omnivoice-tokenizer-F32.gguf"),
            // The Ryzen iGPU via Vulkan measured ~2.3x faster than the CPU.
            device: "Vulkan0".into(),
            port: 8737,
            language: "Portuguese".into(),
            seed: 42,
            voices: vec![],
            autostart: true,
        }
    }
}

impl Default for Config {
    fn default() -> Self {
        Config::defaults(Path::new("omnivoice"))
    }
}

#[derive(Deserialize, Clone, Debug)]
pub struct Item {
    pub key: String,
    pub text: String,
    /// Registered voice name (built-in narrator or a user clone).
    #[serde(default)]
    pub voice: String,
    /// Voice-design attributes when no voice is set, e.g. "female, low pitch".
    #[serde(default)]
    pub instruct: String,
    /// MaskGIT decode steps (needs Aedo's tts-server patch); 0 = server default (32).
    #[serde(default)]
    pub steps: u32,
}

#[derive(Serialize, Clone)]
pub struct ServerStatus {
    pub running: bool,
    pub healthy: bool,
    pub registered: Vec<String>,
    pub log: Vec<String>,
}

#[derive(Serialize, Clone)]
struct ReadyEvent<'a> {
    key: &'a str,
    path: String,
}

#[derive(Serialize, Clone)]
struct ErrorEvent<'a> {
    key: &'a str,
    message: String,
}

/// Model files the app downloads on first start when they are missing.
const MODEL_FILES: [&str; 2] = ["omnivoice-base-Q8_0.gguf", "omnivoice-tokenizer-F32.gguf"];
const MODEL_URL: &str = "https://huggingface.co/Serveurperso/OmniVoice-GGUF/resolve/main/";

/// Spoken/shown progress of the engine start (download, fallback, failure).
pub fn notice(app: &AppHandle, message: String) {
    log(app, message.clone());
    let _ = app.emit("engine-notice", message);
}

pub struct AppState {
    cfg: Mutex<Config>,
    /// Bundled engines: engine/vulkan and engine/cpu.
    engine_dir: PathBuf,
    start_lock: AsyncMutex<()>,
    config_path: PathBuf,
    cache_dir: PathBuf,
    voices_dir: PathBuf,
    queue: Mutex<VecDeque<Item>>,
    notify: Notify,
    child: AsyncMutex<Option<Child>>,
    log: Mutex<VecDeque<String>>,
    client: reqwest::Client,
}

pub fn log(app: &AppHandle, line: String) {
    if let Some(state) = app.try_state::<Arc<AppState>>() {
        let mut log = state.log.lock().unwrap();
        log.push_back(line.clone());
        while log.len() > 200 {
            log.pop_front();
        }
    }
    let _ = app.emit("server-log", line);
}

impl AppState {
    pub fn new(app: &AppHandle) -> Result<Self> {
        let paths = app.path();
        let (config_dir, data_dir) = match crate::portable_dir() {
            Some(d) => (d.clone(), d),
            None => (paths.app_config_dir()?, paths.app_local_data_dir()?),
        };
        let cache_dir = data_dir.join("cache");
        let voices_dir = data_dir.join("voices");
        for d in [&config_dir, &cache_dir, &voices_dir] {
            std::fs::create_dir_all(d)?;
        }
        // Audio is played through the asset protocol; allow the cache wherever it is.
        app.asset_protocol_scope().allow_directory(&cache_dir, true)?;
        let config_path = config_dir.join("config.json");
        let engine_dir = paths.resource_dir()?.join("engine");
        let defaults = Config::defaults(&data_dir.join("omnivoice"));
        let cfg = std::fs::read_to_string(&config_path)
            .ok()
            .and_then(|s| serde_json::from_str::<Config>(&s).ok())
            .unwrap_or(defaults);
        Ok(AppState {
            cfg: Mutex::new(cfg),
            engine_dir,
            start_lock: AsyncMutex::new(()),
            config_path,
            cache_dir,
            voices_dir,
            queue: Mutex::new(VecDeque::new()),
            notify: Notify::new(),
            child: AsyncMutex::new(None),
            log: Mutex::new(VecDeque::new()),
            client: reqwest::Client::builder()
                .no_proxy()
                .build()
                .expect("http client"),
        })
    }

    pub fn config(&self) -> Config {
        self.cfg.lock().unwrap().clone()
    }

    pub fn set_config(&self, cfg: Config) -> Result<()> {
        std::fs::write(&self.config_path, serde_json::to_string_pretty(&cfg)?)?;
        *self.cfg.lock().unwrap() = cfg;
        Ok(())
    }

    fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.cfg.lock().unwrap().port)
    }

    // ---------- server process ----------

    pub async fn start_server(self: Arc<Self>, app: AppHandle) -> Result<()> {
        let _starting = self.start_lock.lock().await;
        self.stop_server().await;
        let cfg = self.config();
        self.ensure_models(&app, &cfg).await?;

        // A custom tts-server, or the bundled ones: Vulkan first, then CPU-only
        // (for machines without a Vulkan driver or GPU).
        let candidates: Vec<(String, String)> = if cfg.server_exe.is_empty() {
            let exe = |v: &str| self.engine_dir.join(v).join("tts-server.exe").to_string_lossy().into_owned();
            vec![(exe("vulkan"), cfg.device.clone()), (exe("cpu"), "CPU".into())]
        } else {
            vec![(cfg.server_exe.clone(), cfg.device.clone())]
        };
        let mut last_err = anyhow::anyhow!("nenhum tts-server encontrado");
        for (i, (exe, device)) in candidates.iter().enumerate() {
            if !Path::new(exe).is_file() {
                last_err = anyhow::anyhow!("Arquivo do servidor não encontrado: {exe}");
                continue;
            }
            if i > 0 {
                notice(&app, "A placa de vídeo não funcionou com o motor; usando o processador, que é mais lento.".into());
            }
            match self.launch(&app, &cfg, exe, device).await {
                Ok(()) => {
                    last_err = anyhow::anyhow!("");
                    break;
                }
                Err(e) => {
                    log(&app, format!("{exe}: {e}"));
                    self.stop_server().await;
                    last_err = e;
                }
            }
        }
        if !self.healthy().await {
            return Err(last_err);
        }
        log(&app, "Servidor pronto.".into());
        for (name, wav) in BUILTIN_VOICES {
            if let Err(e) = self.register(name, BUILTIN_REF_TEXT.trim(), wav).await {
                log(&app, format!("Falha ao registrar a voz {name}: {e}"));
            }
        }
        for v in cfg.voices {
            if let Err(e) = self.register_voice(&v).await {
                log(&app, format!("Falha ao registrar a voz {}: {e}", v.name));
            }
        }
        let _ = app.emit("server-ready", ());
        self.notify.notify_one();
        Ok(())
    }

    /// Downloads the model files that are missing (first start after installing).
    async fn ensure_models(&self, app: &AppHandle, cfg: &Config) -> Result<()> {
        for (label, path) in [("modelo", &cfg.model_path), ("codec", &cfg.codec_path)] {
            let path = Path::new(path);
            if path.is_file() {
                continue;
            }
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default();
            if !MODEL_FILES.contains(&name) {
                bail!("Arquivo do {label} não encontrado: {}", path.display());
            }
            self.download(app, &format!("{MODEL_URL}{name}"), path, label)
                .await
                .with_context(|| format!("não foi possível baixar o {label}"))?;
        }
        Ok(())
    }

    async fn download(&self, app: &AppHandle, url: &str, dest: &Path, label: &str) -> Result<()> {
        use tokio::io::AsyncWriteExt;
        if let Some(dir) = dest.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let part = dest.with_extension("part");
        let mut resp = self.client.get(url).send().await?.error_for_status()?;
        let total = resp.content_length().unwrap_or(0);
        let mb = |b: u64| b / 1_048_576;
        notice(app, format!("Baixando o {label} do motor de voz ({} MB). Só acontece na primeira vez.", mb(total)));
        let mut file = tokio::fs::File::create(&part).await?;
        let (mut done, mut last_tenth) = (0u64, 0u64);
        while let Some(chunk) = resp.chunk().await? {
            file.write_all(&chunk).await?;
            done += chunk.len() as u64;
            if total > 0 && done * 10 / total > last_tenth {
                last_tenth = done * 10 / total;
                if last_tenth < 10 {
                    notice(app, format!("{label}: {}%", last_tenth * 10));
                }
            }
        }
        file.flush().await?;
        drop(file);
        if total > 0 && done != total {
            bail!("download incompleto ({} de {} MB)", mb(done), mb(total));
        }
        std::fs::rename(&part, dest)?;
        notice(app, format!("Download do {label} concluído."));
        Ok(())
    }

    /// Starts one tts-server and waits until it answers /health.
    async fn launch(&self, app: &AppHandle, cfg: &Config, exe: &str, device: &str) -> Result<()> {
        let app = app.clone();
        let mut cmd = Command::new(exe);
        cmd.arg("--model")
            .arg(&cfg.model_path)
            .arg("--codec")
            .arg(&cfg.codec_path)
            .arg("--host")
            .arg("127.0.0.1")
            .arg("--port")
            .arg(cfg.port.to_string())
            .arg("--lang")
            .arg(&cfg.language);
        if !device.is_empty() {
            cmd.arg("--device").arg(device);
        }
        if let Some(dir) = Path::new(exe).parent() {
            cmd.current_dir(dir);
        }
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        cmd.stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .stdin(std::process::Stdio::null())
            .kill_on_drop(true);

        let mut child = cmd.spawn().context("não foi possível iniciar o tts-server")?;
        for stream in [
            child.stdout.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>),
            child.stderr.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>),
        ]
        .into_iter()
        .flatten()
        {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let mut lines = BufReader::new(stream).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    log(&app, line);
                }
            });
        }
        *self.child.lock().await = Some(child);
        log(&app, "Carregando o modelo OmniVoice…".into());

        // Wait for /health (model load can take a while on CPU).
        let deadline = tokio::time::Instant::now() + Duration::from_secs(300);
        loop {
            if self.healthy().await {
                break;
            }
            if let Some(child) = self.child.lock().await.as_mut() {
                if let Ok(Some(status)) = child.try_wait() {
                    bail!("o tts-server encerrou durante a carga ({status})");
                }
            }
            if tokio::time::Instant::now() > deadline {
                bail!("o tts-server não respondeu em 5 minutos");
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        Ok(())
    }

    pub async fn stop_server(&self) {
        if let Some(mut child) = self.child.lock().await.take() {
            let _ = child.kill().await;
        }
    }

    async fn healthy(&self) -> bool {
        self.client
            .get(format!("{}/health", self.base_url()))
            .timeout(Duration::from_secs(2))
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false)
    }

    async fn registered_voices(&self) -> Vec<String> {
        let Ok(resp) = self
            .client
            .get(format!("{}/v1/audio/voices", self.base_url()))
            .timeout(Duration::from_secs(2))
            .send()
            .await
        else {
            return vec![];
        };
        let Ok(json) = resp.json::<serde_json::Value>().await else {
            return vec![];
        };
        // Accept {"voices":[{"name":..}]} or {"data":[..]} or a bare array.
        let list = json
            .get("voices")
            .or_else(|| json.get("data"))
            .unwrap_or(&json)
            .as_array()
            .cloned()
            .unwrap_or_default();
        list.iter()
            .filter_map(|v| {
                v.get("name")
                    .and_then(|n| n.as_str())
                    .or_else(|| v.as_str())
                    .map(String::from)
            })
            .collect()
    }

    pub async fn status(&self) -> ServerStatus {
        let running = match self.child.lock().await.as_mut() {
            Some(c) => matches!(c.try_wait(), Ok(None)),
            None => false,
        };
        let healthy = running && self.healthy().await;
        ServerStatus {
            running,
            healthy,
            registered: if healthy { self.registered_voices().await } else { vec![] },
            log: self.log.lock().unwrap().iter().cloned().collect(),
        }
    }

    // ---------- voices ----------

    async fn register_voice(&self, v: &Voice) -> Result<()> {
        let wav = tokio::fs::read(&v.wav_path)
            .await
            .with_context(|| format!("lendo {}", v.wav_path))?;
        self.register(&v.name, &v.ref_text, &wav).await
    }

    async fn register(&self, name: &str, ref_text: &str, wav: &[u8]) -> Result<()> {
        let _ = self
            .client
            .delete(format!("{}/v1/audio/voices/{name}", self.base_url()))
            .send()
            .await;
        let resp = self
            .client
            .post(format!("{}/v1/audio/voices", self.base_url()))
            .json(&serde_json::json!({
                "name": name,
                "ref_text": ref_text,
                "wav_b64": base64::engine::general_purpose::STANDARD.encode(wav),
            }))
            .timeout(Duration::from_secs(600))
            .send()
            .await?;
        if !resp.status().is_success() {
            bail!("{}", resp.text().await.unwrap_or_default());
        }
        Ok(())
    }

    pub async fn add_voice(&self, name: String, wav_path: String, ref_text: String) -> Result<()> {
        let name = name.trim().to_string();
        if name.is_empty() || !name.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_') {
            bail!("Use só letras, números, - ou _ no nome da voz");
        }
        if is_builtin_voice(&name) {
            bail!("Esse nome é de uma voz que já vem com o Aedo");
        }
        if ref_text.trim().is_empty() {
            bail!("A transcrição do áudio de referência é obrigatória");
        }
        let dest = self.voices_dir.join(format!("{name}.wav"));
        std::fs::copy(&wav_path, &dest).context("copiando o WAV de referência")?;
        let voice = Voice {
            name: name.clone(),
            ref_text: ref_text.trim().to_string(),
            wav_path: dest.to_string_lossy().into_owned(),
        };
        if self.healthy().await {
            self.register_voice(&voice).await?;
        }
        let mut cfg = self.config();
        cfg.voices.retain(|v| v.name != name);
        cfg.voices.push(voice);
        self.set_config(cfg)
    }

    pub async fn remove_voice(&self, name: &str) -> Result<()> {
        if is_builtin_voice(name) {
            bail!("As vozes que vêm com o Aedo não podem ser removidas");
        }
        let _ = self
            .client
            .delete(format!("{}/v1/audio/voices/{name}", self.base_url()))
            .send()
            .await;
        let mut cfg = self.config();
        cfg.voices.retain(|v| v.name != name);
        let _ = std::fs::remove_file(self.voices_dir.join(format!("{name}.wav")));
        self.set_config(cfg)
    }

    // ---------- queue & cache ----------

    fn cache_path(&self, key: &str) -> PathBuf {
        self.cache_dir.join(format!("{key}.wav"))
    }

    /// `front`: put these items ahead of everything else (what is about to be
    /// played); otherwise append (background generation of the whole book).
    pub fn enqueue(&self, items: Vec<Item>, front: bool) -> usize {
        let mut seen = std::collections::HashSet::new();
        let items: Vec<Item> = items
            .into_iter()
            .filter(|it| valid_key(&it.key) && !self.cache_path(&it.key).exists())
            .filter(|it| seen.insert(it.key.clone()))
            .collect();
        let mut q = self.queue.lock().unwrap();
        if front {
            // Re-queued items take the new settings (e.g. faster live steps).
            q.retain(|x| !seen.contains(&x.key));
            for it in items.into_iter().rev() {
                q.push_front(it);
            }
        } else {
            for it in items {
                if !q.iter().any(|x| x.key == it.key) {
                    q.push_back(it);
                }
            }
        }
        let n = q.len();
        drop(q);
        self.notify.notify_one();
        n
    }

    pub fn clear_queue(&self) {
        self.queue.lock().unwrap().clear();
    }

    pub fn pending(&self) -> usize {
        self.queue.lock().unwrap().len()
    }

    pub fn lookup(&self, keys: &[String]) -> Vec<Option<String>> {
        keys.iter()
            .map(|k| {
                let p = self.cache_path(k);
                (valid_key(k) && p.exists()).then(|| p.to_string_lossy().into_owned())
            })
            .collect()
    }

    pub fn cache_info(&self) -> (String, u64) {
        let size = std::fs::read_dir(&self.cache_dir)
            .map(|rd| {
                rd.flatten()
                    .filter_map(|e| e.metadata().ok())
                    .map(|m| m.len())
                    .sum()
            })
            .unwrap_or(0);
        (self.cache_dir.to_string_lossy().into_owned(), size)
    }

    pub fn cache_clear(&self) -> Result<()> {
        for e in std::fs::read_dir(&self.cache_dir)?.flatten() {
            if e.path().extension().is_some_and(|x| x == "wav") {
                std::fs::remove_file(e.path())?;
            }
        }
        Ok(())
    }

    async fn synthesize(&self, item: &Item) -> Result<Vec<u8>> {
        let cfg = self.config();
        let mut body = serde_json::json!({
            "input": item.text,
            "language": cfg.language,
            "response_format": "wav",
            "seed": cfg.seed,
            // No edge fade/padding (Aedo patch): it swallowed the first and
            // last syllables of short utterances.
            "fade": false,
        });
        if (1..=64).contains(&item.steps) {
            body["steps"] = item.steps.into();
        }
        if !item.voice.is_empty() {
            body["voice"] = item.voice.clone().into();
        } else if !item.instruct.is_empty() {
            body["instructions"] = item.instruct.clone().into();
        }
        let resp = self
            .client
            .post(format!("{}/v1/audio/speech", self.base_url()))
            .json(&body)
            .timeout(Duration::from_secs(900))
            .send()
            .await?;
        let status = resp.status();
        let bytes = resp.bytes().await?;
        if !status.is_success() {
            return Err(anyhow!("HTTP {status}: {}", String::from_utf8_lossy(&bytes)));
        }
        if bytes.len() < 44 || &bytes[..4] != b"RIFF" {
            bail!("resposta não é um WAV");
        }
        Ok(bytes.to_vec())
    }
}

fn valid_key(k: &str) -> bool {
    !k.is_empty() && k.len() <= 64 && k.chars().all(|c| c.is_ascii_alphanumeric())
}

pub fn spawn_worker(app: AppHandle, state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        loop {
            let next = state.queue.lock().unwrap().front().cloned();
            let Some(item) = next else {
                state.notify.notified().await;
                continue;
            };
            let path = state.cache_path(&item.key);
            if !path.exists() {
                if !state.healthy().await {
                    // Server not up yet: wait for a start (or new work) and retry.
                    tokio::select! {
                        _ = state.notify.notified() => {},
                        _ = tokio::time::sleep(Duration::from_secs(3)) => {},
                    }
                    continue;
                }
                let _ = app.emit("tts-start", &item.key);
                match state.synthesize(&item).await {
                    Ok(wav) => {
                        let tmp = path.with_extension("part");
                        if let Err(e) = tokio::fs::write(&tmp, &wav).await {
                            let _ = app.emit("tts-error", ErrorEvent { key: &item.key, message: e.to_string() });
                        } else {
                            let _ = tokio::fs::rename(&tmp, &path).await;
                        }
                    }
                    Err(e) => {
                        let _ = app.emit("tts-error", ErrorEvent { key: &item.key, message: e.to_string() });
                        log(&app, format!("Erro na síntese: {e}"));
                    }
                }
            }
            // Pop the item we handled (unless the queue was replaced meanwhile).
            {
                let mut q = state.queue.lock().unwrap();
                if q.front().is_some_and(|x| x.key == item.key) {
                    q.pop_front();
                }
            }
            if path.exists() {
                let _ = app.emit(
                    "tts-ready",
                    ReadyEvent { key: &item.key, path: path.to_string_lossy().into_owned() },
                );
            }
            let _ = app.emit("tts-queue", state.pending());
        }
    });
}
