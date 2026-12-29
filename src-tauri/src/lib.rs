mod v210;
mod v230;
mod v270;
use base64::Engine;
use encoding_rs::{UTF_16BE, UTF_16LE, UTF_8, WINDOWS_1252};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom, Write};
use std::sync::Mutex;
use tauri::{command, Emitter, Manager};

const HEX_CHUNK: usize = 16 * 1024;

const SEARCH_MAX_FILE: u64 = 8 * 1024 * 1024;
const SEARCH_MAX_RESULTS: usize = 500;
const SEARCH_BATCH_FILES: u64 = 4000;
const SEARCH_READ_BUDGET: u64 = 256 * 1024 * 1024;
const SEARCH_WALK_CAP: usize = 200_000;
const REPLACE_READ_BUDGET: u64 = 512 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePayload {
    path: String,
    name: String,
    text: String,
    encoding: String,
    eol: String,
    size: u64,
    hex: String,
    hex_len: usize,
    hex_total: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HexChunk {
    base64: String,
    len: usize,
    offset: u64,
    total_size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveResult {
    path: String,
    name: String,
    size: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveRequest {
    path: String,
    text: String,
    encoding: String,
    eol: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAsRequest {
    suggested_name: String,
    text: String,
    encoding: String,
    eol: String,
}

#[derive(Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub theme: String,
    pub default_zoom: f64,
    pub tab_size: u32,
    pub word_wrap: bool,
    pub show_statusbar: bool,
    pub recent_files: Vec<String>,
    pub language: String,
    pub mica: bool,
    pub tray: bool,
    pub regex_find: bool,
    pub minimap: bool,
    pub sticky_scroll: bool,
    pub shortcuts: HashMap<String, String>,
    pub plugins: HashMap<String, bool>,
    pub git_gutter: bool,
    pub disk_diff_gutter: bool,
    pub accent_color: String,
    pub custom_theme_json: String,
    pub default_dark_theme: String,
    pub default_light_theme: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "system".into(),
            default_zoom: 1.0,
            tab_size: 4,
            word_wrap: true,
            show_statusbar: true,
            recent_files: Vec::new(),
            language: "system".into(),
            mica: false,
            tray: false,
            regex_find: false,
            minimap: false,
            sticky_scroll: false,
            shortcuts: HashMap::new(),
            plugins: HashMap::new(),
            git_gutter: false,
            disk_diff_gutter: true,
            accent_color: String::new(),
            custom_theme_json: String::new(),
            default_dark_theme: String::new(),
            default_light_theme: String::new(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskMatch {
    path: String,
    line: u64,
    col: u64,
    text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchInFilesResult {
    matches: Vec<DiskMatch>,
    truncated: bool,
    scanned: u64,
    total_files: u64,
    next_skip: Option<u64>,
    walk_capped: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskReplaceResult {
    path: String,
    count: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceInFilesResult {
    results: Vec<DiskReplaceResult>,
    skipped: Vec<String>,
    incomplete: bool,
    scanned: u64,
    total_files: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootState {
    crashed: bool,
    crash_report: Option<String>,
}

pub struct LaunchPaths(pub Mutex<Vec<String>>);
pub struct Watchers(pub Mutex<HashMap<String, RecommendedWatcher>>);
pub struct TrayState(pub Mutex<Option<tauri::tray::TrayIcon>>);

fn exe_dir_opt() -> Option<std::path::PathBuf> {
    std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf()))
}

fn fallback_base_dir() -> std::path::PathBuf {
    if let Ok(base) = std::env::var("APPDATA").or_else(|_| std::env::var("USERPROFILE")) {
        return std::path::PathBuf::from(base);
    }
    if let Ok(home) = std::env::var("HOME") {
        let h = std::path::PathBuf::from(home);
        if cfg!(target_os = "macos") {
            return h.join("Library").join("Application Support");
        }
        if let Ok(x) = std::env::var("XDG_CONFIG_HOME") {
            if !x.is_empty() { return std::path::PathBuf::from(x); }
        }
        return h.join(".config");
    }
    std::path::PathBuf::from(".")
}

/// Pure portable-mode resolver (tested in unit tests).
/// Priority:
/// 1. <exe_dir>/hexpad-portable.json  (optional { "dataDir": "..." }, defaults to "HexPad-Data")
/// 2. <exe_dir>/portable.flag         (stores data in <exe_dir>/HexPad-Data)
/// 3. <fallback_base>/HexPad          (installed mode)
fn resolve_app_dir_from(
    exe_dir: Option<&std::path::Path>,
    fallback_base: &std::path::Path,
) -> (std::path::PathBuf, bool, Option<String>) {
    if let Some(ed) = exe_dir {
        let cfg_path = ed.join("hexpad-portable.json");
        if cfg_path.is_file() {
            let custom_dir = std::fs::read_to_string(&cfg_path)
                .ok()
                .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
                .and_then(|v| v.get("dataDir").and_then(|d| d.as_str()).map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty());
            let dir = match custom_dir {
                Some(s) => {
                    let p = std::path::PathBuf::from(&s);
                    if p.is_absolute() { p } else { ed.join(p) }
                }
                None => ed.join("HexPad-Data"),
            };
            return (dir, true, Some("hexpad-portable.json".into()));
        }
        let flag_path = ed.join("portable.flag");
        if flag_path.exists() {
            return (ed.join("HexPad-Data"), true, Some("portable.flag".into()));
        }
    }
    (fallback_base.join("HexPad"), false, None)
}

fn app_dir_info() -> (std::path::PathBuf, bool, Option<String>) {
    let ed = exe_dir_opt();
    let fb = fallback_base_dir();
    resolve_app_dir_from(ed.as_deref(), &fb)
}

pub(crate) fn app_dir() -> std::path::PathBuf { app_dir_info().0 }
fn snapshots_dir() -> std::path::PathBuf { app_dir().join("snapshots") }
fn settings_path() -> std::path::PathBuf { app_dir().join("settings.json") }
fn session_path() -> std::path::PathBuf { app_dir().join("session.json") }
fn backups_dir() -> std::path::PathBuf { app_dir().join("backups") }
fn snippets_path() -> std::path::PathBuf { app_dir().join("snippets.json") }
fn crash_dir() -> std::path::PathBuf { app_dir().join("crash") }
fn clean_marker() -> std::path::PathBuf { app_dir().join("clean.exit") }
fn heartbeat_path() -> std::path::PathBuf { app_dir().join("heartbeat") }
fn panic_flag() -> std::path::PathBuf { app_dir().join("panic.pending") }

/* ---------- Explorer context menu ---------- */

#[cfg(windows)]
mod shell_menu {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    const KEY: &str = r"Software\Classes\*\shell\HexPad";

    pub fn installed() -> bool {
        RegKey::predef(HKEY_CURRENT_USER).open_subkey(KEY).is_ok()
    }

    pub fn install(exe: &str) -> Result<(), String> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = hkcu.create_subkey(KEY).map_err(|e| e.to_string())?;
        key.set_value("", &"Open with HexPad").map_err(|e| e.to_string())?;
        key.set_value("Icon", &exe).map_err(|e| e.to_string())?;
        let (cmd, _) = hkcu
            .create_subkey(format!("{}\\command", KEY))
            .map_err(|e| e.to_string())?;
        cmd.set_value("", &format!("\"{}\" \"%1\"", exe)).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn uninstall() -> Result<(), String> {
        RegKey::predef(HKEY_CURRENT_USER)
            .delete_subkey_all(KEY)
            .map_err(|e| e.to_string())
    }
}

#[command]
fn context_menu_installed() -> bool {
    #[cfg(windows)]
    { return shell_menu::installed(); }
    #[allow(unreachable_code)]
    false
}

#[command]
fn install_context_menu() -> Result<(), String> {
    #[cfg(windows)]
    {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        return shell_menu::install(&exe.to_string_lossy());
    }
    #[allow(unreachable_code)]
    Ok(())
}

#[command]
fn uninstall_context_menu() -> Result<(), String> {
    #[cfg(windows)]
    { return shell_menu::uninstall(); }
    #[allow(unreachable_code)]
    Ok(())
}

/* ---------- file associations (per-user "Open with" list, no admin) ---------- */

const ASSOC_PROG_ID: &str = "HexPad.Document";
const ASSOC_EXTS: &[&str] = &[
    "txt", "md", "markdown", "json", "csv", "log", "ini", "cfg", "conf", "xml",
    "yml", "yaml", "toml", "js", "ts", "tsx", "jsx", "rs", "py", "c", "cpp", "h",
    "hpp", "cs", "go", "java", "html", "htm", "css", "scss", "sh", "bat", "ps1", "sql",
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssocEntry { pub ext: String, pub claimed: bool }

#[cfg(windows)]
fn assoc_prog_id_registered(hkcu: &winreg::RegKey) -> bool {
    hkcu.open_subkey(r"Software\Classes\HexPad.Document\shell\open\command").is_ok()
}

#[cfg(windows)]
fn ensure_assoc_prog_id() -> Result<(), String> {
    let hkcu = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    if assoc_prog_id_registered(&hkcu) { return Ok(()); }
    let (doc, _) = hkcu.create_subkey(r"Software\Classes\HexPad.Document").map_err(|e| e.to_string())?;
    let _ = doc.set_value("", &"HexPad Document");
    let (cmd, _) = hkcu.create_subkey(r"Software\Classes\HexPad.Document\shell\open\command").map_err(|e| e.to_string())?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    cmd.set_value("", &format!("\"{}\" \"%1\"", exe.to_string_lossy())).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(windows)]
fn ext_claimed(hkcu: &winreg::RegKey, ext: &str) -> bool {
    hkcu.open_subkey(format!(r"Software\Classes\.{ext}\OpenWithProgids"))
        .map(|k| k.enum_values().any(|v| v.map(|(name, _)| name == ASSOC_PROG_ID).unwrap_or(false)))
        .unwrap_or(false)
}

#[command]
fn assoc_list() -> Result<Vec<AssocEntry>, String> {
    #[cfg(windows)]
    {
        let hkcu = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
        Ok(ASSOC_EXTS.iter().map(|e| AssocEntry { ext: e.to_string(), claimed: ext_claimed(&hkcu, e) }).collect())
    }
    #[cfg(not(windows))]
    { Ok(Vec::new()) }
}

#[command]
fn assoc_set(ext: String, enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let ext: String = ext.chars().filter(|c| c.is_ascii_alphanumeric()).take(10).collect::<String>().to_lowercase();
        if ext.is_empty() { return Err("Invalid extension".into()); }
        let hkcu = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
        ensure_assoc_prog_id()?;
        let key_path = format!(r"Software\Classes\.{ext}\OpenWithProgids");
        if enabled {
            let (k, _) = hkcu.create_subkey(&key_path).map_err(|e| e.to_string())?;
            k.set_value(ASSOC_PROG_ID, &"").map_err(|e| e.to_string())?;
        } else if let Ok(k) = hkcu.open_subkey_with_flags(&key_path, winreg::enums::KEY_SET_VALUE) {
            let _ = k.delete_value(ASSOC_PROG_ID);
        }
        Ok(())
    }
    #[cfg(not(windows))]
    { let _ = (ext, enabled); Ok(()) }
}

#[command]
fn get_launch_paths(state: tauri::State<LaunchPaths>) -> Vec<String> {
    state.0.lock().map(|v| v.clone()).unwrap_or_default()
}

fn write_clean_exit_marker() {
    let _ = std::fs::remove_file(heartbeat_path());
    let _ = std::fs::write(clean_marker(), b"1");
}

#[command]
fn exit_app(app: tauri::AppHandle) {
    write_clean_exit_marker();
    app.exit(0);
}

/* ---------- file watching ---------- */

#[command]
fn watch_file(app: tauri::AppHandle, state: tauri::State<Watchers>, path: String) -> Result<(), String> {
    let mut map = state.0.lock().map_err(|e| e.to_string())?;
    if map.contains_key(&path) {
        return Ok(());
    }
    // Parent-directory watch filtered by path — catches save-via-rename.
    let watch_dir = std::path::Path::new(&path)
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| std::path::Path::new(".").to_path_buf());
    let file = path.clone();
    let mut watcher = notify::recommended_watcher(move |res: Result<notify::Event, notify::Error>| {
        if let Ok(ev) = res {
            let hit = ev.paths.iter().any(|p| p.to_string_lossy().eq_ignore_ascii_case(&file));
            if hit {
                let _ = app.emit("hexpad://fs-event", file.clone());
            }
        }
    })
    .map_err(|e| e.to_string())?;
    watcher.watch(&watch_dir, RecursiveMode::NonRecursive).map_err(|e| e.to_string())?;
    map.insert(path, watcher);
    Ok(())
}

#[command]
fn unwatch_file(state: tauri::State<Watchers>, path: String) -> Result<(), String> {
    let mut map = state.0.lock().map_err(|e| e.to_string())?;
    map.remove(&path);
    Ok(())
}

/* ---------- encoding / eol ---------- */

fn detect_encoding(bytes: &[u8]) -> (&'static encoding_rs::Encoding, usize, String) {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) { return (UTF_8, 3, "utf-8-bom".into()); }
    if bytes.starts_with(&[0xFF, 0xFE]) { return (UTF_16LE, 2, "utf-16le".into()); }
    if bytes.starts_with(&[0xFE, 0xFF]) { return (UTF_16BE, 2, "utf-16be".into()); }
    // BOM-less UTF-16 heuristic: ASCII-range UTF-16 carries NUL at every other
    // byte. Requires ≥4 zeros with perfect alignment — real text files never
    // contain aligned NUL runs, so this only fires on actual UTF-16.
    { let (mut z_odd, mut z_even) = (0usize, 0usize); for (i, b) in bytes.iter().enumerate() { if *b == 0 { if i % 2 == 0 { z_even += 1; } else { z_odd += 1; } } }
    let z = z_odd + z_even; if z >= 4 { if z_even == 0 { return (UTF_16LE, 0, "utf-16le".into()); } if z_odd == 0 { return (UTF_16BE, 0, "utf-16be".into()); } } }
    let (_, _, had_errors) = UTF_8.decode(bytes);
    if had_errors { (WINDOWS_1252, 0, "windows-1252".into()) } else { (UTF_8, 0, "utf-8".into()) }
}

fn detect_eol(bytes: &[u8]) -> String {
    let (mut crlf, mut lone_lf, mut lone_cr) = (0usize, 0usize, 0usize);
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\n' => { lone_lf += 1; i += 1; }
            b'\r' if i + 1 < bytes.len() && bytes[i + 1] == b'\n' => { crlf += 1; i += 2; }
            b'\r' => { lone_cr += 1; i += 1; }
            _ => i += 1,
        }
    }
    if crlf >= lone_lf && crlf >= lone_cr && crlf > 0 { "CRLF".into() }
    else if lone_lf >= lone_cr && lone_lf > 0 { "LF".into() }
    else if lone_cr > 0 { "CR".into() }
    else { "CRLF".into() }
}

fn canonical_encoding(encoding: &str) -> &'static str {
    match encoding.to_ascii_lowercase().as_str() {
        "utf-8-bom" | "utf8-bom" | "utf-8 bom" => "utf-8-bom",
        "utf-16le" | "utf16le" | "utf-16 le" => "utf-16le",
        "utf-16be" | "utf16be" | "utf-16 be" => "utf-16be",
        "windows-1252" | "cp1252" | "ansi" | "latin1" => "windows-1252",
        // v2.6.3: ISO-8859-1 / Latin-1 is kept distinct from Windows-1252 (0x80-0x9F differ)
        "iso-8859-1" | "iso8859-1" | "iso-8859-1 / latin-1" => "iso-8859-1",
        _ => "utf-8",
    }
}

fn decode_bytes_with_encoding(bytes: &[u8], encoding: &str) -> (String, &'static str) {
    let canon = canonical_encoding(encoding);
    let (enc, bom): (&'static encoding_rs::Encoding, usize) = match canon {
        "utf-8-bom" => (UTF_8, if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) { 3 } else { 0 }),
        "utf-16le" => (UTF_16LE, if bytes.starts_with(&[0xFF, 0xFE]) { 2 } else { 0 }),
        "utf-16be" => (UTF_16BE, if bytes.starts_with(&[0xFE, 0xFF]) { 2 } else { 0 }),
        "windows-1252" => (WINDOWS_1252, 0),
        _ => (UTF_8, if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) { 3 } else { 0 }),
    };
    if canon == "iso-8859-1" {
        return (bytes.iter().map(|&b| b as char).collect(), canon);
    }
    let data = &bytes[bom.min(bytes.len())..];
    let (cow, _, _) = enc.decode(data);
    (cow.into_owned(), canon)
}

fn encode_bytes(text: &str, encoding: &str, eol: &str) -> Result<Vec<u8>, String> {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let normalized = if eol.eq_ignore_ascii_case("CRLF") {
        normalized.replace('\n', "\r\n")
    } else if eol.eq_ignore_ascii_case("CR") {
        normalized.replace('\n', "\r")
    } else {
        normalized
    };
    Ok(match canonical_encoding(encoding) {
        "utf-8-bom" => { let mut b = vec![0xEF, 0xBB, 0xBF]; b.extend_from_slice(normalized.as_bytes()); b }
        "utf-16le" => { let mut b = vec![0xFF, 0xFE]; b.extend(normalized.encode_utf16().flat_map(u16::to_le_bytes)); b }
        "utf-16be" => { let mut b = vec![0xFE, 0xFF]; b.extend(normalized.encode_utf16().flat_map(u16::to_be_bytes)); b }
        "windows-1252" => WINDOWS_1252.encode(&normalized).0.into_owned(),
        "iso-8859-1" => encode_latin1(&normalized),
        _ => normalized.into_bytes(),
    })
}

/// v2.6.3: ISO-8859-1 — U+0000..U+00FF map to the identical byte, others become '?'.
fn encode_latin1(text: &str) -> Vec<u8> {
    text.chars().map(|c| if (c as u32) <= 0xFF { c as u8 } else { b'?' }).collect()
}

/// Encode WITHOUT touching EOLs — disk replace changes only matched spans.
fn encode_raw(text: &str, encoding: &str) -> Vec<u8> {
    match encoding {
        "utf-8-bom" => { let mut b = vec![0xEF, 0xBB, 0xBF]; b.extend_from_slice(text.as_bytes()); b }
        "utf-16le" => { let mut b = vec![0xFF, 0xFE]; b.extend(text.encode_utf16().flat_map(u16::to_le_bytes)); b }
        "utf-16be" => { let mut b = vec![0xFE, 0xFF]; b.extend(text.encode_utf16().flat_map(u16::to_be_bytes)); b }
        "windows-1252" => WINDOWS_1252.encode(text).0.into_owned(),
        "iso-8859-1" => encode_latin1(text),
        _ => text.as_bytes().to_vec(),
    }
}

const LARGE_FILE_THRESHOLD: u64 = 24 * 1024 * 1024;
const LARGE_CHECKPOINT_STRIDE: u64 = 1024;

fn read_file_payload(path: &std::path::Path) -> std::io::Result<FilePayload> {
    let meta_size = std::fs::metadata(path)?.len();
    if meta_size > LARGE_FILE_THRESHOLD {
        let mut f = std::fs::File::open(path)?;
        let sample_len = (meta_size as usize).min(64 * 1024);
        let mut sample = vec![0u8; sample_len];
        let n = f.read(&mut sample)?;
        sample.truncate(n);
        let (_, bom, encoding) = detect_encoding(&sample);
        let data = &sample[bom.min(sample.len())..];
        let eol = detect_eol(data);
        let hex_len = sample.len().min(HEX_CHUNK);
        return Ok(FilePayload {
            path: path.to_string_lossy().to_string(),
            name: path.file_name().map(|nm| nm.to_string_lossy().to_string()).unwrap_or_else(|| "untitled".into()),
            text: String::new(),
            encoding,
            eol,
            size: meta_size,
            hex: base64::engine::general_purpose::STANDARD.encode(&sample[..hex_len]),
            hex_len,
            hex_total: meta_size,
        });
    }
    let bytes = std::fs::read(path)?;
    let (enc, bom, encoding) = detect_encoding(&bytes);
    let data = &bytes[bom.min(bytes.len())..];
    let (cow, _, _) = enc.decode(data);
    let eol = detect_eol(data);
    let hex_len = bytes.len().min(HEX_CHUNK);
    Ok(FilePayload {
        path: path.to_string_lossy().to_string(),
        name: path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "untitled".into()),
        text: cow.into_owned(),
        encoding,
        eol,
        size: bytes.len() as u64,
        hex: base64::engine::general_purpose::STANDARD.encode(&bytes[..hex_len]),
        hex_len,
        hex_total: bytes.len() as u64,
    })
}

/* ---------- v1.4: Windows Jump List (SHAddToRecentDocs) ---------- */

fn encode_win32_wide_path(path: &std::path::Path) -> Option<Vec<u16>> {
    let s = path.to_str()?;
    if s.is_empty() || s.contains('\0') {
        return None;
    }
    let mut wide: Vec<u16> = s.encode_utf16().collect();
    wide.push(0);
    Some(wide)
}

#[cfg(windows)]
fn add_to_recent_docs(path: &std::path::Path) {
    const SHARD_PATHW: u32 = 0x0000_0003;
    #[link(name = "shell32")]
    extern "system" {
        fn SHAddToRecentDocs(u_flags: u32, pv: *const std::ffi::c_void);
    }
    if !path.is_file() {
        return;
    }
    if let Some(wide) = encode_win32_wide_path(path) {
        unsafe {
            SHAddToRecentDocs(SHARD_PATHW, wide.as_ptr() as *const std::ffi::c_void);
        }
    }
}

#[cfg(not(windows))]
fn add_to_recent_docs(_path: &std::path::Path) {}

/* ---------- file commands ---------- */

#[command]
fn pick_open_file_path() -> Result<Option<String>, String> {
    let picked = rfd::FileDialog::new()
        .add_filter("All Supported", &["txt","md","markdown","json","csv","log","ini","cfg","conf","xml","yml","yaml","toml","js","ts","tsx","jsx","rs","py","c","cpp","h","hpp","cs","go","java","html","htm","css","scss","sh","bat","ps1","sql","pdf","docx","xlsx","sqlite","sqlite3","db","db3","zip","tar","gz","tgz"])
        .add_filter("Text & Code", &["txt","md","markdown","json","csv","log","ini","cfg","conf","xml","yml","yaml","toml","js","ts","tsx","jsx","rs","py","c","cpp","h","hpp","cs","go","java","html","htm","css","scss","sh","bat","ps1","sql"])
        .add_filter("PDF Documents", &["pdf"])
        .add_filter("Office Documents", &["docx","xlsx"])
        .add_filter("SQLite Databases", &["sqlite","sqlite3","db","db3"])
        .add_filter("Archives", &["zip","tar","gz","tgz"])
        .add_filter("All files", &["*"])
        .pick_file();
    Ok(picked.map(|p| p.to_string_lossy().to_string()))
}

#[command]
fn open_file() -> Result<Option<FilePayload>, String> {
    let Some(path) = rfd::FileDialog::new()
        .add_filter("All Supported", &["txt","md","markdown","json","csv","log","ini","cfg","conf","xml","yml","yaml","toml","js","ts","tsx","jsx","rs","py","c","cpp","h","hpp","cs","go","java","html","htm","css","scss","sh","bat","ps1","sql","pdf","docx","xlsx","sqlite","sqlite3","db","db3","zip","tar","gz","tgz"])
        .add_filter("Text & Code", &["txt","md","markdown","json","csv","log","ini","cfg","conf","xml","yml","yaml","toml","js","ts","tsx","jsx","rs","py","c","cpp","h","hpp","cs","go","java","html","htm","css","scss","sh","bat","ps1","sql"])
        .add_filter("PDF Documents", &["pdf"])
        .add_filter("Office Documents", &["docx","xlsx"])
        .add_filter("SQLite Databases", &["sqlite","sqlite3","db","db3"])
        .add_filter("Archives", &["zip","tar","gz","tgz"])
        .add_filter("All files", &["*"])
        .pick_file()
    else { return Ok(None); };
    let payload = read_file_payload(&path).map_err(|e| e.to_string())?;
    add_to_recent_docs(&path);
    Ok(Some(payload))
}

#[command]
fn open_path(path: String) -> Result<FilePayload, String> {
    let p = std::path::Path::new(&path);
    let payload = read_file_payload(p).map_err(|e| e.to_string())?;
    add_to_recent_docs(p);
    Ok(payload)
}

#[command]
fn open_path_with_encoding(path: String, encoding: String) -> Result<FilePayload, String> {
    let p = std::path::Path::new(&path);
    let bytes = std::fs::read(p).map_err(|e| e.to_string())?;
    let (text, canon) = decode_bytes_with_encoding(&bytes, &encoding);
    let eol = detect_eol(text.as_bytes());
    let hex_len = bytes.len().min(HEX_CHUNK);
    add_to_recent_docs(p);
    Ok(FilePayload {
        path: p.to_string_lossy().to_string(),
        name: p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "untitled".into()),
        text,
        encoding: canon.to_string(),
        eol,
        size: bytes.len() as u64,
        hex: base64::engine::general_purpose::STANDARD.encode(&bytes[..hex_len]),
        hex_len,
        hex_total: bytes.len() as u64,
    })
}

fn write_file_atomic(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    static TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let parent = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| std::path::Path::new("."));
    let seq = TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let pid = std::process::id();
    let tmp = parent.join(format!(".hexpad-tmp-{pid}-{seq}.part"));
    {
        use std::io::Write;
        let mut f = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
        f.write_all(bytes).map_err(|e| {
            let _ = std::fs::remove_file(&tmp);
            e.to_string()
        })?;
        let _ = f.sync_all();
    }
    if std::fs::rename(&tmp, path).is_ok() {
        return Ok(());
    }
    // On Windows, rename fails when the destination already exists: swap via backup file.
    if path.exists() {
        let bak = parent.join(format!(".hexpad-bak-{pid}-{seq}.part"));
        let _ = std::fs::remove_file(&bak);
        if let Err(e) = std::fs::rename(path, &bak) {
            let _ = std::fs::remove_file(&tmp);
            return Err(e.to_string());
        }
        match std::fs::rename(&tmp, path) {
            Ok(()) => {
                let _ = std::fs::remove_file(&bak);
                return Ok(());
            }
            Err(e) => {
                let _ = std::fs::rename(&bak, path);
                let _ = std::fs::remove_file(&tmp);
                return Err(e.to_string());
            }
        }
    }
    let _ = std::fs::remove_file(&tmp);
    Err("Failed to atomically replace target file".into())
}

#[command]
fn save_file(req: SaveRequest) -> Result<u64, String> {
    let bytes = encode_bytes(&req.text, &req.encoding, &req.eol)?;
    let p = std::path::Path::new(&req.path);
    write_file_atomic(p, &bytes)?;
    add_to_recent_docs(p);
    Ok(bytes.len() as u64)
}

#[command]
fn save_file_as(req: SaveAsRequest) -> Result<Option<SaveResult>, String> {
    let Some(path) = rfd::FileDialog::new().set_file_name(&req.suggested_name).save_file() else { return Ok(None); };
    let bytes = encode_bytes(&req.text, &req.encoding, &req.eol)?;
    write_file_atomic(&path, &bytes)?;
    add_to_recent_docs(&path);
    Ok(Some(SaveResult {
        path: path.to_string_lossy().to_string(),
        name: path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        size: bytes.len() as u64,
    }))
}

#[command]
fn export_text_file(req: SaveAsRequest) -> Result<Option<SaveResult>, String> {
    let Some(path) = rfd::FileDialog::new().add_filter("HTML document", &["html"]).set_file_name(&req.suggested_name).save_file() else { return Ok(None); };
    let bytes = req.text.into_bytes();
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    Ok(Some(SaveResult {
        path: path.to_string_lossy().to_string(),
        name: path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        size: bytes.len() as u64,
    }))
}

/* ---------- hex ---------- */

#[command]
fn read_hex(path: String, offset: u64, length: usize) -> Result<HexChunk, String> {
    let mut file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
    let total = file.metadata().map_err(|e| e.to_string())?.len();
    file.seek(SeekFrom::Start(offset.min(total))).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; length];
    let n = file.read(&mut buf).map_err(|e| e.to_string())?;
    buf.truncate(n);
    Ok(HexChunk {
        base64: base64::engine::general_purpose::STANDARD.encode(&buf),
        len: n,
        offset,
        total_size: total,
    })
}

#[command]
fn write_hex(path: String, offset: u64, data: String) -> Result<(), String> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.as_bytes()).map_err(|e| e.to_string())?;
    if bytes.is_empty() { return Ok(()); }
    let mut file = std::fs::OpenOptions::new().write(true).open(&path).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    file.write_all(&bytes).map_err(|e| e.to_string())
}

/* ---------- dialogs ---------- */

#[command]
fn confirm_action(title: String, message: String) -> bool {
    use rfd::{MessageButtons, MessageDialog, MessageDialogResult};
    MessageDialog::new()
        .set_title(&title)
        .set_description(&message)
        .set_buttons(MessageButtons::YesNo)
        .show()
        == MessageDialogResult::Yes
}

#[command]
fn show_info(title: String, message: String) {
    use rfd::{MessageButtons, MessageDialog, MessageLevel};
    MessageDialog::new()
        .set_title(&title)
        .set_description(&message)
        .set_level(MessageLevel::Warning)
        .set_buttons(MessageButtons::Ok)
        .show();
}

/* ---------- settings ---------- */

#[command]
fn load_settings() -> Result<Settings, String> {
    match std::fs::read_to_string(settings_path()) {
        Ok(s) => serde_json::from_str(&s).map_err(|e| e.to_string()),
        Err(_) => Ok(Settings::default()),
    }
}

#[command]
fn save_settings(settings: Settings) -> Result<(), String> {
    let p = settings_path();
    if let Some(dir) = p.parent() { std::fs::create_dir_all(dir).map_err(|e| e.to_string())?; }
    let json = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    std::fs::write(p, json).map_err(|e| e.to_string())
}

/* ---------- session & backups ---------- */

#[command]
fn save_session(json: String) -> Result<(), String> {
    let p = session_path();
    if let Some(dir) = p.parent() { std::fs::create_dir_all(dir).map_err(|e| e.to_string())?; }
    std::fs::write(p, json).map_err(|e| e.to_string())
}

#[command]
fn load_session() -> Result<Option<String>, String> {
    match std::fs::read_to_string(session_path()) { Ok(s) => Ok(Some(s)), Err(_) => Ok(None) }
}

fn sanitize(s: &str, max: usize) -> String {
    s.chars().filter(|c| c.is_ascii_alphanumeric()).take(max).collect()
}

#[command]
fn write_backup(id: u32, kind: String, ext: String, text: String) -> Result<String, String> {
    let kind = sanitize(&kind, 10);
    let ext = sanitize(&ext, 5);
    let name = format!("{kind}-{id}.{ext}");
    let dir = backups_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(&name), text.as_bytes()).map_err(|e| e.to_string())?;
    Ok(name)
}

#[command]
fn load_backup(id: u32, kind: String) -> Result<Option<String>, String> {
    let kind = sanitize(&kind, 10);
    let dir = backups_dir();
    let prefix = format!("{kind}-{id}.");
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for e in entries.flatten() {
            let fname = e.file_name().to_string_lossy().to_string();
            if fname.starts_with(&prefix) {
                return std::fs::read_to_string(e.path()).map(Some).map_err(|e| e.to_string());
            }
        }
    }
    Ok(None)
}

#[command]
fn delete_backup(id: u32, kind: String) -> Result<(), String> {
    let kind = sanitize(&kind, 10);
    let dir = backups_dir();
    let prefix = format!("{kind}-{id}.");
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for e in entries.flatten() {
            let fname = e.file_name().to_string_lossy().to_string();
            if fname.starts_with(&prefix) { let _ = std::fs::remove_file(e.path()); }
        }
    }
    Ok(())
}

#[command]
fn prune_backups(keep: Vec<String>) -> Result<u32, String> {
    let keepset: std::collections::HashSet<String> = keep.into_iter().collect();
    let mut removed = 0u32;
    if let Ok(entries) = std::fs::read_dir(backups_dir()) {
        for e in entries.flatten() {
            let fname = e.file_name().to_string_lossy().to_string();
            let stem = match fname.rsplit_once('.') { Some((s, _)) => s.to_string(), None => fname.clone() };
            if !keepset.contains(&stem) && std::fs::remove_file(e.path()).is_ok() { removed += 1; }
        }
    }
    Ok(removed)
}

/* ---------- snippets ---------- */

#[command]
fn snippets_load() -> Result<Option<String>, String> {
    match std::fs::read_to_string(snippets_path()) { Ok(s) => Ok(Some(s)), Err(_) => Ok(None) }
}

#[command]
fn snippets_save(json: String) -> Result<(), String> {
    let p = snippets_path();
    if let Some(dir) = p.parent() { std::fs::create_dir_all(dir).map_err(|e| e.to_string())?; }
    std::fs::write(p, json).map_err(|e| e.to_string())
}

fn workspaces_dir() -> std::path::PathBuf { app_dir().join("workspaces") }

fn sanitize_workspace_name(s: &str, max: usize) -> String {
    let mut out = String::new();
    let mut prev_space = false;
    for c in s.trim().chars() {
        if out.chars().count() >= max { break; }
        if c.is_alphanumeric() || c == '-' || c == '_' {
            out.push(c);
            prev_space = false;
        } else if c == ' ' && !prev_space && !out.is_empty() {
            out.push(' ');
            prev_space = true;
        }
    }
    let cleaned = out.trim_end_matches(|c: char| c == ' ' || c == '.').to_string();
    if cleaned.is_empty() { return String::new(); }
    let upper = cleaned.to_ascii_uppercase();
    let reserved = matches!(
        upper.as_str(),
        "CON" | "PRN" | "AUX" | "NUL"
            | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9"
            | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9"
    );
    if reserved { return String::new(); }
    cleaned
}

#[command]
fn workspace_save(name: String, json: String) -> Result<(), String> {
    let name = sanitize_workspace_name(&name, 60);
    if name.is_empty() { return Err("Invalid workspace name".into()); }
    let d = workspaces_dir();
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    write_file_atomic(&d.join(format!("{name}.json")), json.as_bytes())
}

#[command]
fn workspace_load(name: String) -> Result<Option<String>, String> {
    let name = sanitize_workspace_name(&name, 60);
    if name.is_empty() { return Ok(None); }
    match std::fs::read_to_string(workspaces_dir().join(format!("{name}.json"))) {
        Ok(s) => Ok(Some(s)),
        Err(_) => Ok(None),
    }
}

#[derive(Serialize)]
pub struct WorkspaceEntry { pub name: String }

#[command]
fn workspace_list() -> Vec<WorkspaceEntry> {
    let mut out = Vec::new();
    if let Ok(entries) = std::fs::read_dir(workspaces_dir()) {
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if let Some(stem) = name.strip_suffix(".json") {
                out.push(WorkspaceEntry { name: stem.to_string() });
            }
        }
    }
    // Workspace names are listed alphabetically (case-insensitive) in the sidebar and File menu.
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.name.cmp(&b.name)));
    out
}

#[command]
fn workspace_delete(name: String) -> Result<(), String> {
    let name = sanitize_workspace_name(&name, 60);
    if name.is_empty() { return Ok(()); }
    let _ = std::fs::remove_file(workspaces_dir().join(format!("{name}.json")));
    Ok(())
}

#[command]
fn export_bundle(req: SaveAsRequest) -> Result<Option<SaveResult>, String> {
    let Some(path) = rfd::FileDialog::new()
        .add_filter("HexPad profile bundle", &["hexpad-profile.json", "hexpad.json", "json"])
        .set_file_name(&req.suggested_name)
        .save_file()
    else { return Ok(None); };
    let bytes = req.text.into_bytes();
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    Ok(Some(SaveResult {
        path: path.to_string_lossy().to_string(),
        name: path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        size: bytes.len() as u64,
    }))
}

#[command]
fn import_bundle() -> Result<Option<String>, String> {
    let Some(path) = rfd::FileDialog::new()
        .add_filter("HexPad profile bundle", &["hexpad-profile.json", "hexpad.json", "json"])
        .pick_file()
    else { return Ok(None); };
    let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let _: serde_json::Value = serde_json::from_str(&raw).map_err(|e| format!("Invalid JSON: {e}"))?;
    Ok(Some(raw))
}

#[command]
fn validate_profile_bundle(raw: String) -> Result<bool, String> {
    let _ = validate_profile_bundle_json(&raw)?;
    Ok(true)
}

#[derive(Serialize)]
pub struct GitFileStatus { pub path: String, pub status: String }

/// Pure parser — tested below.
fn parse_porcelain(text: &str) -> Vec<GitFileStatus> {
    let mut files = Vec::new();
    for line in text.lines() {
        let b = line.as_bytes();
        if b.len() < 4 { continue; }
        let status = line[..2].trim().to_string();
        let mut rest = if b.len() > 3 && b[3] == b'"' {
            let inner = &line[4..line.len().saturating_sub(1)];
            inner.rsplit(" -> ").next().unwrap_or(inner).to_string()
        } else {
            line[3..].to_string()
        };
        // Renames/copies are reported as "old -> new"; the new path is the one on disk.
        if status.starts_with('R') || status.starts_with('C') {
            if let Some((_, dst)) = rest.rsplit_once(" -> ") {
                rest = dst.to_string();
            }
        }
        if !rest.is_empty() {
            files.push(GitFileStatus { path: rest, status });
        }
    }
    files
}

fn git_cmd(dir: &std::path::Path) -> std::process::Command {
    let mut cmd = std::process::Command::new("git");
    cmd.args(["-c", "core.quotepath=false"]).arg("-C").arg(dir);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    cmd
}

#[command]
fn git_repo_root(path: String) -> Result<Option<String>, String> {
    let p = std::path::Path::new(&path);
    let dir = if p.is_dir() { p } else { p.parent().unwrap_or(p) };
    let out = git_cmd(dir)
        .args(["rev-parse", "--show-toplevel"])
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() { return Ok(None); }
    let root = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if root.is_empty() { Ok(None) } else { Ok(Some(root)) }
}

#[command]
fn git_status(path: String) -> Result<Option<Vec<GitFileStatus>>, String> {
    let p = std::path::Path::new(&path);
    let dir = if p.is_dir() { p } else { p.parent().unwrap_or(p) };
    let out = git_cmd(dir)
        .args(["status", "--porcelain", "-uall", "--"])
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() { return Ok(None); }
    Ok(Some(parse_porcelain(&String::from_utf8_lossy(&out.stdout))))
}

/// Pure parser — tested below. Returns 1-based added line numbers.
fn parse_diff_hunks(text: &str) -> Vec<u32> {
    let mut lines = Vec::new();
    for l in text.lines() {
        let Some(rest) = l.strip_prefix("@@") else { continue };
        let Some(plus) = rest.split_whitespace().find(|p| p.starts_with('+')) else { continue };
        let body = plus.trim_start_matches('+');
        let mut it = body.split(',');
        let Some(start) = it.next().and_then(|n| n.parse::<u32>().ok()) else { continue };
        let count = it.next().and_then(|c| c.trim().parse::<u32>().ok()).unwrap_or(1);
        if count == 0 { continue; } // pure-deletion hunk
        for n in start..start + count {
            lines.push(n);
        }
    }
    lines
}

#[command]
fn git_diff_lines(path: String) -> Result<Option<Vec<u32>>, String> {
    let p = std::path::Path::new(&path);
    let dir = p.parent().unwrap_or(p);
    let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let out = git_cmd(dir)
        .args(["diff", "--unified=0", "HEAD", "--", &name])
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() { return Ok(None); }
    Ok(Some(parse_diff_hunks(&String::from_utf8_lossy(&out.stdout))))
}

/* ---------- plugins (local .js files, sandboxed on the JS side) ---------- */

fn plugins_dir_path() -> std::path::PathBuf { app_dir().join("plugins") }

#[derive(Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub struct PluginEntry { pub name: String, pub size: u64 }

#[command]
fn plugins_list() -> Result<Vec<PluginEntry>, String> {
    let mut out = Vec::new();
    if let Ok(entries) = std::fs::read_dir(plugins_dir_path()) {
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if !name.to_lowercase().ends_with(".js") { continue; }
            if let Ok(meta) = e.metadata() {
                if meta.is_file() { out.push(PluginEntry { name, size: meta.len() }); }
            }
        }
    }
    out.sort();
    Ok(out)
}

#[command]
fn plugins_read(name: String) -> Result<String, String> {
    if name.contains('\\') || name.contains('/') || name.contains("..") {
        return Err("Invalid plugin name".into());
    }
    std::fs::read_to_string(plugins_dir_path().join(&name)).map_err(|e| e.to_string())
}

#[command]
fn plugins_dir_open() -> Result<(), String> {
    let d = plugins_dir_path();
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    { std::process::Command::new("explorer").arg(&d).spawn().map_err(|e| e.to_string())?; }
    Ok(())
}

/* ---------- Unicode case folding with byte-offset map ---------- */

/// Flat case-fold extras: full-folding entries that `to_lowercase` alone misses
/// (ß→ss, final sigma, ligatures). Only mark-free expansions — entries that
/// would introduce combining marks are deliberately excluded, because without
/// NFD normalization they only help against decomposed needles anyway, while
/// `to_lowercase` keeps precomposed forms matching consistently.
/// Must mirror FOLD_EXTRA in main.ts exactly.
fn fold_extra(c: char) -> Option<&'static str> {
    Some(match c {
        '\u{00DF}' => "ss",                     // ß  (also covers ẞ via lowercase→ß)
        '\u{03C2}' => "\u{03C3}",               // ς final sigma → σ
        '\u{0149}' => "\u{02BC}n",              // ŉ
        '\u{0587}' => "\u{0565}\u{0582}",       // և
        '\u{FB00}' => "ff",
        '\u{FB01}' => "fi",
        '\u{FB02}' => "fl",
        '\u{FB03}' => "ffi",
        '\u{FB04}' => "ffl",
        '\u{FB05}' => "st",
        '\u{FB06}' => "st",
        '\u{FB13}' => "\u{0574}\u{0576}",
        '\u{FB14}' => "\u{0574}\u{0565}",
        '\u{FB15}' => "\u{0574}\u{056B}",
        '\u{FB16}' => "\u{057E}\u{0576}",
        '\u{FB17}' => "\u{0574}\u{056D}",
        _ => return None,
    })
}

fn fold_with_map(s: &str) -> (String, Vec<usize>) {
    let mut folded = String::with_capacity(s.len());
    let mut map: Vec<usize> = Vec::with_capacity(s.len());
    for (idx, ch) in s.char_indices() {
        for lc in ch.to_lowercase() {
            match fold_extra(lc) {
                Some(exp) => {
                    folded.push_str(exp);
                    for _ in 0..exp.len() { map.push(idx); }
                }
                None => {
                    let mut buf = [0u8; 4];
                    let enc = lc.encode_utf8(&mut buf);
                    for _ in enc.as_bytes() { map.push(idx); }
                    folded.push(lc);
                }
            }
        }
    }
    (folded, map)
}

fn fold_plain(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        for lc in ch.to_lowercase() {
            match fold_extra(lc) {
                Some(exp) => out.push_str(exp),
                None => out.push(lc),
            }
        }
    }
    out
}

fn fold_span_end(map: &[usize], p: usize, len: usize, text_len: usize) -> usize {
    let orig = map[p];
    let mut j = p + len;
    while j < map.len() && map[j] == orig { j += 1; }
    if j < map.len() { map[j] } else { text_len }
}

/* ---------- search & replace in files ---------- */

fn is_skipped_dir(name: &str) -> bool {
    name.starts_with('.') || matches!(name, "node_modules" | "target" | "dist" | "build" | "out" | "bin" | "obj" | "__pycache__" | "vendor" | "coverage")
}

fn is_binary_ext(ext: &str) -> bool {
    matches!(ext, "exe"|"dll"|"pdb"|"lib"|"so"|"dylib"|"zip"|"gz"|"bz2"|"7z"|"rar"|"tar"|"png"|"jpg"|"jpeg"|"gif"|"bmp"|"ico"|"webp"|"svgz"|"pdf"|"doc"|"docx"|"xls"|"xlsx"|"ppt"|"pptx"|"mp3"|"mp4"|"avi"|"mkv"|"mov"|"wav"|"flac"|"ogg"|"class"|"jar"|"wasm"|"ttf"|"otf"|"woff"|"woff2"|"eot"|"bin"|"iso"|"cab"|"msi"|"img"|"vhd"|"bak")
}

fn collect_files(root: &str) -> (Vec<std::path::PathBuf>, bool) {
    let mut files: Vec<std::path::PathBuf> = Vec::new();
    let mut stack = vec![std::path::PathBuf::from(root)];
    let mut capped = false;
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            let Ok(ft) = e.file_type() else { continue };
            let name = e.file_name().to_string_lossy().to_string();
            if ft.is_dir() {
                if !is_skipped_dir(&name) && stack.len() < 4096 { stack.push(e.path()); }
            } else if files.len() < SEARCH_WALK_CAP {
                files.push(e.path());
            } else {
                capped = true;
            }
        }
    }
    files.sort();
    (files, capped)
}

fn search_line_cs(line: &str, line_no: u64, nd: &str, path: &str, out: &mut Vec<DiskMatch>) {
    let mut base = 0usize;
    while let Some(rel) = line[base..].find(nd) {
        let byte_pos = base + rel;
        let col = line[..byte_pos].chars().count() as u64;
        let mut display: String = line.trim_end_matches('\r').to_string();
        if display.chars().count() > 600 { display = display.chars().take(600).collect(); }
        out.push(DiskMatch { path: path.to_string(), line: line_no + 1, col, text: display });
        if out.len() >= SEARCH_MAX_RESULTS { return; }
        base = byte_pos + nd.len();
    }
}

fn search_line_ci(line: &str, line_no: u64, nf: &str, path: &str, out: &mut Vec<DiskMatch>) {
    if nf.is_empty() || out.len() >= SEARCH_MAX_RESULTS { return; }
    let (folded, map) = fold_with_map(line);
    let line_len = line.len();
    let mut base = 0usize;
    while let Some(rel) = folded[base..].find(nf) {
        let p = base + rel;
        let orig = map[p];
        let end = fold_span_end(&map, p, nf.len(), line_len);
        if end > orig {
            let col = line[..orig].chars().count() as u64;
            let mut display: String = line.trim_end_matches('\r').to_string();
            if display.chars().count() > 600 { display = display.chars().take(600).collect(); }
            out.push(DiskMatch { path: path.to_string(), line: line_no + 1, col, text: display });
            if out.len() >= SEARCH_MAX_RESULTS { return; }
        }
        base = p + nf.len();
    }
}

fn scan_text(text: &str, path: &str, needle: &str, needle_folded: &str, case_sensitive: bool, out: &mut Vec<DiskMatch>) {
    let mut line_no: u64 = 0;
    let mut start = 0usize;
    for (idx, ch) in text.char_indices() {
        if ch == '\n' {
            let line = &text[start..idx];
            if case_sensitive { search_line_cs(line, line_no, needle, path, out); }
            else { search_line_ci(line, line_no, needle_folded, path, out); }
            if out.len() >= SEARCH_MAX_RESULTS { return; }
            line_no += 1;
            start = idx + 1;
        }
    }
    if start < text.len() {
        let line = &text[start..];
        if case_sensitive { search_line_cs(line, line_no, needle, path, out); }
        else { search_line_ci(line, line_no, needle_folded, path, out); }
    }
}

/// THE E0506 FIX: positions collected by a free function taking the line
/// offset as a parameter — no closure borrowing `start`.
fn push_line_positions(
    line: &str,
    off: usize,
    needle: &str,
    needle_folded: &str,
    case_sensitive: bool,
    positions: &mut Vec<(usize, usize)>,
) {
    if case_sensitive {
        let mut base = 0usize;
        while let Some(rel) = line[base..].find(needle) {
            let p = base + rel;
            positions.push((off + p, off + p + needle.len()));
            base = p + needle.len();
        }
    } else {
        let (folded, map) = fold_with_map(line);
        let mut base = 0usize;
        while let Some(rel) = folded[base..].find(needle_folded) {
            let p = base + rel;
            if p < map.len() {
                let orig = off + map[p];
                let end = off + fold_span_end(&map, p, needle_folded.len(), line.len());
                if end > orig { positions.push((orig, end)); }
            }
            base = p + needle_folded.len();
        }
    }
}

fn search_files_core(root: &str, needle: &str, case_sensitive: bool, skip: u64) -> SearchInFilesResult {
    if needle.is_empty() {
        return SearchInFilesResult { matches: vec![], truncated: false, scanned: 0, total_files: 0, next_skip: None, walk_capped: false };
    }
    let (files, walk_capped) = collect_files(root);
    let total_files = files.len() as u64;
    let needle_folded = fold_plain(needle);
    let mut matches: Vec<DiskMatch> = Vec::new();
    let mut scanned: u64 = 0;
    let mut budget: u64 = SEARCH_READ_BUDGET;
    let mut next_skip: Option<u64> = None;
    let start = (skip as usize).min(files.len());

    'walk: for (idx, path) in files.iter().enumerate().skip(start) {
        if scanned >= SEARCH_BATCH_FILES || matches.len() >= SEARCH_MAX_RESULTS {
            next_skip = Some(idx as u64);
            break;
        }
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
        if is_binary_ext(&ext) { continue; }
        let Ok(meta) = std::fs::metadata(path) else { continue };
        if meta.len() > SEARCH_MAX_FILE { continue; }
        if meta.len() > budget { next_skip = Some(idx as u64); break; }
        let Ok(bytes) = std::fs::read(path) else { continue };
        budget = budget.saturating_sub(bytes.len() as u64);
        scanned += 1;
        if bytes.contains(&0u8) { continue; }
        let (enc, bom, _) = detect_encoding(&bytes);
        let (cow, _, _) = enc.decode(&bytes[bom.min(bytes.len())..]);
        let text = cow.into_owned();
        let pstr = path.to_string_lossy().to_string();
        scan_text(&text, &pstr, needle, &needle_folded, case_sensitive, &mut matches);
        if matches.len() >= SEARCH_MAX_RESULTS {
            next_skip = Some(idx as u64 + 1);
            break 'walk;
        }
    }
    SearchInFilesResult { truncated: next_skip.is_some(), matches, scanned, total_files, next_skip, walk_capped }
}

fn replace_files_core(root: &str, needle: &str, replacement: &str, case_sensitive: bool) -> Result<ReplaceInFilesResult, String> {
    if needle.is_empty() { return Err("Empty search text".into()); }
    let (files, _walk_capped) = collect_files(root);
    let total_files = files.len() as u64;
    let needle_folded = fold_plain(needle);
    let mut results: Vec<DiskReplaceResult> = Vec::new();
    let mut skipped: Vec<String> = Vec::new();
    let mut scanned: u64 = 0;
    let mut incomplete = false;
    let mut budget: u64 = REPLACE_READ_BUDGET;

    for path in &files {
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
        if is_binary_ext(&ext) { continue; }
        let Ok(meta) = std::fs::metadata(path) else { continue };
        if meta.len() > SEARCH_MAX_FILE { continue; }
        if meta.len() > budget { incomplete = true; break; }
        let Ok(bytes) = std::fs::read(path) else { continue };
        budget = budget.saturating_sub(bytes.len() as u64);
        scanned += 1;
        if bytes.contains(&0u8) { continue; }
        let (enc, bom, encoding) = detect_encoding(&bytes);
        let data = &bytes[bom.min(bytes.len())..];
        let (cow, _, _) = enc.decode(data);
        let text = cow.into_owned();

        let mut positions: Vec<(usize, usize)> = Vec::new();
        let mut start = 0usize;
        for (idx, ch) in text.char_indices() {
            if ch == '\n' {
                push_line_positions(&text[start..idx], start, needle, &needle_folded, case_sensitive, &mut positions);
                start = idx + 1;
            }
        }
        if start < text.len() {
            push_line_positions(&text[start..], start, needle, &needle_folded, case_sensitive, &mut positions);
        }
        if positions.is_empty() { continue; }

        // Round-trip gate: only rewrite files whose encoding survives exactly.
        if encode_raw(&text, &encoding) != bytes {
            skipped.push(path.to_string_lossy().to_string());
            continue;
        }

        let count = positions.len() as u64;
        let mut new_text = String::new();
        let mut prev = 0usize;
        for (s, e) in positions {
            new_text.push_str(&text[prev..s]);
            new_text.push_str(replacement);
            prev = e;
        }
        new_text.push_str(&text[prev..]);

        let out_bytes = encode_raw(&new_text, &encoding);
        std::fs::write(path, &out_bytes).map_err(|er| er.to_string())?;
        results.push(DiskReplaceResult { path: path.to_string_lossy().to_string(), count });
    }
    Ok(ReplaceInFilesResult { results, skipped, incomplete, scanned, total_files })
}

#[command]
async fn search_in_files(root: String, needle: String, case_sensitive: bool, skip: u64) -> Result<SearchInFilesResult, String> {
    Ok(search_files_core(&root, &needle, case_sensitive, skip))
}

#[command]
async fn replace_in_files(root: String, needle: String, replacement: String, case_sensitive: bool) -> Result<ReplaceInFilesResult, String> {
    replace_files_core(&root, &needle, &replacement, case_sensitive)
}

#[command]
fn pick_folder(start: Option<String>) -> Option<String> {
    let mut dlg = rfd::FileDialog::new();
    if let Some(s) = start {
        let p = std::path::Path::new(&s);
        if p.is_dir() { dlg = dlg.set_directory(p); }
    }
    dlg.pick_folder().map(|p| p.to_string_lossy().to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry { pub name: String, pub is_dir: bool, pub size: u64 }

#[command]
fn fs_list_dir(path: String) -> Result<Vec<DirEntry>, String> {
    let mut entries: Vec<_> = std::fs::read_dir(&path).map_err(|e| e.to_string())?
        .flatten().collect();
    entries.sort_by(|a, b| {
        let ad = a.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let bd = b.file_type().map(|t| t.is_dir()).unwrap_or(false);
        bd.cmp(&ad).then(a.file_name().cmp(&b.file_name()))
    });
    let mut out = Vec::new();
    for e in entries {
        let ft = e.file_type().map_err(|er| er.to_string())?;
        out.push(DirEntry {
            name: e.file_name().to_string_lossy().to_string(),
            is_dir: ft.is_dir(),
            size: e.metadata().map(|m| m.len()).unwrap_or(0),
        });
    }
    Ok(out)
}

#[command]
fn fs_walk_files(root: String, cap: u64) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    let mut stack = vec![std::path::PathBuf::from(&root)];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            if (out.len() as u64) >= cap { return Ok(out); }
            let Ok(ft) = e.file_type() else { continue };
            let name = e.file_name().to_string_lossy().to_string();
            if ft.is_dir() {
                if !is_skipped_dir(&name) && stack.len() < 4096 { stack.push(e.path()); }
            } else {
                let ext = name.rsplit('.').next().unwrap_or("").to_lowercase();
                if !is_binary_ext(&ext) && !name.starts_with('~') {
                    out.push(e.path().to_string_lossy().to_string());
                }
            }
        }
    }
    out.sort();
    Ok(out)
}

/* ---------- tray icon (self-drawn RGBA, no decode risk) ---------- */

fn tray_icon_rgba() -> (Vec<u8>, u32, u32) {
    let s = 32i32;
    let c = 15.5f64;
    let r = 14.5f64;
    let angles = [90.0f64, 150.0, 210.0, 270.0, 330.0, 30.0];
    let mut verts = [(0.0f64, 0.0f64); 6];
    for (i, a) in angles.iter().enumerate() {
        let rad = a.to_radians();
        verts[i] = (c + r * rad.cos(), c - r * rad.sin());
    }
    let inside = |x: f64, y: f64, shrink: f64| -> bool {
        for i in 0..6 {
            let (x1, y1) = verts[i];
            let (x2, y2) = verts[(i + 1) % 6];
            let (sx1, sy1) = (x1 + (c - x1) * shrink / r, y1 + (c - y1) * shrink / r);
            let (sx2, sy2) = (x2 + (c - x2) * shrink / r, y2 + (c - y2) * shrink / r);
            let cross = (sx2 - sx1) * (y - sy1) - (sy2 - sy1) * (x - sx1);
            let center = (sx2 - sx1) * (c - sy1) - (sy2 - sy1) * (c - sx1);
            if cross * center < 0.0 { return false; }
        }
        true
    };
    let mut data = vec![0u8; (s * s * 4) as usize];
    let hw = 3.6f64;
    let hh = 7.0f64;
    let bw = 2.2f64;
    for py in 0..s {
        for px in 0..s {
            let x = px as f64 + 0.5;
            let y = py as f64 + 0.5;
            if !inside(x, y, 0.0) { continue; }
            let (mut cr, mut cg, mut cb) = if inside(x, y, 2.6) { (29, 29, 29) } else { (76, 194, 255) };
            let lx = c - hw;
            let rx = c + hw;
            let vbar = ((x >= lx - bw / 2.0 && x <= lx + bw / 2.0) || (x >= rx - bw / 2.0 && x <= rx + bw / 2.0))
                && y >= c - hh && y <= c + hh;
            let hbar = y >= c - bw / 2.0 && y <= c + bw / 2.0 && x >= lx - bw / 2.0 - 1.0 && x <= rx + bw / 2.0 + 1.0;
            if vbar || hbar { cr = 255; cg = 255; cb = 255; }
            let idx = ((py * s + px) * 4) as usize;
            data[idx] = cr;
            data[idx + 1] = cg;
            data[idx + 2] = cb;
            data[idx + 3] = 255;
        }
    }
    (data, s as u32, s as u32)
}

#[command]
fn set_tray(
    app: tauri::AppHandle,
    state: tauri::State<TrayState>,
    enabled: bool,
    show_label: String,
    quit_label: String,
) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    if !enabled {
        if let Some(tray) = guard.as_mut() {
            tray.set_visible(false).map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    // Always rebuild: menu labels are localized and may have changed.
    if guard.take().is_some() {
        let _ = app.remove_tray_by_id("hexpad");
    }
    let show = tauri::menu::MenuItem::with_id(&app, "tray-show", &show_label, true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let quit = tauri::menu::MenuItem::with_id(&app, "tray-quit", &quit_label, true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let menu = tauri::menu::Menu::with_items(&app, &[&show, &quit]).map_err(|e| e.to_string())?;
    let (rgba, w, h) = tray_icon_rgba();
    let icon = tauri::image::Image::new_owned(rgba, w, h);
    let tray = tauri::tray::TrayIconBuilder::with_id("hexpad")
        .icon(icon)
        .tooltip("HexPad")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray-show" => {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.unminimize();
                    let _ = win.set_focus();
                }
            }
            "tray-quit" => { let _ = app.emit("hexpad://tray-quit", ()); }
            _ => {}
        })
        .build(&app)
        .map_err(|e| e.to_string())?;
    *guard = Some(tray);
    Ok(())
}

/// JS-side crash flag: unhandled frontend errors mark the session so the
/// next boot offers Safe Mode.
#[command]
fn flag_js_crash(message: String) {
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let name = format!("js-crash-{ts}.txt");
    let _ = std::fs::create_dir_all(crash_dir());
    let _ = std::fs::write(crash_dir().join(&name), format!("HexPad JS crash\n\n{message}"));
    let _ = std::fs::write(panic_flag(), name);
}

/* ---------- crash / safe-mode detection ---------- */

struct InitialBootState(Mutex<Option<BootState>>);

fn evaluate_boot_state_in(dir: &std::path::Path) -> BootState {
    let p_flag = dir.join("panic.pending");
    let c_mark = dir.join("clean.exit");
    let hb = dir.join("heartbeat");
    // 1) a Rust panic left a flag → report it (once)
    if let Ok(report) = std::fs::read_to_string(&p_flag) {
        let _ = std::fs::remove_file(&p_flag);
        let _ = std::fs::remove_file(&hb);
        return BootState { crashed: true, crash_report: Some(report.trim().to_string()) };
    }
    // 2) clean exit marker → normal
    if c_mark.exists() {
        let _ = std::fs::remove_file(&c_mark);
        let _ = std::fs::remove_file(&hb);
        return BootState { crashed: false, crash_report: None };
    }
    // 3) fresh heartbeat from PREVIOUS process → process died hard (kill, power loss)
    if let Ok(meta) = std::fs::metadata(&hb) {
        let recent = meta
            .modified()
            .ok()
            .and_then(|m| m.elapsed().ok())
            .map(|d| d.as_secs() < 90)
            .unwrap_or(false);
        let _ = std::fs::remove_file(&hb);
        if recent {
            return BootState { crashed: true, crash_report: None };
        }
    }
    let _ = std::fs::remove_file(&hb);
    BootState { crashed: false, crash_report: None }
}

#[command]
fn boot_state(state: tauri::State<InitialBootState>) -> BootState {
    state
        .0
        .lock()
        .ok()
        .and_then(|mut g| g.take())
        .unwrap_or(BootState { crashed: false, crash_report: None })
}

#[command]
fn open_crash_dir() -> Result<(), String> {
    let d = crash_dir();
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    { std::process::Command::new("explorer").arg(&d).spawn().map_err(|e| e.to_string())?; }
    #[cfg(not(windows))]
    { let _ = d; }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]

/* ---------- v1.6.0 Scale: Large-File Virtualization, Streaming Search, Live Log Tail & Multi-Window ---------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStat {
    path: String,
    name: String,
    size: u64,
}

#[command]
fn stat_file(path: String) -> Result<FileStat, String> {
    let p = std::path::Path::new(&path);
    let meta = std::fs::metadata(p).map_err(|e| e.to_string())?;
    Ok(FileStat {
        path: p.to_string_lossy().to_string(),
        name: p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "untitled".into()),
        size: meta.len(),
    })
}

#[command]
fn open_file_path_only() -> Result<Option<String>, String> {
    let picked = rfd::FileDialog::new()
        .add_filter("Logs & Text", &["log", "txt", "csv", "json", "jsonl", "ndjson", "xml", "md", "sql", "csv"])
        .add_filter("All files", &["*"])
        .pick_file();
    Ok(picked.map(|p| p.to_string_lossy().to_string()))
}

#[command]
fn open_new_window(app: tauri::AppHandle, path: Option<String>) -> Result<(), String> {
    static WIN_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let seq = WIN_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let label = format!("hexpad-win-{seq}");
    let mut builder = tauri::WebviewWindowBuilder::new(
        &app,
        label,
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("HexPad")
    .inner_size(1100.0, 720.0)
    .min_inner_size(640.0, 400.0)
    .transparent(true);
    if let Some(p) = path {
        if let Ok(json_p) = serde_json::to_string(&p) {
            builder = builder.initialization_script(&format!("window.__HEXPAD_INITIAL_PATH = {json_p};"));
        }
    }
    builder.build().map_err(|e| e.to_string())?;
    Ok(())
}

struct LargeFileEntry {
    path: String,
    name: String,
    size: u64,
    encoding: String,
    eol: String,
    total_lines: u64,
    checkpoints: Vec<(u64, u64)>,
}

struct LargeFiles {
    next_id: std::sync::atomic::AtomicU64,
    map: Mutex<HashMap<u64, LargeFileEntry>>,
}

impl LargeFiles {
    fn new() -> Self {
        Self {
            next_id: std::sync::atomic::AtomicU64::new(1),
            map: Mutex::new(HashMap::new()),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LargeOpenResult {
    handle: u64,
    path: String,
    name: String,
    size: u64,
    encoding: String,
    eol: String,
    total_lines: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LargeLine {
    line_number: u64,
    byte_offset: u64,
    text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LargeLinesResult {
    start_line: u64,
    total_lines: u64,
    lines: Vec<LargeLine>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LargeChunkResult {
    offset: u64,
    bytes_read: usize,
    total_size: u64,
    encoding: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LargeSearchRequest {
    path: String,
    query: String,
    case_sensitive: bool,
    whole_word: bool,
    regex: bool,
    encoding: Option<String>,
    max_results: Option<usize>,
    start_line: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LargeSearchMatch {
    line_number: u64,
    byte_offset: u64,
    col: usize,
    match_len: usize,
    preview: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LargeSearchResult {
    matches: Vec<LargeSearchMatch>,
    total_matched: usize,
    truncated: bool,
    scanned_bytes: u64,
    elapsed_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TailAppendResult {
    text: String,
    new_offset: u64,
    file_size: u64,
    bytes_read: usize,
    rotated: bool,
}

fn canonical_encoding_and_bom(sample: &[u8], override_enc: Option<&str>) -> (String, usize) {
    if let Some(ov) = override_enc {
        let lower = ov.trim().to_ascii_lowercase();
        return match lower.as_str() {
            "utf-8-bom" | "utf8-bom" => {
                let bom = if sample.starts_with(&[0xEF, 0xBB, 0xBF]) { 3 } else { 0 };
                ("utf-8-bom".into(), bom)
            }
            "utf-16le" | "utf16le" => {
                let bom = if sample.starts_with(&[0xFF, 0xFE]) { 2 } else { 0 };
                ("utf-16le".into(), bom)
            }
            "utf-16be" | "utf16be" => {
                let bom = if sample.starts_with(&[0xFE, 0xFF]) { 2 } else { 0 };
                ("utf-16be".into(), bom)
            }
            "windows-1252" | "ansi" | "latin1" => ("windows-1252".into(), 0),
            "iso-8859-1" | "iso8859-1" => ("iso-8859-1".into(), 0),
            _ => {
                let bom = if sample.starts_with(&[0xEF, 0xBB, 0xBF]) { 3 } else { 0 };
                ("utf-8".into(), bom)
            }
        };
    }
    let (_, bom, name) = detect_encoding(sample);
    (name, bom)
}

fn decode_line_slice(raw: &[u8], encoding: &str) -> String {
    if encoding == "iso-8859-1" {
        let t: String = raw.iter().map(|&b| b as char).collect();
        return t.trim_end_matches(&['\r', '\n'][..]).to_string();
    }
    let enc = match encoding {
        "utf-16le" => UTF_16LE,
        "utf-16be" => UTF_16BE,
        "windows-1252" => WINDOWS_1252,
        _ => UTF_8,
    };
    let (cow, _, _) = enc.decode(raw);
    cow.trim_end_matches(&['\r', '\n'][..]).to_string()
}

fn is_utf16(encoding: &str) -> bool {
    encoding == "utf-16le" || encoding == "utf-16be"
}

fn read_next_encoded_line<R: std::io::BufRead>(
    reader: &mut R,
    encoding: &str,
    cr_only: bool,
    out: &mut Vec<u8>,
) -> std::io::Result<usize> {
    out.clear();
    if is_utf16(encoding) {
        let is_le = encoding == "utf-16le";
        let mut total = 0usize;
        let mut pair = [0u8; 2];
        loop {
            let mut got = 0usize;
            while got < 2 {
                let n = reader.read(&mut pair[got..])?;
                if n == 0 {
                    if got > 0 {
                        out.extend_from_slice(&pair[..got]);
                        total += got;
                    }
                    return Ok(total);
                }
                got += n;
            }
            out.extend_from_slice(&pair);
            total += 2;
            let code_unit = if is_le { u16::from_le_bytes(pair) } else { u16::from_be_bytes(pair) };
            if code_unit == 0x000A || (cr_only && code_unit == 0x000D) || total >= 1024 * 1024 {
                return Ok(total);
            }
        }
    } else {
        let delim = if cr_only { b'\r' } else { b'\n' };
        let n = reader.read_until(delim, out)?;
        Ok(n)
    }
}

fn index_large_file(path: &std::path::Path, encoding_override: Option<&str>) -> Result<LargeFileEntry, String> {
    let mut f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let size = f.metadata().map_err(|e| e.to_string())?.len();
    let sample_len = (size as usize).min(64 * 1024);
    let mut sample = vec![0u8; sample_len];
    let n = f.read(&mut sample).map_err(|e| e.to_string())?;
    sample.truncate(n);

    let (encoding, bom_len) = canonical_encoding_and_bom(&sample, encoding_override);
    let eol = if is_utf16(&encoding) {
        let (cow, _, _) = (if encoding == "utf-16le" { UTF_16LE } else { UTF_16BE }).decode(&sample[bom_len.min(sample.len())..]);
        detect_eol(cow.as_bytes())
    } else {
        detect_eol(&sample[bom_len.min(sample.len())..])
    };
    let cr_only = eol == "CR";

    let mut checkpoints: Vec<(u64, u64)> = Vec::new();
    let start_off = (bom_len as u64).min(size);
    if size <= start_off {
        checkpoints.push((0, start_off));
        return Ok(LargeFileEntry {
            path: path.to_string_lossy().to_string(),
            name: path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "untitled".into()),
            size,
            encoding,
            eol,
            total_lines: 0,
            checkpoints,
        });
    }

    checkpoints.push((0, start_off));
    f.seek(SeekFrom::Start(start_off)).map_err(|e| e.to_string())?;

    let mut buf = vec![0u8; 256 * 1024];
    let mut pos = start_off;
    let mut line_idx: u64 = 0;
    let mut last_was_nl = false;

    if is_utf16(&encoding) {
        let is_le = encoding == "utf-16le";
        let mut carry: Option<u8> = None;
        loop {
            let r = f.read(&mut buf).map_err(|e| e.to_string())?;
            if r == 0 { break; }
            let mut i = 0usize;
            if let Some(prev) = carry.take() {
                let pair = [prev, buf[0]];
                pos += 1;
                i = 1;
                let cu = if is_le { u16::from_le_bytes(pair) } else { u16::from_be_bytes(pair) };
                if cu == 0x000A || (cr_only && cu == 0x000D) {
                    line_idx += 1;
                    last_was_nl = true;
                    if line_idx % LARGE_CHECKPOINT_STRIDE == 0 {
                        checkpoints.push((line_idx, pos));
                    }
                } else {
                    last_was_nl = false;
                }
            }
            while i + 1 < r {
                let pair = [buf[i], buf[i + 1]];
                pos += 2;
                i += 2;
                let cu = if is_le { u16::from_le_bytes(pair) } else { u16::from_be_bytes(pair) };
                if cu == 0x000A || (cr_only && cu == 0x000D) {
                    line_idx += 1;
                    last_was_nl = true;
                    if line_idx % LARGE_CHECKPOINT_STRIDE == 0 {
                        checkpoints.push((line_idx, pos));
                    }
                } else {
                    last_was_nl = false;
                }
            }
            if i < r {
                carry = Some(buf[i]);
                pos += 1;
            }
        }
    } else {
        let delim = if cr_only { b'\r' } else { b'\n' };
        loop {
            let r = f.read(&mut buf).map_err(|e| e.to_string())?;
            if r == 0 { break; }
            for &b in &buf[..r] {
                pos += 1;
                if b == delim {
                    line_idx += 1;
                    last_was_nl = true;
                    if line_idx % LARGE_CHECKPOINT_STRIDE == 0 {
                        checkpoints.push((line_idx, pos));
                    }
                } else {
                    last_was_nl = false;
                }
            }
        }
    }

    let total_lines = if last_was_nl { line_idx } else { line_idx + 1 };
    Ok(LargeFileEntry {
        path: path.to_string_lossy().to_string(),
        name: path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "untitled".into()),
        size,
        encoding,
        eol,
        total_lines,
        checkpoints,
    })
}

fn read_large_lines_from_entry(entry: &LargeFileEntry, start_line: u64, count: usize) -> Result<LargeLinesResult, String> {
    let clamped_count = count.clamp(1, 500);
    if entry.total_lines == 0 || start_line >= entry.total_lines {
        return Ok(LargeLinesResult {
            start_line,
            total_lines: entry.total_lines,
            lines: Vec::new(),
        });
    }
    let cp_idx = match entry.checkpoints.binary_search_by_key(&start_line, |&(ln, _)| ln) {
        Ok(i) => i,
        Err(i) => i.saturating_sub(1),
    };
    let (mut cur_line, mut cur_off) = entry.checkpoints[cp_idx];
    let mut f = std::fs::File::open(&entry.path).map_err(|e| e.to_string())?;
    f.seek(SeekFrom::Start(cur_off)).map_err(|e| e.to_string())?;
    let mut reader = std::io::BufReader::with_capacity(64 * 1024, f);
    let cr_only = entry.eol == "CR";
    let mut raw = Vec::with_capacity(512);

    while cur_line < start_line {
        let n = read_next_encoded_line(&mut reader, &entry.encoding, cr_only, &mut raw).map_err(|e| e.to_string())?;
        if n == 0 { break; }
        cur_off += n as u64;
        cur_line += 1;
    }

    let mut lines = Vec::with_capacity(clamped_count);
    for _ in 0..clamped_count {
        if cur_line >= entry.total_lines { break; }
        let line_off = cur_off;
        let n = read_next_encoded_line(&mut reader, &entry.encoding, cr_only, &mut raw).map_err(|e| e.to_string())?;
        if n == 0 { break; }
        let text = decode_line_slice(&raw, &entry.encoding);
        lines.push(LargeLine {
            line_number: cur_line + 1,
            byte_offset: line_off,
            text,
        });
        cur_off += n as u64;
        cur_line += 1;
    }

    Ok(LargeLinesResult {
        start_line,
        total_lines: entry.total_lines,
        lines,
    })
}

fn line_for_offset_in_entry(entry: &LargeFileEntry, byte_offset: u64) -> Result<u64, String> {
    if entry.total_lines == 0 { return Ok(1); }
    let target = byte_offset.min(entry.size);
    let cp_idx = match entry.checkpoints.binary_search_by_key(&target, |&(_, off)| off) {
        Ok(i) => i,
        Err(i) => i.saturating_sub(1),
    };
    let (mut cur_line, mut cur_off) = entry.checkpoints[cp_idx];
    let mut f = std::fs::File::open(&entry.path).map_err(|e| e.to_string())?;
    f.seek(SeekFrom::Start(cur_off)).map_err(|e| e.to_string())?;
    let mut reader = std::io::BufReader::with_capacity(64 * 1024, f);
    let cr_only = entry.eol == "CR";
    let mut raw = Vec::with_capacity(512);

    while cur_off < target && cur_line + 1 < entry.total_lines {
        let n = read_next_encoded_line(&mut reader, &entry.encoding, cr_only, &mut raw).map_err(|e| e.to_string())?;
        if n == 0 { break; }
        if cur_off + (n as u64) > target {
            break;
        }
        cur_off += n as u64;
        cur_line += 1;
    }
    Ok((cur_line + 1).min(entry.total_lines))
}

#[command]
fn large_open(state: tauri::State<LargeFiles>, path: String, encoding: Option<String>) -> Result<LargeOpenResult, String> {
    let p = std::path::Path::new(&path);
    let entry = index_large_file(p, encoding.as_deref())?;
    add_to_recent_docs(p);
    let res = LargeOpenResult {
        handle: state.next_id.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
        path: entry.path.clone(),
        name: entry.name.clone(),
        size: entry.size,
        encoding: entry.encoding.clone(),
        eol: entry.eol.clone(),
        total_lines: entry.total_lines,
    };
    state.map.lock().map_err(|_| "LargeFiles lock poisoned".to_string())?.insert(res.handle, entry);
    Ok(res)
}

#[command]
fn large_read_lines(state: tauri::State<LargeFiles>, handle: u64, start_line: u64, count: usize) -> Result<LargeLinesResult, String> {
    let guard = state.map.lock().map_err(|_| "LargeFiles lock poisoned".to_string())?;
    let entry = guard.get(&handle).ok_or_else(|| format!("Unknown large file handle {handle}"))?;
    read_large_lines_from_entry(entry, start_line, count)
}

#[command]
fn large_line_for_offset(state: tauri::State<LargeFiles>, handle: u64, byte_offset: u64) -> Result<u64, String> {
    let guard = state.map.lock().map_err(|_| "LargeFiles lock poisoned".to_string())?;
    let entry = guard.get(&handle).ok_or_else(|| format!("Unknown large file handle {handle}"))?;
    line_for_offset_in_entry(entry, byte_offset)
}

#[command]
fn large_close(state: tauri::State<LargeFiles>, handle: u64) -> Result<(), String> {
    state.map.lock().map_err(|_| "LargeFiles lock poisoned".to_string())?.remove(&handle);
    Ok(())
}

#[command]
fn large_read_chunk(path: String, offset: u64, length: usize, encoding: Option<String>) -> Result<LargeChunkResult, String> {
    let mut f = std::fs::File::open(&path).map_err(|e| e.to_string())?;
    let total_size = f.metadata().map_err(|e| e.to_string())?.len();
    let sample_len = (total_size as usize).min(4096);
    let mut sample = vec![0u8; sample_len];
    let sn = f.read(&mut sample).map_err(|e| e.to_string())?;
    sample.truncate(sn);
    let (enc_name, _) = canonical_encoding_and_bom(&sample, encoding.as_deref());

    let clamped_len = length.clamp(1, 256 * 1024);
    let start = offset.min(total_size);
    f.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; clamped_len];
    let n = f.read(&mut buf).map_err(|e| e.to_string())?;
    buf.truncate(n);
    let text = decode_line_slice(&buf, &enc_name);
    Ok(LargeChunkResult {
        offset: start,
        bytes_read: n,
        total_size,
        encoding: enc_name,
        text,
    })
}

fn make_preview(line: &str, match_start: usize, max_chars: usize) -> String {
    let char_count = line.chars().count();
    if char_count <= max_chars {
        return line.to_string();
    }
    let match_char = line[..match_start.min(line.len())].chars().count();
    let half = max_chars / 2;
    let start_char = match_char.saturating_sub(half);
    let end_char = (start_char + max_chars).min(char_count);
    let slice: String = line.chars().skip(start_char).take(end_char - start_char).collect();
    let mut out = String::new();
    if start_char > 0 { out.push('…'); }
    out.push_str(&slice);
    if end_char < char_count { out.push('…'); }
    out
}

#[command]
fn large_search(req: LargeSearchRequest) -> Result<LargeSearchResult, String> {
    let t0 = std::time::Instant::now();
    if req.query.is_empty() {
        return Ok(LargeSearchResult {
            matches: Vec::new(),
            total_matched: 0,
            truncated: false,
            scanned_bytes: 0,
            elapsed_ms: 0,
        });
    }
    let base_pat = if req.regex { req.query.clone() } else { regex::escape(&req.query) };
    let full_pat = if req.whole_word { format!(r"\b(?:{base_pat})\b") } else { base_pat };
    let re = regex::RegexBuilder::new(&full_pat)
        .case_insensitive(!req.case_sensitive)
        .build()
        .map_err(|e| format!("Invalid regex: {e}"))?;

    let mut f = std::fs::File::open(&req.path).map_err(|e| e.to_string())?;
    let total_size = f.metadata().map_err(|e| e.to_string())?.len();
    let sample_len = (total_size as usize).min(64 * 1024);
    let mut sample = vec![0u8; sample_len];
    let sn = f.read(&mut sample).map_err(|e| e.to_string())?;
    sample.truncate(sn);
    let (encoding, bom_len) = canonical_encoding_and_bom(&sample, req.encoding.as_deref());
    let eol = if is_utf16(&encoding) {
        let (cow, _, _) = (if encoding == "utf-16le" { UTF_16LE } else { UTF_16BE }).decode(&sample[bom_len.min(sample.len())..]);
        detect_eol(cow.as_bytes())
    } else {
        detect_eol(&sample[bom_len.min(sample.len())..])
    };
    let cr_only = eol == "CR";

    let start_off = (bom_len as u64).min(total_size);
    f.seek(SeekFrom::Start(start_off)).map_err(|e| e.to_string())?;
    let mut reader = std::io::BufReader::with_capacity(256 * 1024, f);
    let max_results = req.max_results.unwrap_or(500).clamp(1, 2000);
    let min_line = req.start_line.unwrap_or(1).max(1);

    let mut matches = Vec::new();
    let mut total_matched = 0usize;
    let mut truncated = false;
    let mut cur_off = start_off;
    let mut line_no: u64 = 0;
    let mut raw = Vec::with_capacity(1024);

    loop {
        let n = read_next_encoded_line(&mut reader, &encoding, cr_only, &mut raw).map_err(|e| e.to_string())?;
        if n == 0 { break; }
        line_no += 1;
        let line_off = cur_off;
        cur_off += n as u64;
        if line_no < min_line { continue; }
        let line_text = decode_line_slice(&raw, &encoding);
        for m in re.find_iter(&line_text) {
            total_matched += 1;
            if matches.len() < max_results {
                let col = line_text[..m.start()].chars().count() + 1;
                let match_len = m.as_str().chars().count();
                matches.push(LargeSearchMatch {
                    line_number: line_no,
                    byte_offset: line_off,
                    col,
                    match_len,
                    preview: make_preview(&line_text, m.start(), 200),
                });
            } else {
                truncated = true;
                break;
            }
        }
        if truncated { break; }
    }

    Ok(LargeSearchResult {
        matches,
        total_matched,
        truncated,
        scanned_bytes: cur_off,
        elapsed_ms: t0.elapsed().as_millis() as u64,
    })
}

#[command]
fn tail_read_append(path: String, offset: u64, max_bytes: Option<usize>) -> Result<TailAppendResult, String> {
    let mut f = std::fs::File::open(&path).map_err(|e| e.to_string())?;
    let file_size = f.metadata().map_err(|e| e.to_string())?.len();
    let cap = max_bytes.unwrap_or(512 * 1024).clamp(1024, 4 * 1024 * 1024);

    let (rotated, start) = if file_size < offset {
        (true, file_size.saturating_sub(cap as u64))
    } else {
        (false, offset)
    };

    if file_size == start {
        return Ok(TailAppendResult {
            text: String::new(),
            new_offset: start,
            file_size,
            bytes_read: 0,
            rotated,
        });
    }

    f.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
    let to_read = ((file_size - start) as usize).min(cap);
    let mut buf = vec![0u8; to_read];
    let n = f.read(&mut buf).map_err(|e| e.to_string())?;
    buf.truncate(n);

    // Avoid splitting a multi-byte UTF-8 character at the end of a capped read
    let mut valid_len = n;
    if start + (n as u64) < file_size && valid_len > 0 {
        let mut back = 0usize;
        while back < 4 && valid_len > 0 {
            let b = buf[valid_len - 1];
            if (b & 0x80) == 0 {
                break;
            }
            if (b & 0xC0) == 0xC0 {
                // Lead byte: check if complete
                let expected = if (b & 0xE0) == 0xC0 { 2 } else if (b & 0xF0) == 0xE0 { 3 } else { 4 };
                if back + 1 < expected {
                    valid_len -= 1;
                }
                break;
            }
            valid_len -= 1;
            back += 1;
        }
    }

    let text = String::from_utf8_lossy(&buf[..valid_len]).into_owned();
    Ok(TailAppendResult {
        text,
        new_offset: start + (valid_len as u64),
        file_size,
        bytes_read: valid_len,
        rotated,
    })
}

/* ---------- v1.8.0 Longevity: Portable, Profile Validation, Snapshots, Diagnostics ---------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortableStatus {
    pub portable: bool,
    pub reason: Option<String>,
    pub app_dir: String,
    pub exe_dir: String,
    pub writable: bool,
}

#[command]
fn portable_status() -> PortableStatus {
    let (dir, portable, reason) = app_dir_info();
    let ed = exe_dir_opt();
    let writable = ed.as_deref().map(v270::dir_is_writable).unwrap_or(false);
    let exe_dir = ed
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    PortableStatus {
        writable,
        portable,
        reason,
        app_dir: dir.to_string_lossy().to_string(),
        exe_dir,
    }
}

#[command]
fn portable_toggle(enable: bool) -> Result<PortableStatus, String> {
    let ed = exe_dir_opt().ok_or_else(|| "Cannot determine executable directory".to_string())?;
    v270::switch_mode_in(&ed, &fallback_base_dir(), enable)?;
    Ok(portable_status())
}

fn validate_profile_bundle_json(raw: &str) -> Result<serde_json::Value, String> {
    let v: serde_json::Value = serde_json::from_str(raw).map_err(|e| format!("Invalid JSON: {e}"))?;
    let obj = v.as_object().ok_or_else(|| "Profile bundle must be a JSON object".to_string())?;
    if !obj.contains_key("settings") && !obj.contains_key("snippets") && !obj.contains_key("macros") {
        return Err("Profile bundle must contain at least one of: settings, snippets, macros".into());
    }
    Ok(v)
}

fn fnv1a_64_hex(input: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in input.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

fn sanitize_snapshot_id(id: &str) -> Result<&str, String> {
    if id.is_empty() || id.len() > 96 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return Err("Invalid snapshot id".into());
    }
    Ok(id)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotMeta {
    pub id: String,
    pub doc_key: String,
    pub name: String,
    pub path: Option<String>,
    pub reason: String,
    pub created_at: u64,
    pub size: usize,
    pub lines: usize,
    pub encoding: String,
    pub eol: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotFull {
    pub id: String,
    pub doc_key: String,
    pub name: String,
    pub path: Option<String>,
    pub reason: String,
    pub created_at: u64,
    pub size: usize,
    pub lines: usize,
    pub encoding: String,
    pub eol: String,
    pub text: String,
}

const MAX_SNAPSHOTS_PER_DOC: usize = 30;

fn snapshot_create_in(
    base_dir: &std::path::Path,
    doc_key: &str,
    name: &str,
    path: Option<String>,
    text: &str,
    encoding: &str,
    eol: &str,
    reason: &str,
) -> Result<SnapshotMeta, String> {
    let norm_key = doc_key.trim();
    if norm_key.is_empty() {
        return Err("doc_key must not be empty".into());
    }
    let bucket = base_dir.join(fnv1a_64_hex(&norm_key.to_lowercase()));
    std::fs::create_dir_all(&bucket).map_err(|e| e.to_string())?;
    let ts = now_ms();
    let clean_reason: String = reason
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(24)
        .collect();
    let r = if clean_reason.is_empty() { "manual".to_string() } else { clean_reason };
    let mut id = format!("{ts}_{r}");
    let mut target = bucket.join(format!("{id}.json"));
    let mut suffix = 1u32;
    while target.exists() {
        id = format!("{ts}_{r}_{suffix}");
        target = bucket.join(format!("{id}.json"));
        suffix += 1;
    }
    let lines = if text.is_empty() { 0 } else { text.split('\n').count() };
    let full = SnapshotFull {
        id: id.clone(),
        doc_key: norm_key.to_string(),
        name: name.to_string(),
        path: path.clone(),
        reason: r.clone(),
        created_at: ts,
        size: text.len(),
        lines,
        encoding: encoding.to_string(),
        eol: eol.to_string(),
        text: text.to_string(),
    };
    let json = serde_json::to_string(&full).map_err(|e| e.to_string())?;
    std::fs::write(&target, json.as_bytes()).map_err(|e| e.to_string())?;

    // Prune oldest beyond MAX_SNAPSHOTS_PER_DOC
    if let Ok(rd) = std::fs::read_dir(&bucket) {
        let mut files: Vec<std::path::PathBuf> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("json"))
            .collect();
        files.sort();
        if files.len() > MAX_SNAPSHOTS_PER_DOC {
            let remove_n = files.len() - MAX_SNAPSHOTS_PER_DOC;
            for old in files.into_iter().take(remove_n) {
                let _ = std::fs::remove_file(old);
            }
        }
    }

    Ok(SnapshotMeta {
        id: full.id,
        doc_key: full.doc_key,
        name: full.name,
        path: full.path,
        reason: full.reason,
        created_at: full.created_at,
        size: full.size,
        lines: full.lines,
        encoding: full.encoding,
        eol: full.eol,
    })
}

fn snapshot_list_in(base_dir: &std::path::Path, doc_key: Option<&str>) -> Result<Vec<SnapshotMeta>, String> {
    if !base_dir.exists() {
        return Ok(Vec::new());
    }
    let dirs: Vec<std::path::PathBuf> = match doc_key {
        Some(k) if !k.trim().is_empty() => {
            let d = base_dir.join(fnv1a_64_hex(&k.trim().to_lowercase()));
            if d.is_dir() { vec![d] } else { Vec::new() }
        }
        _ => std::fs::read_dir(base_dir)
            .map_err(|e| e.to_string())?
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect(),
    };
    let mut out = Vec::new();
    for d in dirs {
        let Ok(rd) = std::fs::read_dir(&d) else { continue; };
        for entry in rd.flatten() {
            let p = entry.path();
            if p.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            if let Ok(raw) = std::fs::read_to_string(&p) {
                if let Ok(meta) = serde_json::from_str::<SnapshotMeta>(&raw) {
                    out.push(meta);
                }
            }
        }
    }
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| b.id.cmp(&a.id)));
    if out.len() > 200 {
        out.truncate(200);
    }
    Ok(out)
}

fn snapshot_read_in(base_dir: &std::path::Path, doc_key: &str, id: &str) -> Result<SnapshotFull, String> {
    let safe_id = sanitize_snapshot_id(id)?;
    let bucket = base_dir.join(fnv1a_64_hex(&doc_key.trim().to_lowercase()));
    let p = bucket.join(format!("{safe_id}.json"));
    let raw = std::fs::read_to_string(&p).map_err(|e| e.to_string())?;
    serde_json::from_str::<SnapshotFull>(&raw).map_err(|e| e.to_string())
}

fn snapshot_delete_in(base_dir: &std::path::Path, doc_key: &str, id: &str) -> Result<(), String> {
    let safe_id = sanitize_snapshot_id(id)?;
    let bucket = base_dir.join(fnv1a_64_hex(&doc_key.trim().to_lowercase()));
    let p = bucket.join(format!("{safe_id}.json"));
    if p.exists() {
        std::fs::remove_file(&p).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[command]
fn snapshot_create(
    doc_key: String,
    name: String,
    path: Option<String>,
    text: String,
    encoding: String,
    eol: String,
    reason: String,
) -> Result<SnapshotMeta, String> {
    snapshot_create_in(&snapshots_dir(), &doc_key, &name, path, &text, &encoding, &eol, &reason)
}

#[command]
fn snapshot_list(doc_key: Option<String>) -> Result<Vec<SnapshotMeta>, String> {
    snapshot_list_in(&snapshots_dir(), doc_key.as_deref())
}

#[command]
fn snapshot_read(doc_key: String, id: String) -> Result<SnapshotFull, String> {
    snapshot_read_in(&snapshots_dir(), &doc_key, &id)
}

#[command]
fn snapshot_delete(doc_key: String, id: String) -> Result<(), String> {
    snapshot_delete_in(&snapshots_dir(), &doc_key, &id)
}

fn count_files_recursive(dir: &std::path::Path, ext_filter: Option<&str>) -> usize {
    if !dir.is_dir() {
        return 0;
    }
    let mut total = 0usize;
    let Ok(rd) = std::fs::read_dir(dir) else { return 0; };
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            total += count_files_recursive(&p, ext_filter);
        } else if p.is_file() {
            match ext_filter {
                Some(ext) => {
                    if p.extension().and_then(|s| s.to_str()).map(|s| s.eq_ignore_ascii_case(ext)).unwrap_or(false) {
                        total += 1;
                    }
                }
                None => total += 1,
            }
        }
    }
    total
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsInfo {
    pub version: String,
    pub api_version: String,
    pub platform: String,
    pub arch: String,
    pub portable: bool,
    pub portable_reason: Option<String>,
    pub exe_dir: String,
    pub app_dir: String,
    pub settings_path: String,
    pub crash_dir: String,
    pub plugins_dir: String,
    pub snapshots_dir: String,
    pub backups_dir: String,
    pub crash_count: usize,
    pub plugin_count: usize,
    pub snapshot_count: usize,
    pub backup_count: usize,
    pub settings_bytes: u64,
}

#[command]
fn diagnostics_info() -> Result<DiagnosticsInfo, String> {
    let (dir, portable, portable_reason) = app_dir_info();
    let exe_dir = exe_dir_opt().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
    let sp = settings_path();
    let cd = crash_dir();
    let pd = plugins_dir_path();
    let sd = snapshots_dir();
    let bd = backups_dir();
    let settings_bytes = std::fs::metadata(&sp).map(|m| m.len()).unwrap_or(0);
    Ok(DiagnosticsInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        api_version: "1.0.0".to_string(),
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        portable,
        portable_reason,
        exe_dir,
        app_dir: dir.to_string_lossy().to_string(),
        settings_path: sp.to_string_lossy().to_string(),
        crash_dir: cd.to_string_lossy().to_string(),
        plugins_dir: pd.to_string_lossy().to_string(),
        snapshots_dir: sd.to_string_lossy().to_string(),
        backups_dir: bd.to_string_lossy().to_string(),
        crash_count: count_files_recursive(&cd, None),
        plugin_count: count_files_recursive(&pd, Some("js")),
        snapshot_count: count_files_recursive(&sd, Some("json")),
        backup_count: count_files_recursive(&bd, None),
        settings_bytes,
    })
}

#[command]
fn open_app_dir() -> Result<(), String> {
    let d = app_dir();
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        std::process::Command::new("explorer").arg(&d).spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[command]
fn reset_settings_file() -> Result<(), String> {
    let sp = settings_path();
    if sp.exists() {
        std::fs::remove_file(&sp).map_err(|e| e.to_string())?;
    }
    Ok(())
}


/* ---------- v2.6.2 Cross-Platform Window Geometry & Maximized State Persistence ---------- */

const MIN_WIN_W: u32 = 640;
const MIN_WIN_H: u32 = 420;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WindowGeometryState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct MonitorRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

fn window_state_path_in(dir: &std::path::Path) -> std::path::PathBuf {
    dir.join("window-state.json")
}

fn load_window_state_in(dir: &std::path::Path) -> Option<WindowGeometryState> {
    let raw = std::fs::read_to_string(window_state_path_in(dir)).ok()?;
    serde_json::from_str::<WindowGeometryState>(&raw).ok()
}

fn save_window_state_in(dir: &std::path::Path, state: &WindowGeometryState) -> Result<(), String> {
    let _ = std::fs::create_dir_all(dir);
    let json = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    std::fs::write(window_state_path_in(dir), json).map_err(|e| e.to_string())
}

/// Validates and clamps saved window geometry against currently connected monitors.
/// Returns None if the saved position is completely off-screen (caller should center).
pub fn sanitize_window_state(
    st: &WindowGeometryState,
    monitors: &[MonitorRect],
) -> Option<WindowGeometryState> {
    let mut w = st.width.max(MIN_WIN_W);
    let mut h = st.height.max(MIN_WIN_H);
    if monitors.is_empty() {
        return Some(WindowGeometryState {
            x: st.x,
            y: st.y,
            width: w,
            height: h,
            maximized: st.maximized,
        });
    }
    let wx1 = st.x as i64;
    let wy1 = st.y as i64;
    let wx2 = wx1 + (w as i64);
    let wy2 = wy1 + (h as i64);

    // Require at least a 100x50 visible overlap with at least one connected monitor
    let mut matched: Option<MonitorRect> = None;
    for m in monitors {
        let mx1 = m.x as i64;
        let my1 = m.y as i64;
        let mx2 = mx1 + (m.width as i64);
        let my2 = my1 + (m.height as i64);
        let ox = (wx2.min(mx2) - wx1.max(mx1)).max(0);
        let oy = (wy2.min(my2) - wy1.max(my1)).max(0);
        if ox >= 100 && oy >= 50 {
            matched = Some(*m);
            break;
        }
    }
    let mon = matched?;
    if mon.width >= MIN_WIN_W {
        w = w.min(mon.width);
    }
    if mon.height >= MIN_WIN_H {
        h = h.min(mon.height);
    }
    Some(WindowGeometryState {
        x: st.x,
        y: st.y,
        width: w,
        height: h,
        maximized: st.maximized,
    })
}

static LAST_WINDOW_STATE: std::sync::OnceLock<Mutex<Option<WindowGeometryState>>> = std::sync::OnceLock::new();
static WINDOW_STATE_DIRTY_AT: std::sync::OnceLock<Mutex<Option<std::time::Instant>>> = std::sync::OnceLock::new();

fn flush_window_state_now() {
    if let Some(lock) = LAST_WINDOW_STATE.get() {
        if let Ok(g) = lock.lock() {
            if let Some(st) = g.as_ref() {
                let _ = save_window_state_in(&app_dir(), st);
            }
        }
    }
    if let Some(dl) = WINDOW_STATE_DIRTY_AT.get() {
        if let Ok(mut dg) = dl.lock() {
            *dg = None;
        }
    }
}

fn capture_main_window_state(win: &tauri::WebviewWindow) {
    let is_min = win.is_minimized().unwrap_or(false);
    if is_min {
        return;
    }
    let is_max = win.is_maximized().unwrap_or(false);
    let lock = LAST_WINDOW_STATE.get_or_init(|| Mutex::new(None));
    if let Ok(mut g) = lock.lock() {
        if is_max {
            if let Some(prev) = g.as_mut() {
                prev.maximized = true;
            } else {
                *g = Some(WindowGeometryState {
                    x: 100,
                    y: 100,
                    width: 1100,
                    height: 720,
                    maximized: true,
                });
            }
        } else if let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) {
            if size.width >= MIN_WIN_W && size.height >= MIN_WIN_H {
                *g = Some(WindowGeometryState {
                    x: pos.x,
                    y: pos.y,
                    width: size.width,
                    height: size.height,
                    maximized: false,
                });
            }
        }
    }
    let dl = WINDOW_STATE_DIRTY_AT.get_or_init(|| Mutex::new(None));
    if let Ok(mut dg) = dl.lock() {
        *dg = Some(std::time::Instant::now());
    }
}

fn restore_saved_window_state(win: &tauri::WebviewWindow) {
    let Some(saved) = load_window_state_in(&app_dir()) else {
        return;
    };
    let monitors: Vec<MonitorRect> = win
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|m| {
            let p = m.position();
            let s = m.size();
            MonitorRect {
                x: p.x,
                y: p.y,
                width: s.width,
                height: s.height,
            }
        })
        .collect();

    if let Some(valid) = sanitize_window_state(&saved, &monitors) {
        let _ = win.set_position(tauri::PhysicalPosition::new(valid.x, valid.y));
        let _ = win.set_size(tauri::PhysicalSize::new(valid.width, valid.height));
        let _ = win.set_position(tauri::PhysicalPosition::new(valid.x, valid.y));
        if valid.maximized {
            let _ = win.maximize();
        }
        let lock = LAST_WINDOW_STATE.get_or_init(|| Mutex::new(None));
        if let Ok(mut g) = lock.lock() {
            *g = Some(valid);
        }
    } else {
        let w = saved.width.max(MIN_WIN_W);
        let h = saved.height.max(MIN_WIN_H);
        let _ = win.set_size(tauri::PhysicalSize::new(w, h));
        let _ = win.center();
        if saved.maximized {
            let _ = win.maximize();
        }
    }
}

pub fn run() {
    // crash report writer (Rust panics)
    std::panic::set_hook(Box::new(|info| {
        let bt = std::backtrace::Backtrace::force_capture();
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let name = format!("crash-{ts}.txt");
        let _ = std::fs::create_dir_all(crash_dir());
        let _ = std::fs::write(crash_dir().join(&name), format!("HexPad panic\n\n{info}\n\nBacktrace:\n{bt}"));
        let _ = std::fs::write(panic_flag(), name);
    }));
    // v2.6.1: Evaluate previous-session boot state BEFORE starting this process's heartbeat
    // (prevents fresh installs / updates from falsely detecting our own heartbeat as a crash!)
    let initial_boot = evaluate_boot_state_in(&app_dir());
    // heartbeat for hard-kill detection
    std::thread::spawn(|| {
        loop {
            let _ = std::fs::write(heartbeat_path(), b"1");
            std::thread::sleep(std::time::Duration::from_secs(5));
        }
    });

    let launch: Vec<String> = std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with('-') && std::path::Path::new(a).exists())
        .collect();

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
            let paths: Vec<String> = argv.into_iter().skip(1).filter(|a| !a.starts_with('-')).collect();
            if !paths.is_empty() {
                let _ = app.emit("hexpad://open-paths", paths);
            }
        }))
        .manage(LaunchPaths(Mutex::new(launch)))
        .manage(Watchers(Mutex::new(HashMap::new())))
        .manage(TrayState(Mutex::new(None)))
        .manage(LargeFiles::new())
        .manage(InitialBootState(Mutex::new(Some(initial_boot))))
        .setup(|app| {
            if let Some(main_win) = app.get_webview_window("main") {
                restore_saved_window_state(&main_win);
                let win_clone = main_win.clone();
                main_win.on_window_event(move |ev| {
                    if matches!(ev, tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Moved(_)) {
                        capture_main_window_state(&win_clone);
                    }
                });
                // Lightweight debounced writer for window-state.json (every 400ms when dirty)
                std::thread::spawn(|| {
                    loop {
                        std::thread::sleep(std::time::Duration::from_millis(250));
                        let should_flush = WINDOW_STATE_DIRTY_AT
                            .get()
                            .and_then(|l| l.lock().ok())
                            .and_then(|g| *g)
                            .map(|t| t.elapsed() >= std::time::Duration::from_millis(400))
                            .unwrap_or(false);
                        if should_flush {
                            flush_window_state_now();
                        }
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_file,
            pick_open_file_path, open_path, open_path_with_encoding, save_file, save_file_as, export_text_file,
            read_hex, write_hex, confirm_action, show_info,
            load_settings, save_settings,
            save_session, load_session,
            write_backup, load_backup, delete_backup, prune_backups,
            snippets_load, snippets_save,
            context_menu_installed, install_context_menu, uninstall_context_menu,
            get_launch_paths, exit_app,
            watch_file, unwatch_file,
            pick_folder, search_in_files, replace_in_files,
            set_tray, flag_js_crash, boot_state, open_crash_dir,
            assoc_list, assoc_set,
            plugins_list, plugins_read, plugins_dir_open,
            fs_list_dir, fs_walk_files, workspace_save, workspace_load,
            workspace_list, workspace_delete, export_bundle, import_bundle,
            git_repo_root, git_status, git_diff_lines,
            stat_file, open_file_path_only, open_new_window,
            large_open, large_read_lines, large_line_for_offset, large_close, large_read_chunk,
            large_search, tail_read_append,
            portable_status, portable_toggle,
            v270::portable_create_copy, v270::portable_open_folder, v270::plugin_storage_load, v270::plugin_storage_save,
            v270::plugin_import_text, v270::plugin_export_text, v230::plugin_update_single, v230::plugin_catalog_i18n,
            snapshot_create, snapshot_list, snapshot_read, snapshot_delete,
            diagnostics_info, open_app_dir, reset_settings_file, validate_profile_bundle,
            v210::git_diff_hunks, v210::git_line_blame,
            v230::plugin_dir_path, v230::plugin_list_installed, v230::plugin_read_entry, v230::plugin_read_asset,
            v230::plugin_list_catalog, v230::plugin_install_from_catalog,
            v230::plugin_install_from_folder_or_file, v230::plugin_pick_package,
            v230::plugin_set_enabled, v230::plugin_uninstall,
            v230::plugin_invoke_helper, v230::plugin_invoke_helper_async, v230::plugin_file_dialog, v230::snip_start, v230::snip_get_monitor_meta, v230::snip_get_monitor_image, v230::snip_commit_crop, v230::snip_cancel, v230::snip_take_result
        ])
        .build(tauri::generate_context!())
        .expect("error while building HexPad")
        .run(|_app_handle, event| {
            match event {
                tauri::RunEvent::ExitRequested { api, .. } => {
                    if v230::is_snip_active() {
                        api.prevent_exit();
                    }
                }
                tauri::RunEvent::Exit => {
                    flush_window_state_now();
                    write_clean_exit_marker();
                }
                _ => {}
            }
        });
}

/* ---------- hardening gate: test suite (cargo test) ---------- */

#[cfg(test)]
mod tests {
    use super::*;

    fn tmpdir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("hexpad-test-{}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn encoding_roundtrips() {
        let text = "aäöüß\r\nline2\r\nq";
        for enc in ["utf-8", "utf-8-bom", "utf-16le", "utf-16be", "windows-1252"] {
            for eol in ["LF", "CRLF"] {
                let bytes = encode_bytes(text, enc, eol).unwrap();
                let (e, bom, name) = detect_encoding(&bytes);
                assert_eq!(name, enc, "detection mismatch for {enc}");
                let (cow, _, _) = e.decode(&bytes[bom.min(bytes.len())..]);
                assert_eq!(cow.replace('\r', ""), text.replace('\r', ""), "roundtrip mismatch {enc}/{eol}");
            }
        }
    }

    #[test]
    fn encoding_save_as_latin1_roundtrip_v263() {
        let sample = "Grüße äöü\nLatin-1";
        for eol in ["CRLF", "LF", "CR"] {
            let bytes = encode_bytes(sample, "iso-8859-1", eol).unwrap();
            assert!(bytes.contains(&0xFC), "ü must be a single Latin-1 byte");
            let (decoded, canon) = decode_bytes_with_encoding(&bytes, "iso-8859-1");
            assert_eq!(canon, "iso-8859-1");
            assert_eq!(decoded.replace("\r\n", "\n").replace('\r', "\n"), sample);
        }
        // 0x80 is a C1 control in Latin-1 but the Euro sign in Windows-1252
        let l1 = encode_bytes("\u{80}", "iso-8859-1", "LF").unwrap();
        assert_eq!(l1, vec![0x80]);
        let (d, _) = decode_bytes_with_encoding(&[0x80], "iso-8859-1");
        assert_eq!(d, "\u{80}");
        for enc in ["utf-8", "utf-8-bom", "utf-16le", "utf-16be", "windows-1252", "iso-8859-1"] {
            let bytes = encode_bytes("HexPad äöü", enc, "CRLF").unwrap();
            let (d, c) = decode_bytes_with_encoding(&bytes, enc);
            assert_eq!(c, enc);
            assert_eq!(d.replace("\r\n", "\n"), "HexPad äöü");
        }
    }

    #[test]
    fn detect_eol_counts() {
        assert_eq!(detect_eol(b"a\r\nb\r\nc"), "CRLF");
        assert_eq!(detect_eol(b"a\nb\nc"), "LF");
        assert_eq!(detect_eol(b"a\rb\rc"), "CR");
        assert_eq!(detect_eol(b"a\r\nb\nc"), "CRLF"); // majority
    }

    #[test]
    fn encoding_all_five_and_three_eols_roundtrip() {
        let sample = "Hallo äöüß €\nZeile 2\nEnde";
        for enc in ["utf-8", "utf-8-bom", "utf-16le", "utf-16be", "windows-1252"] {
            for eol in ["CRLF", "LF", "CR"] {
                let bytes = encode_bytes(sample, enc, eol).unwrap();
                let (decoded, canon) = decode_bytes_with_encoding(&bytes, enc);
                assert_eq!(canon, enc);
                assert_eq!(detect_eol(decoded.as_bytes()), eol, "eol mismatch for {enc}/{eol}");
                let norm = decoded.replace("\r\n", "\n").replace('\r', "\n");
                assert_eq!(norm, sample, "roundtrip mismatch for {enc}/{eol}");
            }
        }
        // Verify ANSI alias maps to windows-1252 and encodes Euro sign as 0x80
        let ansi = encode_bytes("€äöü", "ansi", "LF").unwrap();
        assert_eq!(ansi[0], 0x80);
        let (dec, canon) = decode_bytes_with_encoding(&ansi, "windows-1252");
        assert_eq!(canon, "windows-1252");
        assert_eq!(dec, "€äöü");
    }

    #[test]
    fn fold_map_invariants() {
        for s in ["İstanbul", "STRASSE straße", "abc", "ÄÖÜ", ""] {
            let (folded, map) = fold_with_map(s);
            assert_eq!(folded.len(), map.len(), "map length must match folded length");
            // monotone non-decreasing offsets
            for w in 1..map.len() {
                assert!(map[w - 1] <= map[w], "map must be monotone");
            }
        }
        // İ folds to 2 code units mapping to one source offset
        let (f, m) = fold_with_map("İ");
        assert_eq!(f.chars().count(), 2);
        assert_eq!(m.len(), f.len());
    }

    #[test]
    fn ci_positions_whole_codepoints() {
        let mut pos = Vec::new();
        push_line_positions("X İ y", 0, "i", "i", false, &mut pos);
        assert_eq!(pos.len(), 1);
        assert_eq!(pos[0], (2, 4)); // İ = bytes 2..4 (C4 B0) — exactly the code point
        let mut p2 = Vec::new();
        push_line_positions("Straße STRASSE", 0, "strasse", "strasse", false, &mut p2);
        assert_eq!(p2.len(), 2); // ß folds to ss → BOTH words match
        assert_eq!(p2[0], (0, 7)); // "Straße" is 7 bytes (ß is 2)
        assert_eq!(p2[1], (8, 15));
    }

    #[test]
    fn boot_state_fresh_clean_and_crash() {
        let d = tmpdir("boot-state");
        std::fs::create_dir_all(&d).unwrap();
        // Fresh install (empty dir) must NEVER trigger Safe Mode
        let b1 = evaluate_boot_state_in(&d);
        assert!(!b1.crashed, "fresh boot must not report crash");
        // Clean exit marker overrides recent heartbeat
        std::fs::write(d.join("heartbeat"), b"1").unwrap();
        std::fs::write(d.join("clean.exit"), b"1").unwrap();
        let b2 = evaluate_boot_state_in(&d);
        assert!(!b2.crashed, "clean.exit must prevent Safe Mode");
        // Recent heartbeat without clean.exit -> genuine crash detected
        std::fs::write(d.join("heartbeat"), b"1").unwrap();
        let b3 = evaluate_boot_state_in(&d);
        assert!(b3.crashed, "unclean recent heartbeat must report crash");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn fold_extra_table() {
        assert_eq!(fold_plain("ß"), "ss");
        assert_eq!(fold_plain("ẞ"), "ss"); // capital sharp s: lowercase → ß → ss
        assert_eq!(fold_plain("ς"), "σ");
        assert_eq!(fold_plain("ﬁ"), "fi");
        assert_eq!(fold_plain("Straße"), fold_plain("STRASSE"));
    }

    #[test]
    fn detects_bomless_utf16() {
        let text = "Hello BOM-less world";
        let le: Vec<u8> = text.encode_utf16().flat_map(u16::to_le_bytes).collect();
        assert_eq!(detect_encoding(&le).2, "utf-16le");
        let be: Vec<u8> = text.encode_utf16().flat_map(u16::to_be_bytes).collect();
        assert_eq!(detect_encoding(&be).2, "utf-16be");
    }

    #[test]
    fn search_continuation_no_duplicates() {
        let dir = tmpdir("cont");
        for i in 0..3 {
            let content = "needle\n".repeat(300);
            std::fs::write(dir.join(format!("f{i}.txt")), content).unwrap();
        }
        let root = dir.to_string_lossy().to_string();
        let r1 = search_files_core(&root, "needle", true, 0);
        assert_eq!(r1.matches.len(), SEARCH_MAX_RESULTS);
        let skip = r1.next_skip.expect("must be continuable");
        let r2 = search_files_core(&root, "needle", true, skip);
        // disjoint file sets → no duplicated matches
        let s1: std::collections::HashSet<_> = r1.matches.iter().map(|m| m.path.clone()).collect();
        let s2: std::collections::HashSet<_> = r2.matches.iter().map(|m| m.path.clone()).collect();
        assert!(s1.is_disjoint(&s2), "continuation must not repeat files");
        assert_eq!(r2.matches.len(), 300);
        assert!(r2.next_skip.is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn replace_preserves_bytes_except_spans() {
        let dir = tmpdir("repl");
        let path = dir.join("a.txt");
        std::fs::write(&path, b"\xEF\xBB\xBFfoo\r\nbar foo\r\n").unwrap();
        let root = dir.to_string_lossy().to_string();
        let r = replace_files_core(&root, "foo", "BAZ", true).unwrap();
        assert_eq!(r.results.len(), 1);
        assert_eq!(r.results[0].count, 2);
        assert!(r.skipped.is_empty());
        let out = std::fs::read(&path).unwrap();
        assert_eq!(out, b"\xEF\xBB\xBFBAZ\r\nbar BAZ\r\n"); // BOM + CRLF byte-identical
        let _ = std::fs::remove_dir_all(&dir);
    }
    
    #[test]
    #[cfg(windows)]
    fn assoc_roundtrip() {
        let hkcu = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
        let pre_existing = assoc_prog_id_registered(&hkcu);
        let ext = format!("hxpt{}", std::process::id());
        let _ = assoc_set(ext.clone(), false);
        assert!(!ext_claimed(&hkcu, &ext));
        assoc_set(ext.clone(), true).unwrap();
        assert!(ext_claimed(&hkcu, &ext));
        assoc_set(ext.clone(), false).unwrap();
        assert!(!ext_claimed(&hkcu, &ext));
        // cleanup: throwaway ext key + ProgID (only if the test created it)
        let _ = hkcu.delete_subkey_all(format!(r"Software\Classes\.{}", ext));
        if !pre_existing {
            let _ = hkcu.delete_subkey_all(r"Software\Classes\HexPad.Document");
        }
    }

    #[test]
    fn plugins_dir_safe() {
        let _ = std::fs::create_dir_all(plugins_dir_path());
        let list = plugins_list().unwrap();
        assert!(list.iter().all(|p| p.name.ends_with(".js")));
        assert!(plugins_read("../settings.json".into()).is_err());
        assert!(plugins_read("a/b.js".into()).is_err());
    }
    
    #[test]
    fn porcelain_parser() {
        // concat! keeps the leading status columns, which a "\"-continued string literal would strip.
        let sample = concat!(
            " M src/main.rs\n",
            "A  new.txt\n",
            "?? scratch/\n",
            " R old.rs -> new.rs\n",
            " D gone.md\n",
            "xy",
        );
        let files = parse_porcelain(sample);
        let statuses: Vec<(&str, &str)> = files.iter().map(|f| (f.path.as_str(), f.status.as_str())).collect();
        assert_eq!(statuses, vec![
            ("src/main.rs", "M"),
            ("new.txt", "A"),
            ("scratch/", "??"),
            ("new.rs", "R"),
            ("gone.md", "D"),
        ]);
    }

    #[test]
    fn diff_hunk_parser() {
        let sample = "@@ -10,3 +10,2 @@ fn a()\n\
                     @@ -40,0 +41,5 @@ fn b()\n\
                     @@ -99,7 +100,0 @@ fn c()\n";
        let lines = parse_diff_hunks(sample);
        assert_eq!(lines, vec![10, 11, 41, 42, 43, 44, 45]); // +10,2 and +41,5; count-0 hunk skipped
    }

    #[test]
    fn workspace_roundtrip() {
        let name = format!("ws{}", std::process::id());
        workspace_save(name.clone(), "{\"v\":4}".into()).unwrap();
        assert_eq!(workspace_load(name.clone()).unwrap().unwrap(), "{\"v\":4}");
        assert!(workspace_list().iter().any(|w| w.name == name));
        workspace_delete(name.clone()).unwrap();
        assert!(workspace_load(name.clone()).unwrap().is_none());
    }

    #[test]
    fn fs_listing_sorted_dirs_first() {
        let dir = tmpdir("lsort");
        std::fs::write(dir.join("z.txt"), b"x").unwrap();
        std::fs::write(dir.join("a.txt"), b"x").unwrap();
        std::fs::create_dir(dir.join("mdir")).unwrap();
        let list = fs_list_dir(dir.to_string_lossy().to_string()).unwrap();
        let names: Vec<&str> = list.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["mdir", "a.txt", "z.txt"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn atomic_save_creates_and_overwrites() {
        let dir = tmpdir("atomic");
        let file = dir.join("note.txt");
        write_file_atomic(&file, b"first version").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"first version");
        write_file_atomic(&file, b"second version!").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"second version!");
        // No leftover .part files
        let leftovers: Vec<_> = std::fs::read_dir(&dir).unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".part"))
            .collect();
        assert!(leftovers.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn workspace_name_preserves_safe_unicode_and_blocks_traversal() {
        assert_eq!(sanitize_workspace_name("  Büro Projekt_1-2  ", 60), "Büro Projekt_1-2");
        assert_eq!(sanitize_workspace_name("a   b", 60), "a b");
        assert_eq!(sanitize_workspace_name("../../etc/passwd", 60), "etcpasswd");
        assert_eq!(sanitize_workspace_name("CON", 60), "");
        assert_eq!(sanitize_workspace_name("...", 60), "");
        let name = format!("Büro Test-{}", std::process::id());
        workspace_save(name.clone(), r#"{"v":4}"#.into()).unwrap();
        assert_eq!(workspace_load(name.clone()).unwrap().unwrap(), r#"{"v":4}"#);
        workspace_delete(name.clone()).unwrap();
        assert!(workspace_load(name).unwrap().is_none());
    }

    #[test]
    fn win32_wide_path_encodes_unicode_and_rejects_invalid() {
        assert!(encode_win32_wide_path(std::path::Path::new("")).is_none());
        assert!(encode_win32_wide_path(std::path::Path::new("bad\0path.txt")).is_none());
        let p = std::path::Path::new(r"C:\Users\example\Büro\Notizen.md");
        let wide = encode_win32_wide_path(p).expect("valid unicode path");
        assert_eq!(*wide.last().unwrap(), 0u16);
        let decoded = String::from_utf16(&wide[..wide.len() - 1]).unwrap();
        assert_eq!(decoded, r"C:\Users\example\Büro\Notizen.md");
    }

    #[test]
    fn settings_v14_defaults_and_serde() {
        let def = Settings::default();
        assert!(!def.git_gutter);
        assert!(def.disk_diff_gutter);
        let parsed: Settings = serde_json::from_str(r#"{"gitGutter":true,"diskDiffGutter":false}"#).unwrap();
        assert!(parsed.git_gutter);
        assert!(!parsed.disk_diff_gutter);
    }

    #[test]
    fn settings_v15_theme_fields_default_and_roundtrip() {
        let def = Settings::default();
        assert_eq!(def.accent_color, "");
        assert_eq!(def.custom_theme_json, "");

        // Backwards compatibility: older JSON without v1.5 fields deserializes cleanly
        let legacy: Settings = serde_json::from_str(r#"{"theme":"dark","tabSize":2}"#).unwrap();
        assert_eq!(legacy.theme, "dark");
        assert_eq!(legacy.tab_size, 2);
        assert_eq!(legacy.accent_color, "");
        assert_eq!(legacy.custom_theme_json, "");

        // Full v1.5 round-trip
        let mut s = Settings::default();
        s.theme = "catppuccin-mocha".into();
        s.accent_color = "#10b981".into();
        s.custom_theme_json = r##"{"id":"custom","name":"My Theme","base":"dark","vars":{"--bg":"#101018"}}"##.into();
        let json = serde_json::to_string(&s).unwrap();
        assert!(json.contains("accentColor"));
        assert!(json.contains("customThemeJson"));
        let back: Settings = serde_json::from_str(&json).unwrap();
        assert_eq!(back.theme, "catppuccin-mocha");
        assert_eq!(back.accent_color, "#10b981");
        assert_eq!(back.custom_theme_json, s.custom_theme_json);
    }

    #[test]
    fn large_file_index_and_read_lines_utf8_and_utf16() {
        let dir = tmpdir("large-idx");
        // UTF-8 file with 2500 lines (crosses multiple 1024-line checkpoints)
        let p_utf8 = dir.join("big.log");
        let mut content = String::new();
        for i in 1..=2500 {
            content.push_str(&format!("2026-12-27T10:00:{:02} INFO Line number {i}\n", i % 60));
        }
        std::fs::write(&p_utf8, content.as_bytes()).unwrap();
        let entry = index_large_file(&p_utf8, None).unwrap();
        assert_eq!(entry.total_lines, 2500);
        assert_eq!(entry.encoding, "utf-8");
        assert!(entry.checkpoints.len() >= 3);

        let page1 = read_large_lines_from_entry(&entry, 0, 5).unwrap();
        assert_eq!(page1.lines.len(), 5);
        assert_eq!(page1.lines[0].line_number, 1);
        assert!(page1.lines[0].text.contains("Line number 1"));

        let page_mid = read_large_lines_from_entry(&entry, 2047, 5).unwrap();
        assert_eq!(page_mid.lines.len(), 5);
        assert_eq!(page_mid.lines[0].line_number, 2048);
        assert!(page_mid.lines[0].text.contains("Line number 2048"));

        let ln_from_off = line_for_offset_in_entry(&entry, page_mid.lines[2].byte_offset + 5).unwrap();
        assert_eq!(ln_from_off, 2050);

        // Chunk read
        let chunk = large_read_chunk(p_utf8.to_string_lossy().into_owned(), page_mid.lines[0].byte_offset, 64, None).unwrap();
        assert!(chunk.text.contains("Line number 2048"));

        // UTF-16 LE file
        let p_u16 = dir.join("big-u16.txt");
        let u16_bytes = encode_bytes("Alpha äöü\nBeta 2\nGamma 3\n", "utf-16le", "LF").unwrap();
        std::fs::write(&p_u16, &u16_bytes).unwrap();
        let e16 = index_large_file(&p_u16, None).unwrap();
        assert_eq!(e16.encoding, "utf-16le");
        assert_eq!(e16.total_lines, 3);
        let l16 = read_large_lines_from_entry(&e16, 0, 10).unwrap();
        assert_eq!(l16.lines.len(), 3);
        assert_eq!(l16.lines[0].text, "Alpha äöü");
        assert_eq!(l16.lines[2].text, "Gamma 3");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn large_file_utf8_bom_and_ansi_decoding() {
        let dir = tmpdir("large-enc");
        let p_bom = dir.join("bom.txt");
        let bom_bytes = encode_bytes("First äöü\r\nSecond line\r\n", "utf-8-bom", "CRLF").unwrap();
        std::fs::write(&p_bom, &bom_bytes).unwrap();
        let e_bom = index_large_file(&p_bom, None).unwrap();
        assert_eq!(e_bom.encoding, "utf-8-bom");
        assert_eq!(e_bom.eol, "CRLF");
        assert_eq!(e_bom.total_lines, 2);
        let r_bom = read_large_lines_from_entry(&e_bom, 0, 5).unwrap();
        assert_eq!(r_bom.lines[0].text, "First äöü");

        let p_ansi = dir.join("ansi.txt");
        let ansi_bytes = encode_bytes("Grüße aus München\nZeile 2\n", "windows-1252", "LF").unwrap();
        std::fs::write(&p_ansi, &ansi_bytes).unwrap();
        let e_ansi = index_large_file(&p_ansi, None).unwrap();
        assert_eq!(e_ansi.encoding, "windows-1252");
        let r_ansi = read_large_lines_from_entry(&e_ansi, 0, 5).unwrap();
        assert_eq!(r_ansi.lines[0].text, "Grüße aus München");
        assert_eq!(r_ansi.lines[1].text, "Zeile 2");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn large_search_plain_case_whole_word_and_regex() {
        let dir = tmpdir("large-search");
        let p = dir.join("app.log");
        let body = [
            "2026-12-27 12:00:01 INFO Server started on port 8080",
            "2026-12-27 12:00:02 WARN Timeout waiting for worker-1",
            "2026-12-27 12:00:03 ERROR timeout_handler failed code=504",
            "2026-12-27 12:00:04 ERROR Fatal crash code=500",
        ].join("\n") + "\n";
        std::fs::write(&p, body.as_bytes()).unwrap();
        let path_s = p.to_string_lossy().into_owned();

        // Case-insensitive plain
        let r1 = large_search(LargeSearchRequest {
            path: path_s.clone(), query: "timeout".into(), case_sensitive: false,
            whole_word: false, regex: false, encoding: None, max_results: Some(100), start_line: None,
        }).unwrap();
        assert_eq!(r1.matches.len(), 2);
        assert_eq!(r1.matches[0].line_number, 2);
        assert_eq!(r1.matches[1].line_number, 3);

        // Whole word excludes timeout_handler
        let r2 = large_search(LargeSearchRequest {
            path: path_s.clone(), query: "timeout".into(), case_sensitive: false,
            whole_word: true, regex: false, encoding: None, max_results: Some(100), start_line: None,
        }).unwrap();
        assert_eq!(r2.matches.len(), 1);
        assert_eq!(r2.matches[0].line_number, 2);

        // Case-sensitive
        let r3 = large_search(LargeSearchRequest {
            path: path_s.clone(), query: "Timeout".into(), case_sensitive: true,
            whole_word: false, regex: false, encoding: None, max_results: Some(100), start_line: None,
        }).unwrap();
        assert_eq!(r3.matches.len(), 1);

        // Regex
        let r4 = large_search(LargeSearchRequest {
            path: path_s.clone(), query: r"code=5\d\d".into(), case_sensitive: true,
            whole_word: false, regex: true, encoding: None, max_results: Some(100), start_line: None,
        }).unwrap();
        assert_eq!(r4.matches.len(), 2);
        assert_eq!(r4.matches[0].line_number, 3);
        assert_eq!(r4.matches[1].line_number, 4);

        // Invalid regex returns Err cleanly without panic
        let r_bad = large_search(LargeSearchRequest {
            path: path_s.clone(), query: "[unclosed".into(), case_sensitive: true,
            whole_word: false, regex: true, encoding: None, max_results: Some(100), start_line: None,
        });
        assert!(r_bad.is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn tail_read_append_incremental_and_rotation() {
        let dir = tmpdir("log-tail");
        let p = dir.join("live.log");
        let path_s = p.to_string_lossy().into_owned();
        std::fs::write(&p, b"INFO line 1\n").unwrap();

        let t1 = tail_read_append(path_s.clone(), 0, None).unwrap();
        assert_eq!(t1.text, "INFO line 1\n");
        assert!(!t1.rotated);
        assert_eq!(t1.new_offset, 12);

        // Unchanged -> empty
        let t2 = tail_read_append(path_s.clone(), t1.new_offset, None).unwrap();
        assert_eq!(t2.text, "");
        assert_eq!(t2.bytes_read, 0);
        assert!(!t2.rotated);

        // Append
        {
            let mut f = std::fs::OpenOptions::new().append(true).open(&p).unwrap();
            f.write_all(b"ERROR boom\n").unwrap();
        }
        let t3 = tail_read_append(path_s.clone(), t2.new_offset, None).unwrap();
        assert_eq!(t3.text, "ERROR boom\n");
        assert!(!t3.rotated);
        assert_eq!(t3.new_offset, 23);

        // Truncate / rotate (file becomes smaller than previous offset)
        std::fs::write(&p, b"WARN rotated\n").unwrap();
        let t4 = tail_read_append(path_s.clone(), t3.new_offset, None).unwrap();
        assert!(t4.rotated);
        assert_eq!(t4.text, "WARN rotated\n");
        assert_eq!(t4.new_offset, 13);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn portable_mode_resolution_flag_and_json() {
        let exe = tmpdir("portable-exe");
        let fb = tmpdir("portable-fb");

        // Default -> installed mode
        let (d0, p0, r0) = resolve_app_dir_from(Some(&exe), &fb);
        assert!(!p0);
        assert_eq!(r0, None);
        assert_eq!(d0, fb.join("HexPad"));

        // portable.flag -> portable mode in <exe>/HexPad-Data
        std::fs::write(exe.join("portable.flag"), b"1").unwrap();
        let (d1, p1, r1) = resolve_app_dir_from(Some(&exe), &fb);
        assert!(p1);
        assert_eq!(r1.as_deref(), Some("portable.flag"));
        assert_eq!(d1, exe.join("HexPad-Data"));

        // hexpad-portable.json overrides portable.flag with custom dataDir
        std::fs::write(exe.join("hexpad-portable.json"), r#"{"dataDir":"CustomData"}"#).unwrap();
        let (d2, p2, r2) = resolve_app_dir_from(Some(&exe), &fb);
        assert!(p2);
        assert_eq!(r2.as_deref(), Some("hexpad-portable.json"));
        assert_eq!(d2, exe.join("CustomData"));

        let _ = std::fs::remove_dir_all(&exe);
        let _ = std::fs::remove_dir_all(&fb);
    }

    #[test]
    fn profile_bundle_roundtrip_validation() {
        let bundle = serde_json::json!({
            "schema": "hexpad-profile-v1",
            "version": "1.8.0",
            "settings": { "theme": "dark", "tabSize": 2 },
            "snippets": [{ "name": "log", "lang": "javascript", "content": "console.log($0)" }],
            "macros": [{ "name": "Clean", "steps": [{ "op": "trim" }] }]
        });
        let raw = serde_json::to_string_pretty(&bundle).unwrap();
        let parsed = validate_profile_bundle_json(&raw).unwrap();
        assert_eq!(parsed["version"], "1.8.0");
        assert_eq!(parsed["settings"]["tabSize"], 2);
        assert!(validate_profile_bundle_json("not json").is_err());
        assert!(validate_profile_bundle_json(r#"{"foo":1}"#).is_err());
    }

    #[test]
    fn snapshots_create_list_read_delete_and_prune() {
        let dir = tmpdir("snapshots");
        let key = "C:\\Temp\\notes.txt";
        let m1 = snapshot_create_in(&dir, key, "notes.txt", Some(key.into()), "line 1\nline 2", "utf-8", "LF", "auto-save").unwrap();
        assert_eq!(m1.lines, 2);
        assert_eq!(m1.reason, "auto-save");

        let m2 = snapshot_create_in(&dir, key, "notes.txt", Some(key.into()), "line 1\nline 2\nline 3", "utf-8", "CRLF", "manual").unwrap();
        assert_eq!(m2.lines, 3);

        let list = snapshot_list_in(&dir, Some(key)).unwrap();
        assert_eq!(list.len(), 2);

        let full = snapshot_read_in(&dir, key, &m2.id).unwrap();
        assert_eq!(full.text, "line 1\nline 2\nline 3");
        assert_eq!(full.eol, "CRLF");

        snapshot_delete_in(&dir, key, &m1.id).unwrap();
        let list_after = snapshot_list_in(&dir, Some(key)).unwrap();
        assert_eq!(list_after.len(), 1);
        assert_eq!(list_after[0].id, m2.id);

        // Pruning beyond MAX_SNAPSHOTS_PER_DOC
        for i in 0..35 {
            let _ = snapshot_create_in(&dir, key, "notes.txt", None, &format!("v{i}"), "utf-8", "LF", "auto-save").unwrap();
        }
        let pruned = snapshot_list_in(&dir, Some(key)).unwrap();
        assert!(pruned.len() <= MAX_SNAPSHOTS_PER_DOC);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn diagnostics_file_counting() {
        let dir = tmpdir("diag-count");
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("a.js"), b"1").unwrap();
        std::fs::write(dir.join("sub").join("b.js"), b"2").unwrap();
        std::fs::write(dir.join("sub").join("c.json"), b"{}").unwrap();
        assert_eq!(count_files_recursive(&dir, None), 3);
        assert_eq!(count_files_recursive(&dir, Some("js")), 2);
        assert_eq!(count_files_recursive(&dir, Some("json")), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn window_state_save_load_and_monitor_clamping() {
        let dir = tmpdir("win-state");
        let st = WindowGeometryState {
            x: 3900,
            y: 1120,
            width: 1280,
            height: 800,
            maximized: false,
        };
        save_window_state_in(&dir, &st).expect("save");
        let loaded = load_window_state_in(&dir).expect("load");
        assert_eq!(loaded, st);

        let monitors = vec![
            MonitorRect { x: 0, y: 0, width: 3840, height: 2160 },
            MonitorRect { x: 3840, y: 1067, width: 1920, height: 1080 },
        ];
        // Valid on Monitor 2
        let ok = sanitize_window_state(&loaded, &monitors).expect("on monitor 2");
        assert_eq!(ok, st);

        // Too small -> clamped to minimum 640x420
        let tiny = WindowGeometryState { x: 100, y: 100, width: 200, height: 150, maximized: true };
        let clamped = sanitize_window_state(&tiny, &monitors).expect("clamped");
        assert_eq!(clamped.width, MIN_WIN_W);
        assert_eq!(clamped.height, MIN_WIN_H);
        assert!(clamped.maximized);

        // Completely off-screen (e.g., unplugged monitor) -> None (fallback to center)
        let off = WindowGeometryState { x: 9000, y: 9000, width: 1000, height: 700, maximized: false };
        assert!(sanitize_window_state(&off, &monitors).is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
