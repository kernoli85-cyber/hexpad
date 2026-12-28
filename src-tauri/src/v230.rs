//! HexPad v2.3.0 — Lean Core Modular Plugin Manager & Helper Runner
//! Zero heavy plugin crates in Core; plugins live as standalone packages in plugins/<id>/
//! and optional native helpers run as isolated stdin/stdout JSON CLIs.

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PluginManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default = "default_kind")]
    pub kind: String, // "js" | "native"
    #[serde(default = "default_mode")]
    pub mode: String, // "dock" | "tab"
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub extensions: Vec<String>,
    #[serde(default = "default_entry")]
    pub entry: String,
    #[serde(default)]
    pub helper: Option<String>,
    #[serde(default)]
    pub icon: String,
    #[serde(default)]
    pub author: String,
}

fn default_kind() -> String { "js".to_string() }
fn default_mode() -> String { "dock".to_string() }
fn default_entry() -> String { "plugin.js".to_string() }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstalledPluginInfo {
    pub id: String,
    pub name: String,
    pub version: String,
    pub kind: String,
    pub mode: String,
    pub description: String,
    pub category: String,
    pub extensions: Vec<String>,
    pub entry: String,
    pub helper: Option<String>,
    pub helper_present: bool,
    pub icon: String,
    pub size_bytes: u64,
    pub enabled: bool,
    pub install_path: String,
    pub source: String, // "user" | "bundled"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogPluginEntry {
    pub id: String,
    pub name: String,
    pub version: String,
    pub kind: String,
    pub mode: String,
    pub description: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub extensions: Vec<String>,
    #[serde(default = "default_entry")]
    pub entry: String,
    #[serde(default)]
    pub helper: Option<String>,
    #[serde(default)]
    pub icon: String,
    #[serde(default)]
    pub size_kb: u64,
    #[serde(default)]
    pub installed: bool,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub available_locally: bool,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct PluginsStateFile {
    #[serde(default)]
    enabled: HashMap<String, bool>,
    #[serde(default)]
    hidden_bundled: HashSet<String>,
}

#[derive(Debug, Deserialize)]
struct HexpadPluginBundle {
    manifest: PluginManifest,
    code: String,
    #[serde(default)]
    helper_base64: Option<String>,
}

pub fn is_valid_plugin_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
        && !id.starts_with('-')
        && !id.starts_with('_')
}

pub fn is_safe_filename(name: &str) -> bool {
    !name.is_empty()
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && !name.contains(':')
        && name != "."
}

fn user_plugins_dir(app_dir: &Path) -> PathBuf {
    app_dir.join("plugins")
}

fn bundled_plugins_dir() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("plugins")))
        .filter(|d| d.is_dir())
}

fn find_catalog_dir() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("official-plugins"));
            if let Some(p) = dir.parent() {
                candidates.push(p.join("official-plugins"));
                if let Some(p2) = p.parent() {
                    candidates.push(p2.join("official-plugins"));
                    if let Some(p3) = p2.parent() {
                        candidates.push(p3.join("official-plugins"));
                    }
                }
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("official-plugins"));
        if let Some(p) = cwd.parent() {
            candidates.push(p.join("official-plugins"));
        }
    }
    candidates.into_iter().find(|d| d.join("catalog.json").is_file())
}

fn state_path(app_dir: &Path) -> PathBuf {
    app_dir.join("plugins-state.json")
}

fn load_state(app_dir: &Path) -> PluginsStateFile {
    fs::read_to_string(state_path(app_dir))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_state(app_dir: &Path, st: &PluginsStateFile) -> Result<(), String> {
    let _ = fs::create_dir_all(app_dir);
    let data = serde_json::to_string_pretty(st).map_err(|e| e.to_string())?;
    fs::write(state_path(app_dir), data).map_err(|e| format!("Cannot save plugins state: {e}"))
}

fn dir_size_bytes(dir: &Path) -> u64 {
    let mut total = 0u64;
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                total += dir_size_bytes(&p);
            } else if let Ok(m) = e.metadata() {
                total += m.len();
            }
        }
    }
    total
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("Cannot create {}: {e}", dst.display()))?;
    for entry in fs::read_dir(src).map_err(|e| format!("Cannot read {}: {e}", src.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let sp = entry.path();
        let dp = dst.join(entry.file_name());
        if sp.is_dir() {
            copy_dir_recursive(&sp, &dp)?;
        } else {
            fs::copy(&sp, &dp).map_err(|e| format!("Copy failed {}: {e}", sp.display()))?;
        }
    }
    Ok(())
}

fn resolve_helper_path(plugin_dir: &Path, helper_name: &str) -> Option<PathBuf> {
    if !is_safe_filename(helper_name) {
        return None;
    }
    let direct = plugin_dir.join(helper_name);
    if direct.is_file() {
        return Some(direct);
    }
    #[cfg(windows)]
    {
        if !helper_name.to_ascii_lowercase().ends_with(".exe") {
            let with_exe = plugin_dir.join(format!("{helper_name}.exe"));
            if with_exe.is_file() {
                return Some(with_exe);
            }
        }
    }
    None
}

fn read_installed_from_dir(
    dir: &Path,
    source: &str,
    st: &PluginsStateFile,
) -> Vec<InstalledPluginInfo> {
    let mut out = Vec::new();
    let Ok(rd) = fs::read_dir(dir) else { return out };
    for entry in rd.flatten() {
        let p = entry.path();
        if !p.is_dir() {
            continue;
        }
        let manifest_path = p.join("manifest.json");
        let Ok(raw) = fs::read_to_string(&manifest_path) else { continue };
        let Ok(m) = serde_json::from_str::<PluginManifest>(&raw) else { continue };
        if !is_valid_plugin_id(&m.id) {
            continue;
        }
        if source == "bundled" && st.hidden_bundled.contains(&m.id) {
            continue;
        }
        let helper_present = m
            .helper
            .as_deref()
            .and_then(|h| resolve_helper_path(&p, h))
            .is_some();
        let enabled = st.enabled.get(&m.id).copied().unwrap_or(true);
        out.push(InstalledPluginInfo {
            id: m.id,
            name: m.name,
            version: m.version,
            kind: m.kind,
            mode: m.mode,
            description: m.description,
            category: m.category,
            extensions: m.extensions,
            entry: m.entry,
            helper: m.helper,
            helper_present,
            icon: m.icon,
            size_bytes: dir_size_bytes(&p),
            enabled,
            install_path: p.to_string_lossy().to_string(),
            source: source.to_string(),
        });
    }
    out
}

fn parse_semver(v: &str) -> (u64, u64, u64) {
    let clean = v.trim().trim_start_matches('v').split('-').next().unwrap_or("");
    let mut parts = clean.split('.').map(|s| s.parse::<u64>().unwrap_or(0));
    (parts.next().unwrap_or(0), parts.next().unwrap_or(0), parts.next().unwrap_or(0))
}

fn semver_gt(a: &str, b: &str) -> bool {
    parse_semver(a) > parse_semver(b)
}

fn read_manifest_version(dir: &Path) -> Option<String> {
    let raw = fs::read_to_string(dir.join("manifest.json")).ok()?;
    let m: PluginManifest = serde_json::from_str(&raw).ok()?;
    Some(m.version)
}

pub fn list_installed_for(app_dir: &Path, bundled_dir: Option<&Path>) -> Vec<InstalledPluginInfo> {
    let st = load_state(app_dir);
    let mut map: HashMap<String, InstalledPluginInfo> = HashMap::new();
    if let Some(bdir) = bundled_dir {
        for item in read_installed_from_dir(bdir, "bundled", &st) {
            map.insert(item.id.clone(), item);
        }
    }
    for item in read_installed_from_dir(&user_plugins_dir(app_dir), "user", &st) {
        if let Some(existing) = map.get(&item.id) {
            if semver_gt(&existing.version, &item.version) {
                // Newer bundled plugin wins over stale older copy in user AppData
                continue;
            }
        }
        map.insert(item.id.clone(), item);
    }
    let mut out: Vec<InstalledPluginInfo> = map.into_values().collect();
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

pub fn resolve_installed_dir_for(app_dir: &Path, bundled_dir: Option<&Path>, plugin_id: &str) -> Result<PathBuf, String> {
    if !is_valid_plugin_id(plugin_id) {
        return Err(format!("Invalid plugin id: {plugin_id}"));
    }
    let user_dir = user_plugins_dir(app_dir).join(plugin_id);
    let user_ver = if user_dir.join("manifest.json").is_file() { read_manifest_version(&user_dir) } else { None };
    let bundled_cand = bundled_dir.and_then(|bdir| {
        let st = load_state(app_dir);
        if st.hidden_bundled.contains(plugin_id) { return None; }
        let p = bdir.join(plugin_id);
        if p.join("manifest.json").is_file() {
            read_manifest_version(&p).map(|v| (p, v))
        } else { None }
    });
    match (user_ver, bundled_cand) {
        (Some(uv), Some((bp, bv))) => {
            if semver_gt(&bv, &uv) { Ok(bp) } else { Ok(user_dir) }
        }
        (Some(_), None) => Ok(user_dir),
        (None, Some((bp, _))) => Ok(bp),
        (None, None) => Err(format!("Plugin '{plugin_id}' is not installed")),
    }
}

fn find_installed_dir(app_dir: &Path, plugin_id: &str) -> Result<PathBuf, String> {
    let bdir = bundled_plugins_dir();
    resolve_installed_dir_for(app_dir, bdir.as_deref(), plugin_id)
}

pub fn install_from_source_dir(
    app_dir: &Path,
    src_dir: &Path,
) -> Result<InstalledPluginInfo, String> {
    let manifest_raw = fs::read_to_string(src_dir.join("manifest.json"))
        .map_err(|e| format!("Missing manifest.json: {e}"))?;
    let manifest: PluginManifest =
        serde_json::from_str(&manifest_raw).map_err(|e| format!("Invalid manifest.json: {e}"))?;
    if !is_valid_plugin_id(&manifest.id) {
        return Err(format!("Invalid plugin id in manifest: {}", manifest.id));
    }
    if !is_safe_filename(&manifest.entry) || !src_dir.join(&manifest.entry).is_file() {
        return Err(format!("Missing plugin entry script '{}'", manifest.entry));
    }
    let dst = user_plugins_dir(app_dir).join(&manifest.id);
    if dst.exists() {
        let _ = fs::remove_dir_all(&dst);
    }
    copy_dir_recursive(src_dir, &dst)?;

    let mut st = load_state(app_dir);
    st.enabled.insert(manifest.id.clone(), true);
    st.hidden_bundled.remove(&manifest.id);
    save_state(app_dir, &st)?;

    let helper_present = manifest
        .helper
        .as_deref()
        .and_then(|h| resolve_helper_path(&dst, h))
        .is_some();
    Ok(InstalledPluginInfo {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        kind: manifest.kind,
        mode: manifest.mode,
        description: manifest.description,
        category: manifest.category,
        extensions: manifest.extensions,
        entry: manifest.entry,
        helper: manifest.helper,
        helper_present,
        icon: manifest.icon,
        size_bytes: dir_size_bytes(&dst),
        enabled: true,
        install_path: dst.to_string_lossy().to_string(),
        source: "user".to_string(),
    })
}

pub fn install_from_bundle_file(
    app_dir: &Path,
    file_path: &Path,
) -> Result<InstalledPluginInfo, String> {
    let raw = fs::read_to_string(file_path)
        .map_err(|e| format!("Cannot read plugin package {}: {e}", file_path.display()))?;
    let bundle: HexpadPluginBundle = serde_json::from_str(&raw)
        .map_err(|e| format!("Invalid .hexpad-plugin package JSON: {e}"))?;
    if !is_valid_plugin_id(&bundle.manifest.id) {
        return Err(format!("Invalid plugin id: {}", bundle.manifest.id));
    }
    if !is_safe_filename(&bundle.manifest.entry) {
        return Err("Invalid plugin entry filename".to_string());
    }
    let dst = user_plugins_dir(app_dir).join(&bundle.manifest.id);
    if dst.exists() {
        let _ = fs::remove_dir_all(&dst);
    }
    fs::create_dir_all(&dst).map_err(|e| format!("Cannot create plugin dir: {e}"))?;

    let manifest_json = serde_json::to_string_pretty(&bundle.manifest).map_err(|e| e.to_string())?;
    fs::write(dst.join("manifest.json"), manifest_json).map_err(|e| e.to_string())?;
    fs::write(dst.join(&bundle.manifest.entry), &bundle.code).map_err(|e| e.to_string())?;

    if let (Some(helper_name), Some(b64)) = (&bundle.manifest.helper, &bundle.helper_base64) {
        if !is_safe_filename(helper_name) {
            return Err("Invalid helper filename in bundle".to_string());
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .map_err(|e| format!("Invalid helper_base64: {e}"))?;
        let hp = dst.join(helper_name);
        fs::write(&hp, bytes).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&hp, fs::Permissions::from_mode(0o755));
        }
    }

    let mut st = load_state(app_dir);
    st.enabled.insert(bundle.manifest.id.clone(), true);
    st.hidden_bundled.remove(&bundle.manifest.id);
    save_state(app_dir, &st)?;

    let helper_present = bundle
        .manifest
        .helper
        .as_deref()
        .and_then(|h| resolve_helper_path(&dst, h))
        .is_some();
    Ok(InstalledPluginInfo {
        id: bundle.manifest.id,
        name: bundle.manifest.name,
        version: bundle.manifest.version,
        kind: bundle.manifest.kind,
        mode: bundle.manifest.mode,
        description: bundle.manifest.description,
        category: bundle.manifest.category,
        extensions: bundle.manifest.extensions,
        entry: bundle.manifest.entry,
        helper: bundle.manifest.helper,
        helper_present,
        icon: bundle.manifest.icon,
        size_bytes: dir_size_bytes(&dst),
        enabled: true,
        install_path: dst.to_string_lossy().to_string(),
        source: "user".to_string(),
    })
}

pub fn uninstall_for(app_dir: &Path, plugin_id: &str) -> Result<bool, String> {
    if !is_valid_plugin_id(plugin_id) {
        return Err(format!("Invalid plugin id: {plugin_id}"));
    }
    let user_dir = user_plugins_dir(app_dir).join(plugin_id);
    if user_dir.exists() {
        fs::remove_dir_all(&user_dir)
            .map_err(|e| format!("Failed to remove plugin directory: {e}"))?;
    }
    let mut st = load_state(app_dir);
    st.enabled.remove(plugin_id);
    if let Some(bdir) = bundled_plugins_dir() {
        let bp = bdir.join(plugin_id);
        if bp.exists() {
            // Try deleting if writable, otherwise mark hidden_bundled
            if fs::remove_dir_all(&bp).is_err() {
                st.hidden_bundled.insert(plugin_id.to_string());
            }
        }
    }
    save_state(app_dir, &st)?;
    Ok(true)
}

/* ---------- Tauri Commands ---------- */

#[tauri::command]
pub fn plugin_dir_path() -> Result<String, String> {
    let dir = user_plugins_dir(&crate::app_dir());
    let _ = fs::create_dir_all(&dir);
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
pub fn plugin_list_installed() -> Result<Vec<InstalledPluginInfo>, String> {
    let bdir = bundled_plugins_dir();
    Ok(list_installed_for(&crate::app_dir(), bdir.as_deref()))
}

#[tauri::command]
pub fn plugin_read_entry(plugin_id: String) -> Result<String, String> {
    let dir = find_installed_dir(&crate::app_dir(), &plugin_id)?;
    let manifest_raw = fs::read_to_string(dir.join("manifest.json"))
        .map_err(|e| format!("Cannot read manifest: {e}"))?;
    let manifest: PluginManifest =
        serde_json::from_str(&manifest_raw).map_err(|e| format!("Invalid manifest: {e}"))?;
    if !is_safe_filename(&manifest.entry) {
        return Err("Invalid plugin entry filename".to_string());
    }
    let entry_path = dir.join(&manifest.entry);
    fs::read_to_string(&entry_path)
        .map_err(|e| format!("Cannot read plugin entry {}: {e}", entry_path.display()))
}

#[tauri::command]
pub fn plugin_read_asset(plugin_id: String, filename: String) -> Result<String, String> {
    if !is_safe_filename(&filename) {
        return Err(format!("Unsafe asset filename: {filename}"));
    }
    let app = crate::app_dir();
    let dir = find_installed_dir(&app, &plugin_id)?;
    let target = dir.join(&filename);
    let canon_dir = fs::canonicalize(&dir).map_err(|e| format!("Canonicalize dir failed: {e}"))?;
    let canon_file = fs::canonicalize(&target).map_err(|e| format!("Asset '{filename}' not found: {e}"))?;
    if !canon_file.starts_with(&canon_dir) {
        return Err("Blocked asset read outside plugin directory".to_string());
    }
    fs::read_to_string(&canon_file).map_err(|e| format!("Failed reading asset '{filename}': {e}"))
}

#[tauri::command]
pub fn plugin_list_catalog() -> Result<Vec<CatalogPluginEntry>, String> {
    let app = crate::app_dir();
    let bdir = bundled_plugins_dir();
    let installed = list_installed_for(&app, bdir.as_deref());
    let inst_map: HashMap<String, &InstalledPluginInfo> =
        installed.iter().map(|i| (i.id.clone(), i)).collect();

    let Some(cat_dir) = find_catalog_dir() else {
        return Ok(Vec::new());
    };
    let raw = fs::read_to_string(cat_dir.join("catalog.json"))
        .map_err(|e| format!("Cannot read catalog.json: {e}"))?;
    let mut entries: Vec<CatalogPluginEntry> =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid catalog.json: {e}"))?;

    for item in &mut entries {
        if let Some(inst) = inst_map.get(&item.id) {
            item.installed = true;
            item.enabled = inst.enabled;
        }
        let pkg_dir = cat_dir.join(&item.id);
        let bundled_pkg = bdir.as_ref().map(|d| d.join(&item.id));
        let active_src = if pkg_dir.join("manifest.json").is_file() {
            Some(pkg_dir)
        } else if let Some(bp) = bundled_pkg.filter(|p| p.join("manifest.json").is_file()) {
            Some(bp)
        } else {
            None
        };
        item.available_locally = active_src.is_some();
        if let Some(src_p) = active_src {
            let sz = dir_size_bytes(&src_p);
            if sz > 0 {
                item.size_kb = (sz + 1023) / 1024;
            }
        }
    }
    Ok(entries)
}

#[tauri::command]
pub fn plugin_install_from_catalog(plugin_id: String) -> Result<InstalledPluginInfo, String> {
    if !is_valid_plugin_id(&plugin_id) {
        return Err(format!("Invalid plugin id: {plugin_id}"));
    }
    if let Some(cat_dir) = find_catalog_dir() {
        let src_dir = cat_dir.join(&plugin_id);
        if src_dir.join("manifest.json").is_file() {
            return install_from_source_dir(&crate::app_dir(), &src_dir);
        }
    }
    if let Some(bdir) = bundled_plugins_dir() {
        let bp = bdir.join(&plugin_id);
        if bp.join("manifest.json").is_file() {
            let app = crate::app_dir();
            let mut st = load_state(&app);
            st.hidden_bundled.remove(&plugin_id);
            st.enabled.insert(plugin_id.clone(), true);
            save_state(&app, &st)?;
            if let Some(info) = list_installed_for(&app, Some(&bdir)).into_iter().find(|p| p.id == plugin_id) {
                return Ok(info);
            }
        }
    }
    Err(format!("Plugin '{plugin_id}' not found in local catalog or bundled plugins folder"))
}

#[tauri::command]
pub fn plugin_install_from_folder_or_file(path: String) -> Result<InstalledPluginInfo, String> {
    let p = PathBuf::from(&path);
    if p.is_dir() {
        install_from_source_dir(&crate::app_dir(), &p)
    } else if p.is_file() {
        install_from_bundle_file(&crate::app_dir(), &p)
    } else {
        Err(format!("Path does not exist: {path}"))
    }
}

#[tauri::command]
pub fn plugin_pick_package() -> Result<Option<String>, String> {
    let picked = rfd::FileDialog::new()
        .set_title("Install HexPad Plugin Package")
        .add_filter("HexPad Plugin Package", &["hexpad-plugin", "json"])
        .pick_file();
    Ok(picked.map(|p| p.to_string_lossy().to_string()))
}

#[tauri::command]
pub fn plugin_set_enabled(plugin_id: String, enabled: bool) -> Result<bool, String> {
    if !is_valid_plugin_id(&plugin_id) {
        return Err(format!("Invalid plugin id: {plugin_id}"));
    }
    let app = crate::app_dir();
    let mut st = load_state(&app);
    st.enabled.insert(plugin_id, enabled);
    save_state(&app, &st)?;
    Ok(enabled)
}

#[tauri::command]
pub fn plugin_uninstall(plugin_id: String) -> Result<bool, String> {
    uninstall_for(&crate::app_dir(), &plugin_id)
}

#[tauri::command]
pub fn plugin_invoke_helper(
    plugin_id: String,
    action: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let app = crate::app_dir();
    let dir = find_installed_dir(&app, &plugin_id)?;
    let manifest_raw = fs::read_to_string(dir.join("manifest.json"))
        .map_err(|e| format!("Cannot read manifest: {e}"))?;
    let manifest: PluginManifest =
        serde_json::from_str(&manifest_raw).map_err(|e| format!("Invalid manifest: {e}"))?;
    let helper_name = manifest
        .helper
        .as_deref()
        .ok_or_else(|| format!("Plugin '{plugin_id}' has no native helper"))?;
    let helper_path = resolve_helper_path(&dir, helper_name).ok_or_else(|| {
        format!(
            "Native helper '{helper_name}' is missing for plugin '{plugin_id}'. Reinstall this plugin from the Catalog or Installer."
        )
    })?;

    // Strict canonical path confinement inside plugin directory
    let canon_dir = fs::canonicalize(&dir).map_err(|e| format!("Canonicalize dir failed: {e}"))?;
    let canon_helper =
        fs::canonicalize(&helper_path).map_err(|e| format!("Canonicalize helper failed: {e}"))?;
    if !canon_helper.starts_with(&canon_dir) {
        return Err("Blocked helper execution outside plugin directory".to_string());
    }

    let req_json = serde_json::json!({
        "action": action,
        "payload": payload,
        "app_dir": app.to_string_lossy().to_string(),
    })
    .to_string();

    let mut cmd = Command::new(&canon_helper);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start helper '{}': {e}", canon_helper.display()))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(req_json.as_bytes())
            .map_err(|e| format!("Failed writing to helper stdin: {e}"))?;
    }

    // Drain stdout & stderr concurrently so large JSON responses (PDF/Office) never deadlock the Windows pipe buffer
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let out_thread = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(mut out) = stdout_pipe {
            let _ = out.read_to_string(&mut s);
        }
        s
    });
    let err_thread = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(mut err) = stderr_pipe {
            let _ = err.read_to_string(&mut s);
        }
        s
    });

    let timeout_secs = if action == "download_models" { 180 } else { 60 };
    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!(
                        "Plugin helper '{plugin_id}' timed out after {timeout_secs}s"
                    ));
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(e) => return Err(format!("Helper wait error: {e}")),
        }
    }

    let out_str = out_thread.join().unwrap_or_default();
    let err_str = err_thread.join().unwrap_or_default();

    let parsed: serde_json::Value = serde_json::from_str(out_str.trim()).map_err(|e| {
        format!(
            "Invalid helper response from '{plugin_id}': {e} (stderr: {})",
            err_str.trim()
        )
    })?;
    if parsed.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        Ok(parsed.get("data").cloned().unwrap_or(serde_json::Value::Null))
    } else {
        let msg = parsed
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("Unknown helper error");
        Err(msg.to_string())
    }
}

#[tauri::command]
pub fn plugin_file_dialog(
    title: String,
    filters: Vec<(String, Vec<String>)>,
    save: bool,
    default_name: Option<String>,
) -> Result<Option<String>, String> {
    let mut dlg = rfd::FileDialog::new().set_title(&title);
    for (label, exts) in &filters {
        let refs: Vec<&str> = exts.iter().map(|s| s.as_str()).collect();
        dlg = dlg.add_filter(label, &refs);
    }
    if let Some(name) = default_name {
        if !name.is_empty() {
            dlg = dlg.set_file_name(&name);
        }
    }
    let picked = if save { dlg.save_file() } else { dlg.pick_file() };
    Ok(picked.map(|p| p.to_string_lossy().to_string()))
}


/* ---------- v2.6.0 RAM-Only Screen Snip Buffer (Zero Disk Writes) ---------- */

static SNIP_CAPTURE_BUF: std::sync::OnceLock<std::sync::Mutex<Option<String>>> = std::sync::OnceLock::new();
static SNIP_RESULT_BUF: std::sync::OnceLock<std::sync::Mutex<Option<String>>> = std::sync::OnceLock::new();

#[tauri::command]
pub fn snip_set_buffer(base64_png: Option<String>) -> Result<bool, String> {
    let lock = SNIP_CAPTURE_BUF.get_or_init(|| std::sync::Mutex::new(None));
    let mut g = lock.lock().map_err(|_| "Snip buffer lock poisoned".to_string())?;
    *g = base64_png;
    Ok(true)
}

#[tauri::command]
pub fn snip_take_buffer() -> Result<Option<String>, String> {
    let lock = SNIP_CAPTURE_BUF.get_or_init(|| std::sync::Mutex::new(None));
    let mut g = lock.lock().map_err(|_| "Snip buffer lock poisoned".to_string())?;
    Ok(g.take())
}

#[tauri::command]
pub fn snip_set_result(base64_png: Option<String>) -> Result<bool, String> {
    let lock = SNIP_RESULT_BUF.get_or_init(|| std::sync::Mutex::new(None));
    let mut g = lock.lock().map_err(|_| "Snip result lock poisoned".to_string())?;
    *g = base64_png;
    Ok(true)
}

#[tauri::command]
pub fn snip_take_result() -> Result<Option<String>, String> {
    let lock = SNIP_RESULT_BUF.get_or_init(|| std::sync::Mutex::new(None));
    let mut g = lock.lock().map_err(|_| "Snip result lock poisoned".to_string())?;
    Ok(g.take())
}
#[cfg(test)]
mod tests {
    use super::*;

    fn mk_tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("hexpad-v230-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn test_plugin_id_and_filename_validation() {
        assert!(is_valid_plugin_id("markdown-toc"));
        assert!(is_valid_plugin_id("sqlite_browser2"));
        assert!(!is_valid_plugin_id("../evil"));
        assert!(!is_valid_plugin_id("UpperCase"));
        assert!(!is_valid_plugin_id("a/b"));
        assert!(is_safe_filename("plugin.js"));
        assert!(!is_safe_filename("../plugin.js"));
        assert!(!is_safe_filename("sub/plugin.js"));
    }

    #[test]
    fn test_install_enable_disable_uninstall_lifecycle() {
        let app = mk_tmp("lifecycle-app");
        let src = mk_tmp("lifecycle-src");
        fs::write(
            src.join("manifest.json"),
            r#"{"id":"demo-plg","name":"Demo Plugin","version":"2.3.0","kind":"js","mode":"dock","entry":"plugin.js"}"#,
        )
        .unwrap();
        fs::write(src.join("plugin.js"), "api.toast('hi');").unwrap();

        assert!(list_installed_for(&app, None).is_empty());

        let inst = install_from_source_dir(&app, &src).expect("install");
        assert_eq!(inst.id, "demo-plg");
        assert!(inst.enabled);
        assert_eq!(list_installed_for(&app, None).len(), 1);

        let mut st = load_state(&app);
        st.enabled.insert("demo-plg".to_string(), false);
        save_state(&app, &st).unwrap();
        assert!(!list_installed_for(&app, None)[0].enabled);

        uninstall_for(&app, "demo-plg").expect("uninstall");
        assert!(list_installed_for(&app, None).is_empty());

        let _ = fs::remove_dir_all(&app);
        let _ = fs::remove_dir_all(&src);
    }

    #[test]
    fn test_hexpad_plugin_bundle_import() {
        let app = mk_tmp("bundle-app");
        let pkg = app.join("sample.hexpad-plugin");
        fs::write(
            &pkg,
            r#"{"manifest":{"id":"hello-world","name":"Hello World","version":"1.0.0","kind":"js","mode":"dock","entry":"plugin.js"},"code":"/* hello */"}"#,
        )
        .unwrap();

        let inst = install_from_bundle_file(&app, &pkg).expect("import bundle");
        assert_eq!(inst.id, "hello-world");
        let listed = list_installed_for(&app, None);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].name, "Hello World");

        let _ = fs::remove_dir_all(&app);
    }
    #[test]
    fn test_hidden_bundled_filtered_and_snip_ram_roundtrip() {
        let app = mk_tmp("hidden-app");
        let bdir = mk_tmp("hidden-bundled");
        let pdir = bdir.join("demo-bundled");
        fs::create_dir_all(&pdir).unwrap();
        fs::write(pdir.join("manifest.json"), r#"{"id":"demo-bundled","name":"Demo Bundled","version":"2.6.0","kind":"js","mode":"dock","entry":"plugin.js"}"#).unwrap();
        fs::write(pdir.join("plugin.js"), "/* ok */").unwrap();
        assert_eq!(list_installed_for(&app, Some(&bdir)).len(), 1);
        let mut st = load_state(&app);
        st.hidden_bundled.insert("demo-bundled".to_string());
        save_state(&app, &st).unwrap();
        assert!(list_installed_for(&app, Some(&bdir)).is_empty(), "hidden_bundled must be excluded from list_installed_for");
        snip_set_buffer(Some("abc123".into())).unwrap();
        assert_eq!(snip_take_buffer().unwrap().as_deref(), Some("abc123"));
        assert_eq!(snip_take_buffer().unwrap(), None);
        let _ = fs::remove_dir_all(&app);
        let _ = fs::remove_dir_all(&bdir);
    }

    #[test]
    fn test_newer_bundled_beats_stale_user_plugin() {
        let app = mk_tmp("semver-app");
        let bdir = mk_tmp("semver-bundled");
        let u_ocr = user_plugins_dir(&app).join("local-ocr");
        let b_ocr = bdir.join("local-ocr");
        fs::create_dir_all(&u_ocr).unwrap();
        fs::create_dir_all(&b_ocr).unwrap();
        fs::write(u_ocr.join("manifest.json"), r#"{"id":"local-ocr","name":"Local OCR","version":"2.5.0","kind":"native","mode":"dock","entry":"plugin.js"}"#).unwrap();
        fs::write(u_ocr.join("plugin.js"), "// old 2.5.0").unwrap();
        fs::write(b_ocr.join("manifest.json"), r#"{"id":"local-ocr","name":"Local OCR","version":"2.6.1","kind":"native","mode":"dock","entry":"plugin.js"}"#).unwrap();
        fs::write(b_ocr.join("plugin.js"), "// new 2.6.1").unwrap();
        let listed = list_installed_for(&app, Some(&bdir));
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].version, "2.6.1");
        assert_eq!(listed[0].source, "bundled");
        let resolved = resolve_installed_dir_for(&app, Some(&bdir), "local-ocr").unwrap();
        assert_eq!(resolved, b_ocr);
        // Newer user plugin still wins over bundled
        fs::write(u_ocr.join("manifest.json"), r#"{"id":"local-ocr","name":"Local OCR","version":"2.7.0","kind":"native","mode":"dock","entry":"plugin.js"}"#).unwrap();
        let listed2 = list_installed_for(&app, Some(&bdir));
        assert_eq!(listed2[0].version, "2.7.0");
        assert_eq!(listed2[0].source, "user");
        let resolved2 = resolve_installed_dir_for(&app, Some(&bdir), "local-ocr").unwrap();
        assert_eq!(resolved2, u_ocr);
        let _ = fs::remove_dir_all(&app);
        let _ = fs::remove_dir_all(&bdir);
    }
}
