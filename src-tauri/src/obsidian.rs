//! "Push to Obsidian": writes the daily review into the vault's daily note.
//!
//! The vault is found by name in Obsidian's own registry (`obsidian.json`,
//! `%APPDATA%\obsidian\obsidian.json` on Windows), falling back to a folder of
//! that name in the home or Documents directory. The setting may also hold an
//! absolute path to the vault folder.

use std::path::{Path, PathBuf};

use crate::db::{err, validate_date, CmdResult};

const DAILY_DIR: &str = "Daily Notes";
const SEPARATOR: &str = "\n\n---\n\n";

fn env_path(var: &str) -> Option<PathBuf> {
    std::env::var_os(var).filter(|v| !v.is_empty()).map(PathBuf::from)
}

fn home() -> Option<PathBuf> {
    env_path("USERPROFILE").or_else(|| env_path("HOME"))
}

/// Candidate locations of Obsidian's vault registry.
fn registry_files() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(a) = env_path("APPDATA") {
        out.push(a.join("obsidian").join("obsidian.json"));
    }
    if let Some(h) = home() {
        out.push(h.join("Library/Application Support/obsidian/obsidian.json"));
        out.push(h.join(".config/obsidian/obsidian.json"));
    }
    out
}

/// Vault folders listed in an obsidian.json document.
fn registry_vaults(json: &str) -> Vec<PathBuf> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else {
        return vec![];
    };
    v.get("vaults")
        .and_then(|x| x.as_object())
        .map(|m| {
            m.values()
                .filter_map(|e| e.get("path").and_then(|p| p.as_str()))
                .map(PathBuf::from)
                .collect()
        })
        .unwrap_or_default()
}

fn name_matches(path: &Path, name: &str) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.eq_ignore_ascii_case(name))
}

/// Resolves the vault folder for `vault` (a vault name, or an absolute path).
pub fn resolve_vault(vault: &str, registries: &[PathBuf], fallbacks: &[PathBuf]) -> CmdResult<PathBuf> {
    let vault = vault.trim();
    if vault.is_empty() {
        return err("set your Obsidian vault name in Settings → General first");
    }
    let as_path = PathBuf::from(vault);
    if as_path.is_absolute() {
        return if as_path.is_dir() {
            Ok(as_path)
        } else {
            err(format!("vault folder {} does not exist", as_path.display()))
        };
    }
    if vault.contains(['/', '\\']) || vault == "." || vault == ".." {
        return err("the vault setting must be a vault name or an absolute folder path");
    }
    for reg in registries {
        if let Ok(text) = std::fs::read_to_string(reg) {
            if let Some(p) = registry_vaults(&text).into_iter().find(|p| name_matches(p, vault) && p.is_dir()) {
                return Ok(p);
            }
        }
    }
    for base in fallbacks {
        let p = base.join(vault);
        if p.is_dir() {
            return Ok(p);
        }
    }
    err(format!(
        "could not find the Obsidian vault '{vault}' (not in Obsidian's vault list, nor in your home or Documents folder); \
         you can put the vault's full folder path in Settings instead"
    ))
}

/// Writes `content` to `{vault}/Daily Notes/{date}.md`, appending under a `---`
/// separator when the note already exists. Returns the file path.
pub fn write_daily_note(vault_dir: &Path, date: &str, content: &str) -> CmdResult<PathBuf> {
    validate_date(date)?;
    let dir = vault_dir.join(DAILY_DIR);
    std::fs::create_dir_all(&dir)?;
    let file = dir.join(format!("{date}.md"));
    let body = content.trim_end().to_string() + "\n";
    if file.exists() {
        let existing = std::fs::read_to_string(&file)?;
        let mut out = existing.trim_end().to_string();
        if !out.is_empty() {
            out.push_str(SEPARATOR);
        }
        out.push_str(&body);
        std::fs::write(&file, out)?;
    } else {
        std::fs::write(&file, body)?;
    }
    Ok(file)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn export_to_obsidian(date: String, content: String, vault_name: String) -> CmdResult<String> {
    if content.trim().is_empty() {
        return err("nothing to export: generate the review first");
    }
    let fallbacks: Vec<PathBuf> = home()
        .map(|h| vec![h.clone(), h.join("Documents"), h.join("OneDrive").join("Documents")])
        .unwrap_or_default();
    let vault = resolve_vault(&vault_name, &registry_files(), &fallbacks)?;
    let file = write_daily_note(&vault, &date, &content)?;
    Ok(file.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("palace-obsidian-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn finds_vault_via_registry_then_fallback() {
        let root = tmp("resolve");
        let vault = root.join("Brain");
        std::fs::create_dir_all(&vault).unwrap();
        let reg = root.join("obsidian.json");
        let json = serde_json::json!({"vaults": {"abc": {"path": vault.to_string_lossy(), "ts": 1}}});
        std::fs::write(&reg, json.to_string()).unwrap();

        assert_eq!(resolve_vault("brain", &[reg.clone()], &[]).unwrap(), vault);
        assert_eq!(resolve_vault("Brain", &[], &[root.clone()]).unwrap(), vault);
        assert_eq!(resolve_vault(vault.to_str().unwrap(), &[], &[]).unwrap(), vault);
        assert!(resolve_vault("Missing", &[reg], &[root.clone()]).is_err());
        assert!(resolve_vault("../etc", &[], &[root.clone()]).is_err());
        assert!(resolve_vault("  ", &[], &[]).is_err());
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn appends_under_separator() {
        let vault = tmp("write");
        let f = write_daily_note(&vault, "2026-12-03", "# Review\nfirst").unwrap();
        assert_eq!(f, vault.join("Daily Notes").join("2026-12-03.md"));
        write_daily_note(&vault, "2026-12-03", "second\n\n").unwrap();
        let text = std::fs::read_to_string(&f).unwrap();
        assert_eq!(text, "# Review\nfirst\n\n---\n\nsecond\n");
        assert!(write_daily_note(&vault, "12/03/2026", "x").is_err());
        std::fs::remove_dir_all(vault).ok();
    }
}
