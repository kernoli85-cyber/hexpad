//! HexPad v2.7.0 — Portable mode switching, per-plugin storage and plugin file IO.
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

pub fn dir_is_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".hexpad-probe-{}", std::process::id()));
    match fs::OpenOptions::new().write(true).create_new(true).open(&probe) {
        Ok(f) => {
            drop(f);
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

pub fn copy_tree(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("Cannot create {}: {e}", dst.display()))?;
    for entry in fs::read_dir(src).map_err(|e| format!("Cannot read {}: {e}", src.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let ft = entry.file_type().map_err(|e| e.to_string())?;
        if ft.is_symlink() {
            continue;
        }
        let sp = entry.path();
        let dp = dst.join(entry.file_name());
        if ft.is_dir() {
            copy_tree(&sp, &dp)?;
        } else {
            fs::copy(&sp, &dp).map_err(|e| format!("Cannot copy {}: {e}", sp.display()))?;
        }
    }
    Ok(())
}

/// Copy profile data (settings, session, plugins, …) into the target data directory.
pub fn migrate_profile(from: &Path, to: &Path) -> Result<(), String> {
    if from == to || !from.is_dir() {
        fs::create_dir_all(to).map_err(|e| e.to_string())?;
        return Ok(());
    }
    copy_tree(from, to)
}

/// Switch the mode of the executable living in `exe_dir`, carrying the profile along.
pub fn switch_mode_in(exe_dir: &Path, fallback_base: &Path, enable: bool) -> Result<(), String> {
    let (cur, was_portable, _) = crate::resolve_app_dir_from(Some(exe_dir), fallback_base);
    if was_portable == enable {
        return Ok(());
    }
    if !dir_is_writable(exe_dir) {
        return Err("READONLY_EXE_DIR".to_string());
    }
    let flag = exe_dir.join("portable.flag");
    if enable {
        let target = exe_dir.join("HexPad-Data");
        migrate_profile(&cur, &target)?;
        fs::write(&flag, b"HexPad Portable Mode\n").map_err(|e| e.to_string())?;
    } else {
        let target = fallback_base.join("HexPad");
        migrate_profile(&cur, &target)?;
        if flag.exists() {
            fs::remove_file(&flag).map_err(|e| e.to_string())?;
        }
        let cfg = exe_dir.join("hexpad-portable.json");
        if cfg.exists() {
            fs::remove_file(&cfg).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortableCopy {
    pub dir: String,
    pub exe: String,
}

/// Create a self-contained portable copy of HexPad inside `parent`.
pub fn create_portable_copy_in(exe: &Path, profile: &Path, parent: &Path) -> Result<PortableCopy, String> {
    let exe_dir = exe.parent().ok_or("Cannot determine executable directory")?;
    let exe_name = exe.file_name().ok_or("Cannot determine executable name")?;
    let dst = if parent.file_name().map(|n| n == "HexPad-Portable").unwrap_or(false) {
        parent.to_path_buf()
    } else {
        parent.join("HexPad-Portable")
    };
    if dst == exe_dir {
        return Err("Please choose a different folder for the portable copy.".to_string());
    }
    fs::create_dir_all(&dst).map_err(|e| format!("Cannot create {}: {e}", dst.display()))?;
    if !dir_is_writable(&dst) {
        return Err(format!("Folder is not writable: {}", dst.display()));
    }
    let dst_exe = dst.join(exe_name);
    fs::copy(exe, &dst_exe).map_err(|e| format!("Cannot copy HexPad: {e}"))?;
    for sub in ["plugins", "official-plugins"] {
        let s = exe_dir.join(sub);
        if s.is_dir() {
            copy_tree(&s, &dst.join(sub))?;
        }
    }
    migrate_profile(profile, &dst.join("HexPad-Data"))?;
    fs::write(dst.join("portable.flag"), b"HexPad Portable Mode\n").map_err(|e| e.to_string())?;
    Ok(PortableCopy {
        dir: dst.to_string_lossy().to_string(),
        exe: dst_exe.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub fn portable_create_copy(title: String) -> Result<Option<PortableCopy>, String> {
    let Some(parent) = rfd::FileDialog::new().set_title(&title).pick_folder() else {
        return Ok(None);
    };
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    create_portable_copy_in(&exe, &crate::app_dir(), &parent).map(Some)
}

#[tauri::command]
pub fn portable_open_folder(dir: String) -> Result<(), String> {
    let p = PathBuf::from(&dir);
    if !p.is_dir() {
        return Err("Folder not found".to_string());
    }
    let opener = if cfg!(windows) { "explorer" } else if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    std::process::Command::new(opener).arg(&p).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/* ---------- Per-plugin persistent storage ---------- */

fn storage_path(app: &Path, plugin_id: &str) -> Result<PathBuf, String> {
    if !crate::v230::is_valid_plugin_id(plugin_id) {
        return Err(format!("Invalid plugin id: {plugin_id}"));
    }
    Ok(app.join("plugin-data").join(format!("{plugin_id}.json")))
}

#[tauri::command]
pub fn plugin_storage_load(plugin_id: String) -> Result<Option<String>, String> {
    let p = storage_path(&crate::app_dir(), &plugin_id)?;
    Ok(fs::read_to_string(p).ok())
}

#[tauri::command]
pub fn plugin_storage_save(plugin_id: String, data: String) -> Result<(), String> {
    if data.len() > 8 * 1024 * 1024 {
        return Err("Plugin storage exceeds 8 MB".to_string());
    }
    let p = storage_path(&crate::app_dir(), &plugin_id)?;
    if let Some(d) = p.parent() {
        fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    fs::write(p, data).map_err(|e| e.to_string())
}

/* ---------- User-chosen text file import/export for plugins ---------- */

#[derive(Serialize)]
pub struct PickedText {
    pub path: String,
    pub name: String,
    pub text: String,
}

fn dialog(title: &str, filters: &[(String, Vec<String>)]) -> rfd::FileDialog {
    let mut dlg = rfd::FileDialog::new().set_title(title);
    for (label, exts) in filters {
        let refs: Vec<&str> = exts.iter().map(|s| s.as_str()).collect();
        dlg = dlg.add_filter(label, &refs);
    }
    dlg
}

#[tauri::command]
pub fn plugin_import_text(title: String, filters: Vec<(String, Vec<String>)>) -> Result<Option<PickedText>, String> {
    let Some(p) = dialog(&title, &filters).pick_file() else { return Ok(None) };
    let meta = fs::metadata(&p).map_err(|e| e.to_string())?;
    if meta.len() > 16 * 1024 * 1024 {
        return Err("File is larger than 16 MB".to_string());
    }
    let bytes = fs::read(&p).map_err(|e| e.to_string())?;
    Ok(Some(PickedText {
        path: p.to_string_lossy().to_string(),
        name: p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        text: String::from_utf8_lossy(&bytes).into_owned(),
    }))
}

#[tauri::command]
pub fn plugin_export_text(title: String, filters: Vec<(String, Vec<String>)>, default_name: String, text: String) -> Result<Option<String>, String> {
    let Some(p) = dialog(&title, &filters).set_file_name(&default_name).save_file() else { return Ok(None) };
    fs::write(&p, text.as_bytes()).map_err(|e| e.to_string())?;
    Ok(Some(p.to_string_lossy().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("hexpad-v270-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn portable_switch_migrates_profile_both_ways() {
        let root = tmp("switch");
        let exe = root.join("exe");
        let fb = root.join("fb");
        fs::create_dir_all(&exe).unwrap();
        fs::create_dir_all(fb.join("HexPad")).unwrap();
        fs::write(fb.join("HexPad/settings.json"), "A").unwrap();
        switch_mode_in(&exe, &fb, true).unwrap();
        assert!(exe.join("portable.flag").is_file());
        assert_eq!(fs::read_to_string(exe.join("HexPad-Data/settings.json")).unwrap(), "A");
        fs::write(exe.join("HexPad-Data/settings.json"), "B").unwrap();
        switch_mode_in(&exe, &fb, false).unwrap();
        assert!(!exe.join("portable.flag").exists());
        assert_eq!(fs::read_to_string(fb.join("HexPad/settings.json")).unwrap(), "B");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn portable_copy_contains_exe_plugins_and_profile() {
        let root = tmp("copy");
        let inst = root.join("inst");
        fs::create_dir_all(inst.join("plugins/regex-lab")).unwrap();
        fs::write(inst.join("plugins/regex-lab/manifest.json"), "{}").unwrap();
        let exe = inst.join("hexpad.exe");
        fs::write(&exe, "bin").unwrap();
        let prof = root.join("prof");
        fs::create_dir_all(&prof).unwrap();
        fs::write(prof.join("settings.json"), "{}").unwrap();
        let target = root.join("usb");
        fs::create_dir_all(&target).unwrap();
        let c = create_portable_copy_in(&exe, &prof, &target).unwrap();
        let d = PathBuf::from(c.dir);
        assert!(d.join("hexpad.exe").is_file());
        assert!(d.join("portable.flag").is_file());
        assert!(d.join("plugins/regex-lab/manifest.json").is_file());
        assert!(d.join("HexPad-Data/settings.json").is_file());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn plugin_storage_rejects_bad_ids() {
        assert!(storage_path(Path::new("x"), "../evil").is_err());
        assert!(storage_path(Path::new("x"), "hex-templates").is_ok());
    }
}
