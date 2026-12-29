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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_api: Option<String>,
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
    #[serde(default)]
    last_installer_sync: Option<String>,
}

#[derive(Debug, Deserialize)]
struct InstallerSelectionManifest {
    #[serde(default)]
    version: String,
    #[serde(default)]
    stamp: String,
    #[serde(default)]
    selected: Vec<String>,
    #[serde(default)]
    deselected: Vec<String>,
}

const OFFICIAL_PLUGIN_IDS: &[&str] = &[
    "regex-lab",
    "format-converter",
    "csv-tools",
    "text-toolbox",
    "markdown-toc",
    "hex-templates",
    "office-studio",
    "pdf-studio",
    "local-ocr",
    "sqlite-browser",
    "archive-inspector",
    "http-scratchpad",
    "hash-encoding",
    "data-tree",
    "diff-compare",
    "dictation",
    "text-reader",
];

fn is_official_plugin_id(id: &str) -> bool {
    OFFICIAL_PLUGIN_IDS.contains(&id)
}

pub fn sync_installer_selection_if_needed(app_dir: &Path, bundled_dir: Option<&Path>) {
    let Some(bdir) = bundled_dir else { return; };
    let sel_path = bdir.join(".installer-selection.json");
    let Ok(raw) = fs::read_to_string(&sel_path) else { return; };
    let Ok(sel) = serde_json::from_str::<InstallerSelectionManifest>(&raw) else { return; };
    let sync_key = format!("{}@{}", sel.version.trim(), sel.stamp.trim());
    if sync_key == "@" {
        return;
    }
    let mut st = load_state(app_dir);
    if st.last_installer_sync.as_deref() == Some(sync_key.as_str()) {
        return;
    }

    let udir = user_plugins_dir(app_dir);
    for id in &sel.deselected {
        if !is_valid_plugin_id(id) || !is_official_plugin_id(id) {
            continue;
        }
        let up = udir.join(id);
        if up.exists() {
            let _ = fs::remove_dir_all(&up);
        }
        st.enabled.remove(id);
        st.hidden_bundled.remove(id);
    }

    for id in &sel.selected {
        if !is_valid_plugin_id(id) || !is_official_plugin_id(id) {
            continue;
        }
        st.hidden_bundled.remove(id);
        st.enabled.insert(id.clone(), true);
        // Remove stale older/same-version user copy so freshly installed bundled copy is active
        let up = udir.join(id);
        let bp = bdir.join(id);
        if up.exists() && bp.join("manifest.json").is_file() {
            let uver = read_manifest_version(&up);
            let bver = read_manifest_version(&bp);
            if let (Some(uv), Some(bv)) = (uver, bver) {
                if !semver_gt(&uv, &bv) {
                    let _ = fs::remove_dir_all(&up);
                }
            }
        }
    }

    st.last_installer_sync = Some(sync_key);
    let _ = save_state(app_dir, &st);
}

#[derive(Debug, Deserialize)]
struct HexpadPluginBundle {
    manifest: PluginManifest,
    code: String,
    #[serde(default)]
    helper_base64: Option<String>,
    #[serde(default)]
    assets: HashMap<String, String>,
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
    sync_installer_selection_if_needed(app_dir, bundled_dir);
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
    for name in bundle.assets.keys() {
        if !is_safe_filename(name) || name == "manifest.json" || name == &bundle.manifest.entry {
            return Err(format!("Invalid asset filename in bundle: {name}"));
        }
    }
    let dst = user_plugins_dir(app_dir).join(&bundle.manifest.id);
    // Keep an existing native helper when an update package ships only the script.
    let kept_helper = bundle.manifest.helper.as_deref()
        .filter(|_| bundle.helper_base64.is_none())
        .and_then(|h| resolve_installed_dir_for(app_dir, bundled_plugins_dir().as_deref(), &bundle.manifest.id).ok()
            .and_then(|d| resolve_helper_path(&d, h)))
        .and_then(|p| Some((p.file_name()?.to_os_string(), fs::read(&p).ok()?)));
    if dst.exists() {
        let _ = fs::remove_dir_all(&dst);
    }
    fs::create_dir_all(&dst).map_err(|e| format!("Cannot create plugin dir: {e}"))?;
    if let Some((n, bytes)) = kept_helper {
        let hp = dst.join(n);
        fs::write(&hp, bytes).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&hp, fs::Permissions::from_mode(0o755));
        }
    }
    for (name, content) in &bundle.assets {
        fs::write(dst.join(name), content).map_err(|e| e.to_string())?;
    }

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
pub fn plugin_catalog_i18n() -> Option<String> {
    find_catalog_dir().and_then(|d| fs::read_to_string(d.join("catalog-i18n.json")).ok())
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

/// Update exactly one installed plugin from a .hexpad-plugin package or a folder.
pub fn update_single_for(app_dir: &Path, bundled_dir: Option<&Path>, plugin_id: &str, path: &Path) -> Result<InstalledPluginInfo, String> {
    let cur_dir = resolve_installed_dir_for(app_dir, bundled_dir, plugin_id)?;
    let cur_ver = read_manifest_version(&cur_dir).unwrap_or_default();
    let manifest: PluginManifest = if path.is_dir() {
        let raw = fs::read_to_string(path.join("manifest.json")).map_err(|e| format!("Missing manifest.json: {e}"))?;
        serde_json::from_str(&raw).map_err(|e| format!("Invalid manifest.json: {e}"))?
    } else {
        let raw = fs::read_to_string(path).map_err(|e| format!("Cannot read plugin package: {e}"))?;
        serde_json::from_str::<HexpadPluginBundle>(&raw).map_err(|e| format!("Invalid .hexpad-plugin package JSON: {e}"))?.manifest
    };
    if manifest.id != plugin_id {
        return Err(format!("This package is for '{}', not '{plugin_id}'.", manifest.id));
    }
    if !semver_gt(&manifest.version, &cur_ver) {
        return Err(format!("Package version {} is not newer than installed {}.", manifest.version, cur_ver));
    }
    if let Some(req) = manifest.min_api.as_deref() {
        if semver_gt(req, env!("CARGO_PKG_VERSION")) {
            return Err(format!("This plugin requires HexPad {req} or newer."));
        }
    }
    if path.is_dir() { install_from_source_dir(app_dir, path) } else { install_from_bundle_file(app_dir, path) }
}

#[tauri::command]
pub fn plugin_update_single(plugin_id: String, path: String) -> Result<InstalledPluginInfo, String> {
    let bdir = bundled_plugins_dir();
    update_single_for(&crate::app_dir(), bdir.as_deref(), &plugin_id, Path::new(&path))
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
pub async fn plugin_invoke_helper_async(
    plugin_id: String,
    action: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || plugin_invoke_helper(plugin_id, action, payload))
        .await
        .map_err(|e| format!("Helper worker failed: {e}"))?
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

    let timeout_secs = if action.starts_with("download_") { 300 } else if action.starts_with("recognize_") { 120 } else if action.starts_with("export_") { 300 } else { 60 };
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


/* ---------- v2.7.1 Live Multi-Monitor RAM-Only Snipping (Zero Disk Writes) ---------- */

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnipMonitorMeta {
    pub index: usize,
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f32,
    pub is_primary: bool,
    #[serde(default)]
    pub capture_id: u32,
    #[serde(default)]
    pub capture_index: usize,
    #[serde(default)]
    pub hint: String,
}

#[derive(Default)]
struct SnipSession {
    frames: Vec<SnipMonitorMeta>,
    result_data_url: Option<String>,
    legacy: bool,
}

static SNIP_ACTIVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static SNIP_SESSION: std::sync::OnceLock<std::sync::Mutex<SnipSession>> = std::sync::OnceLock::new();

fn snip_session_lock() -> &'static std::sync::Mutex<SnipSession> {
    SNIP_SESSION.get_or_init(|| std::sync::Mutex::new(SnipSession::default()))
}

pub fn is_snip_active() -> bool {
    SNIP_ACTIVE.load(std::sync::atomic::Ordering::SeqCst)
}

/// Pure coordinate mapping from overlay CSS viewport selection to physical monitor image pixels.
pub fn map_overlay_selection_to_pixels(
    sel_x: f64,
    sel_y: f64,
    sel_w: f64,
    sel_h: f64,
    view_w: f64,
    view_h: f64,
    img_w: u32,
    img_h: u32,
) -> Result<(u32, u32, u32, u32), String> {
    if img_w == 0 || img_h == 0 {
        return Err("Captured monitor image is empty".to_string());
    }
    if view_w <= 0.0 || view_h <= 0.0 {
        return Err("Overlay viewport dimensions are invalid".to_string());
    }
    let scale_x = (img_w as f64) / view_w;
    let scale_y = (img_h as f64) / view_h;
    let px = (sel_x.max(0.0) * scale_x).round() as u32;
    let py = (sel_y.max(0.0) * scale_y).round() as u32;
    let cx = px.min(img_w.saturating_sub(1));
    let cy = py.min(img_h.saturating_sub(1));
    let raw_w = (sel_w.max(1.0) * scale_x).round().max(1.0) as u32;
    let raw_h = (sel_h.max(1.0) * scale_y).round().max(1.0) as u32;
    let cw = raw_w.min(img_w.saturating_sub(cx)).max(1);
    let ch = raw_h.min(img_h.saturating_sub(cy)).max(1);
    Ok((cx, cy, cw, ch))
}

/// Absolute desktop rectangle (physical pixels, may be negative) of a selection on a monitor.
pub fn snip_desktop_rect(m: &SnipMonitorMeta, r: (u32, u32, u32, u32)) -> (i32, i32, u32, u32) {
    (m.x + r.0 as i32, m.y + r.1 as i32, r.2, r.3)
}

#[derive(Debug, Clone, PartialEq)]
pub struct CaptureGeom {
    pub id: u32,
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub is_primary: bool,
}

fn rel_center(all: &[(i32, i32, u32, u32)], g: (i32, i32, u32, u32)) -> (f64, f64) {
    let minx = all.iter().map(|a| a.0 as f64).fold(f64::MAX, f64::min);
    let miny = all.iter().map(|a| a.1 as f64).fold(f64::MAX, f64::min);
    let maxx = all.iter().map(|a| a.0 as f64 + a.2 as f64).fold(f64::MIN, f64::max);
    let maxy = all.iter().map(|a| a.1 as f64 + a.3 as f64).fold(f64::MIN, f64::max);
    let cx = g.0 as f64 + g.2 as f64 / 2.0;
    let cy = g.1 as f64 + g.3 as f64 / 2.0;
    ((cx - minx) / (maxx - minx).max(1.0), (cy - miny) / (maxy - miny).max(1.0))
}

/// Pairs each host (windowing) monitor with the matching capture monitor, one-to-one.
pub fn pair_monitors(host: &mut [SnipMonitorMeta], caps: &[CaptureGeom]) {
    let hg: Vec<_> = host.iter().map(|m| (m.x, m.y, m.width, m.height)).collect();
    let cg: Vec<_> = caps.iter().map(|c| (c.x, c.y, c.width, c.height)).collect();
    let mut used = vec![false; caps.len()];
    for m in host.iter_mut() {
        let s = (m.scale_factor as f64).max(0.1);
        let near = |a: f64, b: f64| (a - b).abs() <= 2.0;
        let exact = caps.iter().enumerate().position(|(i, c)| !used[i] && c.x == m.x && c.y == m.y && c.width == m.width && c.height == m.height);
        let scaled = || caps.iter().enumerate().position(|(i, c)| {
            !used[i] && near(c.x as f64, m.x as f64 / s) && near(c.y as f64, m.y as f64 / s) && near(c.width as f64, m.width as f64 / s)
        });
        let pick = exact.or_else(scaled).or_else(|| {
            let (hx, hy) = rel_center(&hg, (m.x, m.y, m.width, m.height));
            caps.iter().enumerate().filter(|(i, _)| !used[*i]).min_by(|(_, a), (_, b)| {
                let d = |c: &CaptureGeom| { let (x, y) = rel_center(&cg, (c.x, c.y, c.width, c.height)); (x - hx).powi(2) + (y - hy).powi(2) };
                d(a).partial_cmp(&d(b)).unwrap_or(std::cmp::Ordering::Equal)
            }).map(|(i, _)| i)
        });
        if let Some(i) = pick {
            used[i] = true;
            m.capture_id = caps[i].id;
            m.capture_index = i;
            if !caps[i].name.trim().is_empty() { m.name = caps[i].name.clone(); }
        }
    }
}

fn snip_overlays(app: &tauri::AppHandle) -> Vec<tauri::WebviewWindow> {
    use tauri::Manager;
    app.webview_windows()
        .into_iter()
        .filter(|(label, _)| label == "snip-overlay" || label.starts_with("snip-overlay-"))
        .map(|(_, w)| w)
        .collect()
}

fn close_all_snip_overlays(app: &tauri::AppHandle) {
    for win in snip_overlays(app) {
        let _ = win.hide();
        let _ = win.destroy();
    }
}

fn restore_main_window(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
}

fn clear_snip_frames_in_ram() {
    if let Ok(mut g) = snip_session_lock().lock() {
        g.frames.clear();
    }
}

fn place_overlay(win: &tauri::WebviewWindow, m: &SnipMonitorMeta) {
    // Move first so the window adopts the target monitor's DPI, then size, then re-anchor.
    for _ in 0..2 {
        let _ = win.set_position(tauri::PhysicalPosition::new(m.x, m.y));
        let _ = win.set_size(tauri::PhysicalSize::new(m.width, m.height));
    }
    let _ = win.set_position(tauri::PhysicalPosition::new(m.x, m.y));
}

#[tauri::command]
pub async fn snip_start(app: tauri::AppHandle, hint: Option<String>) -> Result<Vec<SnipMonitorMeta>, String> {
    SNIP_ACTIVE.store(true, std::sync::atomic::Ordering::SeqCst);
    close_all_snip_overlays(&app);
    if let Ok(mut g) = snip_session_lock().lock() {
        *g = SnipSession::default();
    }
    let fail = |e: String| {
        close_all_snip_overlays(&app);
        clear_snip_frames_in_ram();
        SNIP_ACTIVE.store(false, std::sync::atomic::Ordering::SeqCst);
        restore_main_window(&app);
        Err(e)
    };

    // Geometry only: nothing is captured before the user confirms a region.
    let list = tauri::async_runtime::spawn_blocking(|| {
        plugin_invoke_helper("local-ocr".to_string(), "list_monitors".to_string(), serde_json::json!({}))
    })
    .await
    .map_err(|e| format!("Monitor enumeration failed: {e}"))
    .and_then(|r| r);
    let (caps, legacy): (Vec<CaptureGeom>, bool) = match list {
        Ok(v) => (
            v.get("monitors").and_then(|a| a.as_array()).map(|a| a.iter().map(|c| CaptureGeom {
                id: c.get("id").and_then(|x| x.as_u64()).unwrap_or(0) as u32,
                name: c.get("name").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                x: c.get("x").and_then(|x| x.as_i64()).unwrap_or(0) as i32,
                y: c.get("y").and_then(|x| x.as_i64()).unwrap_or(0) as i32,
                width: c.get("width").and_then(|x| x.as_u64()).unwrap_or(0) as u32,
                height: c.get("height").and_then(|x| x.as_u64()).unwrap_or(0) as u32,
                is_primary: c.get("is_primary").and_then(|x| x.as_bool()).unwrap_or(false),
            }).collect()).unwrap_or_default(),
            false,
        ),
        Err(e) if e.contains("Unknown ocr action") => (Vec::new(), true),
        Err(e) => return fail(e),
    };

    let primary = app.primary_monitor().ok().flatten().map(|m| *m.position());
    let hint = hint.unwrap_or_default();
    let mut metas: Vec<SnipMonitorMeta> = app
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .filter(|m| m.size().width > 0 && m.size().height > 0)
        .enumerate()
        .map(|(i, m)| SnipMonitorMeta {
            index: i,
            name: m.name().cloned().unwrap_or_else(|| format!("Display {}", i + 1)),
            x: m.position().x,
            y: m.position().y,
            width: m.size().width,
            height: m.size().height,
            scale_factor: m.scale_factor() as f32,
            is_primary: primary.map(|p| p == *m.position()).unwrap_or(i == 0),
            capture_id: 0,
            capture_index: i,
            hint: hint.clone(),
        })
        .collect();
    if metas.is_empty() {
        return fail("No monitors detected".to_string());
    }
    pair_monitors(&mut metas, &caps);
    if let Ok(mut g) = snip_session_lock().lock() {
        g.frames = metas.clone();
        g.legacy = legacy;
    }

    let mut created = 0usize;
    for m in &metas {
        let label = format!("snip-overlay-{}", m.index);
        let url = tauri::WebviewUrl::App(format!("snip.html#snip-overlay-{}", m.index).into());
        let builder = tauri::WebviewWindowBuilder::new(&app, &label, url)
            .title("HexPad Screen Snip")
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .shadow(false)
            .visible(false)
            .focused(false)
            .transparent(true)
            .background_color(tauri::window::Color(0, 0, 0, 0));
        if let Ok(win) = builder.build() {
            place_overlay(&win, m);
            let app_clone = app.clone();
            win.on_window_event(move |ev| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = ev {
                    api.prevent_close();
                    if is_snip_active() {
                        let _ = snip_cancel(app_clone.clone());
                    }
                }
            });
            created += 1;
        }
    }
    if created == 0 {
        return fail("Failed to create screen snip overlay windows".to_string());
    }
    Ok(metas)
}

#[tauri::command]
pub fn snip_get_monitor_meta(index: usize) -> Result<SnipMonitorMeta, String> {
    let g = snip_session_lock()
        .lock()
        .map_err(|_| "Snip session lock poisoned".to_string())?;
    g.frames
        .get(index)
        .cloned()
        .ok_or_else(|| format!("Monitor {index} not found"))
}

/// Shows an overlay only once its transparent selection surface is painted (no flash).
#[tauri::command]
pub fn snip_overlay_ready(app: tauri::AppHandle, index: usize) -> Result<(), String> {
    use tauri::Manager;
    let m = snip_get_monitor_meta(index)?;
    if let Some(win) = app.get_webview_window(&format!("snip-overlay-{index}")) {
        place_overlay(&win, &m);
        let _ = win.show();
        place_overlay(&win, &m);
        let under_cursor = app.cursor_position().map(|c| {
            c.x >= m.x as f64 && c.y >= m.y as f64 && c.x < (m.x + m.width as i32) as f64 && c.y < (m.y + m.height as i32) as f64
        }).unwrap_or(m.is_primary);
        if under_cursor {
            let _ = win.set_focus();
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn snip_commit_crop(
    app: tauri::AppHandle,
    monitor_index: usize,
    sel_x: f64,
    sel_y: f64,
    sel_w: f64,
    sel_h: f64,
    view_w: f64,
    view_h: f64,
) -> Result<bool, String> {
    use tauri::Emitter;
    let (meta, legacy) = {
        let mut g = snip_session_lock()
            .lock()
            .map_err(|_| "Snip session lock poisoned".to_string())?;
        let taken = std::mem::take(&mut g.frames);
        (taken.into_iter().nth(monitor_index), g.legacy)
    };
    close_all_snip_overlays(&app);

    let finish = |r: Result<String, String>| {
        restore_main_window(&app);
        SNIP_ACTIVE.store(false, std::sync::atomic::Ordering::SeqCst);
        match r {
            Ok(b64) => {
                if let Ok(mut g) = snip_session_lock().lock() {
                    g.result_data_url = Some(format!("data:image/png;base64,{b64}"));
                }
                let _ = app.emit("hexpad-snip-done", serde_json::json!({ "ok": true }));
                Ok(true)
            }
            Err(e) => {
                let _ = app.emit("hexpad-snip-done", serde_json::json!({ "ok": false }));
                Err(e)
            }
        }
    };
    let Some(m) = meta else { return finish(Err(format!("Monitor {monitor_index} not available"))) };
    let rect = match map_overlay_selection_to_pixels(sel_x, sel_y, sel_w, sel_h, view_w, view_h, m.width, m.height) {
        Ok(r) => r,
        Err(e) => return finish(Err(e)),
    };
    let (px, py, pw, ph) = rect;
    let res = tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        // Let the compositor drop the overlays before the live capture.
        std::thread::sleep(Duration::from_millis(120));
        let (mw, mh) = (m.width as f64, m.height as f64);
        let val = if legacy {
            let all = plugin_invoke_helper("local-ocr".into(), "capture_all_screens".into(), serde_json::json!({}))?;
            let arr = all.get("monitors").and_then(|a| a.as_array()).ok_or("No monitors")?;
            let item = arr.iter().find(|c| c.get("x").and_then(|v| v.as_i64()) == Some(m.x as i64) && c.get("y").and_then(|v| v.as_i64()) == Some(m.y as i64))
                .or_else(|| arr.get(m.index)).ok_or("Monitor not found")?;
            plugin_invoke_helper("local-ocr".into(), "crop_png".into(), serde_json::json!({
                "base64_png": item.get("base64_png"), "x": px, "y": py, "width": pw, "height": ph }))?
        } else {
            plugin_invoke_helper("local-ocr".into(), "capture_region".into(), serde_json::json!({
                "monitor_id": m.capture_id,
                "monitor_index": m.capture_index,
                "fx": px as f64 / mw, "fy": py as f64 / mh, "fw": pw as f64 / mw, "fh": ph as f64 / mh,
            }))?
        };
        let b64 = val.get("base64_png").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if b64.is_empty() { Err("Capture helper returned empty image".into()) } else { Ok(b64) }
    })
    .await
    .map_err(|e| format!("Capture worker failed: {e}"))
    .and_then(|r| r);
    finish(res)
}

#[tauri::command]
pub fn snip_cancel(app: tauri::AppHandle) -> Result<bool, String> {
    use tauri::Emitter;
    close_all_snip_overlays(&app);
    if let Ok(mut g) = snip_session_lock().lock() {
        *g = SnipSession::default();
    }
    restore_main_window(&app);
    SNIP_ACTIVE.store(false, std::sync::atomic::Ordering::SeqCst);
    let _ = app.emit("hexpad-snip-done", serde_json::json!({ "ok": false }));
    Ok(true)
}

#[tauri::command]
pub fn snip_take_result() -> Result<Option<String>, String> {
    let mut g = snip_session_lock()
        .lock()
        .map_err(|_| "Snip session lock poisoned".to_string())?;
    Ok(g.result_data_url.take())
}
#[cfg(test)]
mod tests {
    #[test]
    fn single_plugin_update_requires_same_id_and_newer_version() {
        let base = std::env::temp_dir().join(format!("hexpad_upd_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let app = base.join("app");
        let bundled = base.join("bundled");
        std::fs::create_dir_all(bundled.join("regex-lab")).unwrap();
        std::fs::write(bundled.join("regex-lab/manifest.json"), r#"{"id":"regex-lab","name":"R","version":"2.8.0"}"#).unwrap();
        std::fs::write(bundled.join("regex-lab/plugin.js"), "").unwrap();
        let pkg = base.join("p.hexpad-plugin");
        let mk = |id: &str, v: &str| format!(r#"{{"manifest":{{"id":"{id}","name":"R","version":"{v}"}},"code":"//x","assets":{{"i18n.json":"{{}}"}}}}"#);
        std::fs::write(&pkg, mk("csv-tools", "9.0.0")).unwrap();
        assert!(super::update_single_for(&app, Some(&bundled), "regex-lab", &pkg).is_err());
        std::fs::write(&pkg, mk("regex-lab", "2.8.0")).unwrap();
        assert!(super::update_single_for(&app, Some(&bundled), "regex-lab", &pkg).is_err());
        std::fs::write(&pkg, mk("regex-lab", "2.8.1")).unwrap();
        let info = super::update_single_for(&app, Some(&bundled), "regex-lab", &pkg).unwrap();
        assert_eq!(info.version, "2.8.1");
        assert!(app.join("plugins/regex-lab/i18n.json").is_file());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn installer_selection_sync_removes_deselected_and_keeps_third_party() {
        let base = std::env::temp_dir().join(format!("hexpad_sync_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let app = base.join("appdata");
        let bundled = base.join("bundled");
        fs::create_dir_all(app.join("plugins/pdf-studio")).unwrap();
        fs::create_dir_all(app.join("plugins/custom-user-plugin")).unwrap();
        fs::create_dir_all(bundled.join("regex-lab")).unwrap();

        let mk_manifest = |id: &str, ver: &str| {
            format!(r#"{{"id":"{id}","name":"{id}","version":"{ver}","kind":"js","mode":"dock","entry":"plugin.js"}}"#)
        };
        fs::write(app.join("plugins/pdf-studio/manifest.json"), mk_manifest("pdf-studio", "2.6.3")).unwrap();
        fs::write(app.join("plugins/pdf-studio/plugin.js"), "").unwrap();
        fs::write(app.join("plugins/custom-user-plugin/manifest.json"), mk_manifest("custom-user-plugin", "1.0.0")).unwrap();
        fs::write(app.join("plugins/custom-user-plugin/plugin.js"), "").unwrap();
        fs::write(bundled.join("regex-lab/manifest.json"), mk_manifest("regex-lab", "2.6.4")).unwrap();
        fs::write(bundled.join("regex-lab/plugin.js"), "").unwrap();
        fs::write(
            bundled.join(".installer-selection.json"),
            r#"{"version":"2.6.4","stamp":"123456","selected":["regex-lab"],"deselected":["pdf-studio"]}"#,
        ).unwrap();

        let list = list_installed_for(&app, Some(&bundled));
        let ids: Vec<&str> = list.iter().map(|p| p.id.as_str()).collect();
        assert!(ids.contains(&"regex-lab"));
        assert!(ids.contains(&"custom-user-plugin"));
        assert!(!ids.contains(&"pdf-studio"));
        assert!(!app.join("plugins/pdf-studio").exists());

        // Subsequent in-app install of pdf-studio must NOT be wiped by same installer stamp
        fs::create_dir_all(app.join("plugins/pdf-studio")).unwrap();
        fs::write(app.join("plugins/pdf-studio/manifest.json"), mk_manifest("pdf-studio", "2.6.4")).unwrap();
        fs::write(app.join("plugins/pdf-studio/plugin.js"), "").unwrap();
        let list2 = list_installed_for(&app, Some(&bundled));
        assert!(list2.iter().any(|p| p.id == "pdf-studio"));

        let _ = fs::remove_dir_all(&base);
    }

    use super::*;

    fn mk_tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("hexpad-v230-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn test_multi_monitor_crop_coord_mapping() {
        // 4K 125% DPI monitor: CSS viewport 3072x1728 -> physical 3840x2160
        let (x, y, w, h) = map_overlay_selection_to_pixels(100.0, 200.0, 400.0, 160.0, 3072.0, 1728.0, 3840, 2160).unwrap();
        assert_eq!((x, y, w, h), (125, 250, 500, 200));

        // 1080p 100% DPI secondary monitor with out-of-bounds clamping
        let (x2, y2, w2, h2) = map_overlay_selection_to_pixels(1800.0, 1000.0, 500.0, 300.0, 1920.0, 1080.0, 1920, 1080).unwrap();
        assert_eq!((x2, y2, w2, h2), (1800, 1000, 120, 80));

        // Invalid dimensions return Err cleanly without panic
        assert!(map_overlay_selection_to_pixels(0.0, 0.0, 10.0, 10.0, 0.0, 1080.0, 1920, 1080).is_err());
        assert!(map_overlay_selection_to_pixels(0.0, 0.0, 10.0, 10.0, 1920.0, 1080.0, 0, 1080).is_err());
    }

    #[test]
    fn test_snip_session_ram_lifecycle() {
        let mk = |index: usize, x: i32, y: i32, width: u32, height: u32, scale_factor: f32| SnipMonitorMeta {
            index, name: format!("Display {}", index + 1), x, y, width, height, scale_factor,
            is_primary: index == 0, capture_id: 0, capture_index: index, hint: String::new(),
        };
        {
            let mut g = snip_session_lock().lock().unwrap();
            g.frames = vec![mk(0, 0, 0, 3840, 2160, 1.25), mk(1, 3840, 1067, 1920, 1080, 1.0)];
            g.result_data_url = Some("data:image/png;base64,AAAA".into());
        }
        assert_eq!(snip_get_monitor_meta(0).unwrap().width, 3840);
        assert_eq!(snip_get_monitor_meta(1).unwrap().x, 3840);
        assert!(snip_get_monitor_meta(2).is_err());
        assert_eq!(snip_take_result().unwrap().as_deref(), Some("data:image/png;base64,AAAA"));
        assert!(snip_take_result().unwrap().is_none());
        clear_snip_frames_in_ram();
        assert!(snip_get_monitor_meta(0).is_err());
    }

    #[test]
    fn snip_negative_offset_and_mixed_dpi_pairing() {
        let mk = |index: usize, x: i32, y: i32, width: u32, height: u32, scale_factor: f32| SnipMonitorMeta {
            index, name: String::new(), x, y, width, height, scale_factor,
            is_primary: index == 0, capture_id: 0, capture_index: index, hint: String::new(),
        };
        let cg = |id: u32, x: i32, y: i32, width: u32, height: u32| CaptureGeom { id, name: format!("M{id}"), x, y, width, height, is_primary: id == 10 };
        // Second monitor left of and above the primary, 150% scaling.
        let mut host = vec![mk(0, 0, 0, 3840, 2160, 1.25), mk(1, -2560, -400, 2560, 1440, 1.5)];
        pair_monitors(&mut host, &[cg(20, -2560, -400, 2560, 1440), cg(10, 0, 0, 3840, 2160)]);
        assert_eq!((host[0].capture_id, host[0].capture_index), (10, 1));
        assert_eq!((host[1].capture_id, host[1].capture_index), (20, 0));
        let r = map_overlay_selection_to_pixels(100.0, 200.0, 300.0, 100.0, 2560.0 / 1.5, 960.0, 2560, 1440).unwrap();
        assert_eq!(r, (150, 300, 450, 150));
        assert_eq!(snip_desktop_rect(&host[1], r), (-2410, -100, 450, 150));
        // Logical-coordinate capture backends (macOS) still pair correctly.
        let mut mac = vec![mk(0, 0, 0, 2880, 1800, 2.0), mk(1, -3840, 0, 3840, 2160, 2.0)];
        pair_monitors(&mut mac, &[cg(20, -1920, 0, 1920, 1080), cg(10, 0, 0, 1440, 900)]);
        assert_eq!((mac[0].capture_id, mac[1].capture_id), (10, 20));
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
        {
            let mut g = snip_session_lock().lock().unwrap();
            g.result_data_url = Some("abc123".into());
        }
        assert_eq!(snip_take_result().unwrap().as_deref(), Some("abc123"));
        assert_eq!(snip_take_result().unwrap(), None);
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
