mod engine;

use engine::{AppState, Config, Item, ServerStatus};
use std::sync::Arc;
use tauri::{ipc::Response, Manager, RunEvent, State};

type Res<T> = Result<T, String>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

#[tauri::command]
fn read_book(path: String) -> Res<Response> {
    std::fs::read(&path).map(Response::new).map_err(err)
}

#[tauri::command]
fn get_config(state: State<'_, Arc<AppState>>) -> Config {
    state.config()
}

#[tauri::command]
fn set_config(state: State<'_, Arc<AppState>>, config: Config) -> Res<()> {
    state.set_config(config).map_err(err)
}

#[tauri::command]
async fn server_start(app: tauri::AppHandle, state: State<'_, Arc<AppState>>) -> Res<()> {
    state.inner().clone().start_server(app).await.map_err(err)
}

#[tauri::command]
async fn server_stop(state: State<'_, Arc<AppState>>) -> Res<()> {
    state.stop_server().await;
    Ok(())
}

#[tauri::command]
async fn server_status(state: State<'_, Arc<AppState>>) -> Res<ServerStatus> {
    Ok(state.status().await)
}

#[tauri::command]
async fn voice_add(
    state: State<'_, Arc<AppState>>,
    name: String,
    wav_path: String,
    ref_text: String,
) -> Res<()> {
    state.add_voice(name, wav_path, ref_text).await.map_err(err)
}

#[tauri::command]
async fn voice_remove(state: State<'_, Arc<AppState>>, name: String) -> Res<()> {
    state.remove_voice(&name).await.map_err(err)
}

#[tauri::command]
fn tts_enqueue(state: State<'_, Arc<AppState>>, items: Vec<Item>, front: bool) -> usize {
    state.enqueue(items, front)
}

#[tauri::command]
fn tts_clear(state: State<'_, Arc<AppState>>) {
    state.clear_queue();
}

#[tauri::command]
fn tts_lookup(state: State<'_, Arc<AppState>>, keys: Vec<String>) -> Vec<Option<String>> {
    state.lookup(&keys)
}

#[tauri::command]
fn tts_pending(state: State<'_, Arc<AppState>>) -> usize {
    state.pending()
}

#[tauri::command]
fn cache_info(state: State<'_, Arc<AppState>>) -> (String, u64) {
    state.cache_info()
}

#[tauri::command]
fn cache_clear(state: State<'_, Arc<AppState>>) -> Res<()> {
    state.cache_clear().map_err(err)
}

/// The app was called Lume (identifier app.lume.reader). Move its folders —
/// config, audio cache, engine and models, voices and the WebView profile with
/// the saved settings and bookmarks — to the new identifier on first start.
fn migrate_from_lume() {
    for var in ["APPDATA", "LOCALAPPDATA"] {
        let Ok(base) = std::env::var(var) else { continue };
        let base = std::path::Path::new(&base);
        let (old, new) = (base.join("app.lume.reader"), base.join("app.aedo.reader"));
        if old.is_dir() && !new.exists() {
            if let Err(e) = std::fs::rename(&old, &new) {
                eprintln!("could not move {} to {}: {e}", old.display(), new.display());
                continue;
            }
            // Paths saved in the config still point at the old folder.
            let cfg = new.join("config.json");
            if let Ok(s) = std::fs::read_to_string(&cfg) {
                let _ = std::fs::write(&cfg, s.replace("app.lume.reader", "app.aedo.reader"));
            }
        }
    }
}

/// Name of the marker file that turns on portable mode.
pub const PORTABLE_MARKER: &str = "aedo-portatil.txt";

/// Portable mode: when the marker file sits next to the executable, everything
/// (settings, bookmarks, audio cache, models, WebView data) lives in a `dados`
/// folder beside it instead of the user's AppData.
pub fn portable_dir() -> Option<std::path::PathBuf> {
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    dir.join(PORTABLE_MARKER).is_file().then(|| dir.join("dados"))
}

pub fn run() {
    if let Some(dir) = portable_dir() {
        // WebView2 honours this over the folder Tauri would pick, so localStorage
        // (settings, recent books, bookmarks) stays in the portable folder too.
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", dir.join("webview"));
    } else {
        migrate_from_lume();
    }
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let state = Arc::new(AppState::new(app.handle())?);
            app.manage(state.clone());
            engine::spawn_worker(app.handle().clone(), state.clone());
            if state.config().autostart {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = state.start_server(handle.clone()).await {
                        engine::notice(&handle, format!("O motor de voz não iniciou: {e}"));
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_book,
            get_config,
            set_config,
            server_start,
            server_stop,
            server_status,
            voice_add,
            voice_remove,
            tts_enqueue,
            tts_clear,
            tts_lookup,
            tts_pending,
            cache_info,
            cache_clear,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            let state = handle.state::<Arc<AppState>>().inner().clone();
            tauri::async_runtime::block_on(state.stop_server());
        }
    });
}
