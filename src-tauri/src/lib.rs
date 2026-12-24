use tauri::{ipc::Response, Manager};

#[tauri::command]
fn read_book(path: String) -> Result<Response, String> {
    std::fs::read(&path).map(Response::new).map_err(|e| e.to_string())
}

/// The app was called Lume (identifier app.lume.reader). Move its folders —
/// including the WebView profile with the saved settings and bookmarks — to the
/// new identifier on first start.
fn migrate_from_lume() {
    for var in ["APPDATA", "LOCALAPPDATA"] {
        let Ok(base) = std::env::var(var) else { continue };
        let base = std::path::Path::new(&base);
        let (old, new) = (base.join("app.lume.reader"), base.join("app.aedo.reader"));
        if old.is_dir() && !new.exists() {
            if let Err(e) = std::fs::rename(&old, &new) {
                eprintln!("could not move {} to {}: {e}", old.display(), new.display());
            }
        }
    }
}

/// Earlier versions read aloud with a local voice engine. Delete what it left
/// behind: its config, the downloaded models (about 1.3 GB), the custom voices
/// and the generated audio.
fn remove_voice_engine_leftovers(app: &tauri::AppHandle) {
    let paths = app.path();
    let (config_dir, data_dir) = match portable_dir() {
        Some(d) => (Some(d.clone()), Some(d)),
        None => (paths.app_config_dir().ok(), paths.app_local_data_dir().ok()),
    };
    if let Some(d) = config_dir {
        let _ = std::fs::remove_file(d.join("config.json"));
    }
    if let Some(d) = data_dir {
        for sub in ["omnivoice", "voices", "cache"] {
            let p = d.join(sub);
            if p.is_dir() {
                if let Err(e) = std::fs::remove_dir_all(&p) {
                    eprintln!("could not remove {}: {e}", p.display());
                }
            }
        }
    }
}

/// Name of the marker file that turns on portable mode.
pub const PORTABLE_MARKER: &str = "aedo-portatil.txt";

/// Portable mode: when the marker file sits next to the executable, the app's
/// data (WebView profile with settings, recent books and bookmarks) lives in a
/// `dados` folder beside it instead of the user's AppData.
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
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            std::thread::spawn(move || remove_voice_engine_leftovers(&handle));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![read_book])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
