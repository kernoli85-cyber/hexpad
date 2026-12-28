// HexPad v2.1.0 — Live Git Diff Hunks & Line Blame
// Computes accurate added / modified / deleted hunks against HEAD
// directly against the live (potentially unsaved) editor buffer.

use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct GitHunk {
    pub kind: String, // "added" | "modified" | "deleted"
    pub old_start: u32,
    pub old_count: u32,
    pub new_start: u32,
    pub new_count: u32,
    pub old_lines: Vec<String>,
    pub new_lines: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct GitLineBlame {
    pub hash: String,
    pub author: String,
    pub date: String,
    pub summary: String,
}

fn git_cmd(dir: &Path) -> std::process::Command {
    let mut cmd = std::process::Command::new("git");
    cmd.args(["-c", "core.quotepath=false"]).arg("-C").arg(dir);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    cmd
}

fn split_norm_lines(text: &str) -> Vec<String> {
    if text.is_empty() {
        return Vec::new();
    }
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines: Vec<String> = normalized.split('\n').map(|s| s.to_string()).collect();
    if normalized.ends_with('\n') {
        lines.pop();
    }
    lines
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Op {
    Eq(usize, usize),
    Del(usize),
    Ins(usize),
}

/// Computes line-level diff hunks (added, modified, deleted) between old_text (HEAD)
/// and new_text (current editor buffer). Pure & deterministic, unit-tested below.
pub fn compute_git_hunks(old_text: &str, new_text: &str) -> Vec<GitHunk> {
    let a = split_norm_lines(old_text);
    let b = split_norm_lines(new_text);
    if a == b {
        return Vec::new();
    }

    // Trim common prefix and suffix for speed on large files
    let mut prefix = 0usize;
    while prefix < a.len() && prefix < b.len() && a[prefix] == b[prefix] {
        prefix += 1;
    }
    let mut suffix = 0usize;
    while suffix + prefix < a.len()
        && suffix + prefix < b.len()
        && a[a.len() - 1 - suffix] == b[b.len() - 1 - suffix]
    {
        suffix += 1;
    }

    let a_mid = &a[prefix..a.len() - suffix];
    let b_mid = &b[prefix..b.len() - suffix];

    let mut ops: Vec<Op> = Vec::new();
    for i in 0..prefix {
        ops.push(Op::Eq(i, i));
    }

    let m = a_mid.len();
    let n = b_mid.len();

    if m == 0 {
        for j in 0..n {
            ops.push(Op::Ins(prefix + j));
        }
    } else if n == 0 {
        for i in 0..m {
            ops.push(Op::Del(prefix + i));
        }
    } else if m.saturating_mul(n) <= 2_500_000 {
        // Exact LCS DP on the differing middle slice
        let cols = n + 1;
        let mut dp = vec![0u32; (m + 1) * cols];
        for i in (0..m).rev() {
            for j in (0..n).rev() {
                dp[i * cols + j] = if a_mid[i] == b_mid[j] {
                    dp[(i + 1) * cols + (j + 1)] + 1
                } else {
                    dp[(i + 1) * cols + j].max(dp[i * cols + (j + 1)])
                };
            }
        }
        let (mut i, mut j) = (0usize, 0usize);
        while i < m && j < n {
            if a_mid[i] == b_mid[j] {
                ops.push(Op::Eq(prefix + i, prefix + j));
                i += 1;
                j += 1;
            } else if dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)] {
                ops.push(Op::Del(prefix + i));
                i += 1;
            } else {
                ops.push(Op::Ins(prefix + j));
                j += 1;
            }
        }
        while i < m {
            ops.push(Op::Del(prefix + i));
            i += 1;
        }
        while j < n {
            ops.push(Op::Ins(prefix + j));
            j += 1;
        }
    } else {
        // Fallback for gigantic diff slices: single modified hunk over the middle
        for i in 0..m {
            ops.push(Op::Del(prefix + i));
        }
        for j in 0..n {
            ops.push(Op::Ins(prefix + j));
        }
    }

    for k in 0..suffix {
        ops.push(Op::Eq(a.len() - suffix + k, b.len() - suffix + k));
    }

    // Group contiguous non-Eq ops into GitHunks
    let mut hunks: Vec<GitHunk> = Vec::new();
    let mut idx = 0usize;
    let mut cur_old = 0usize;
    let mut cur_new = 0usize;
    while idx < ops.len() {
        match ops[idx] {
            Op::Eq(oi, ni) => {
                cur_old = oi + 1;
                cur_new = ni + 1;
                idx += 1;
            }
            Op::Del(_) | Op::Ins(_) => {
                let hunk_old_start = cur_old;
                let hunk_new_start = cur_new;
                let mut old_lines = Vec::new();
                let mut new_lines = Vec::new();
                while idx < ops.len() {
                    match ops[idx] {
                        Op::Del(oi) => {
                            old_lines.push(a[oi].clone());
                            cur_old = oi + 1;
                            idx += 1;
                        }
                        Op::Ins(ni) => {
                            new_lines.push(b[ni].clone());
                            cur_new = ni + 1;
                            idx += 1;
                        }
                        Op::Eq(_, _) => break,
                    }
                }
                let kind = if old_lines.is_empty() {
                    "added"
                } else if new_lines.is_empty() {
                    "deleted"
                } else {
                    "modified"
                };
                // Anchor pure deletions on a valid 1-based line in the new document
                let new_start_1 = if new_lines.is_empty() {
                    if b.is_empty() {
                        1
                    } else {
                        (hunk_new_start + 1).min(b.len()) as u32
                    }
                } else {
                    (hunk_new_start + 1) as u32
                };
                let old_start_1 = if old_lines.is_empty() {
                    (hunk_old_start + 1) as u32
                } else {
                    (hunk_old_start + 1) as u32
                };
                hunks.push(GitHunk {
                    kind: kind.to_string(),
                    old_start: old_start_1,
                    old_count: old_lines.len() as u32,
                    new_start: new_start_1,
                    new_count: new_lines.len() as u32,
                    old_lines,
                    new_lines,
                });
            }
        }
    }

    hunks
}

#[tauri::command]
pub fn git_diff_hunks(
    path: String,
    current_content: Option<String>,
) -> Result<Option<Vec<GitHunk>>, String> {
    let p = Path::new(&path);
    let dir = p.parent().unwrap_or(p);
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    if name.is_empty() {
        return Ok(None);
    }

    // Verify file is inside a git repo
    let root_out = git_cmd(dir)
        .args(["rev-parse", "--show-toplevel"])
        .output()
        .map_err(|e| e.to_string())?;
    if !root_out.status.success() {
        return Ok(None);
    }

    // Resolve repo-relative path for HEAD:<relpath>
    let rel_out = git_cmd(dir)
        .args(["ls-files", "--full-name", "--", &name])
        .output()
        .map_err(|e| e.to_string())?;
    let rel = String::from_utf8_lossy(&rel_out.stdout).trim().to_string();
    if rel.is_empty() {
        // Untracked file — treat all current lines as added if non-empty
        let cur = match current_content {
            Some(c) => c,
            None => std::fs::read_to_string(p).unwrap_or_default(),
        };
        let hunks = compute_git_hunks("", &cur);
        return Ok(Some(hunks));
    }

    let show_spec = format!("HEAD:{}", rel.replace('\\', "/"));
    let head_out = git_cmd(dir)
        .args(["show", &show_spec])
        .output()
        .map_err(|e| e.to_string())?;
    let head_text = if head_out.status.success() {
        String::from_utf8_lossy(&head_out.stdout).to_string()
    } else {
        String::new()
    };

    let cur_text = match current_content {
        Some(c) => c,
        None => std::fs::read_to_string(p).map_err(|e| e.to_string())?,
    };

    Ok(Some(compute_git_hunks(&head_text, &cur_text)))
}

fn format_unix_date(secs: i64) -> String {
    // Civil date from Unix timestamp (Howard Hinnant algorithm, UTC)
    let days = secs.div_euclid(86_400);
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let yr = if m <= 2 { y + 1 } else { y };
    format!("{:04}-{:02}-{:02}", yr, m, d)
}

pub fn parse_blame_porcelain(raw: &str) -> Option<GitLineBlame> {
    let mut lines = raw.lines();
    let first = lines.next()?;
    let full_hash = first.split_whitespace().next()?;
    let hash = if full_hash.chars().all(|c| c == '0') {
        "working".to_string()
    } else {
        full_hash.chars().take(8).collect()
    };
    let mut author = String::new();
    let mut author_time: i64 = 0;
    let mut summary = String::new();
    for l in lines {
        if let Some(v) = l.strip_prefix("author ") {
            author = v.trim().to_string();
        } else if let Some(v) = l.strip_prefix("author-time ") {
            author_time = v.trim().parse::<i64>().unwrap_or(0);
        } else if let Some(v) = l.strip_prefix("summary ") {
            summary = v.trim().to_string();
        }
    }
    if author.is_empty() && summary.is_empty() {
        return None;
    }
    let date = if author_time > 0 {
        format_unix_date(author_time)
    } else {
        String::new()
    };
    Some(GitLineBlame {
        hash,
        author,
        date,
        summary,
    })
}

#[tauri::command]
pub fn git_line_blame(path: String, line: u32) -> Result<Option<GitLineBlame>, String> {
    if line == 0 {
        return Ok(None);
    }
    let p = Path::new(&path);
    let dir = p.parent().unwrap_or(p);
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    if name.is_empty() {
        return Ok(None);
    }
    let range = format!("{},{}", line, line);
    let out = git_cmd(dir)
        .args(["blame", "--porcelain", "-L", &range, "--", &name])
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Ok(None);
    }
    Ok(parse_blame_porcelain(&String::from_utf8_lossy(&out.stdout)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_hunks_unchanged() {
        let s = "alpha\nbeta\ngamma\n";
        assert!(compute_git_hunks(s, s).is_empty());
    }

    #[test]
    fn git_hunks_added() {
        let old = "line1\nline2\n";
        let new = "line1\ninserted1\ninserted2\nline2\n";
        let h = compute_git_hunks(old, new);
        assert_eq!(h.len(), 1);
        assert_eq!(h[0].kind, "added");
        assert_eq!(h[0].new_start, 2);
        assert_eq!(h[0].new_count, 2);
        assert_eq!(h[0].old_count, 0);
        assert_eq!(h[0].new_lines, vec!["inserted1", "inserted2"]);
    }

    #[test]
    fn git_hunks_modified() {
        let old = "a\nb\nc\nd\n";
        let new = "a\nB_MOD\nC_MOD\nd\n";
        let h = compute_git_hunks(old, new);
        assert_eq!(h.len(), 1);
        assert_eq!(h[0].kind, "modified");
        assert_eq!(h[0].old_start, 2);
        assert_eq!(h[0].new_start, 2);
        assert_eq!(h[0].old_lines, vec!["b", "c"]);
        assert_eq!(h[0].new_lines, vec!["B_MOD", "C_MOD"]);
    }

    #[test]
    fn git_hunks_pure_deletion() {
        let old = "one\ntwo\nthree\nfour\n";
        let new = "one\nfour\n";
        let h = compute_git_hunks(old, new);
        assert_eq!(h.len(), 1);
        assert_eq!(h[0].kind, "deleted");
        assert_eq!(h[0].old_start, 2);
        assert_eq!(h[0].old_count, 2);
        assert_eq!(h[0].new_start, 2);
        assert_eq!(h[0].new_count, 0);
        assert_eq!(h[0].old_lines, vec!["two", "three"]);
        assert!(h[0].new_lines.is_empty());
    }

    #[test]
    fn git_hunks_crlf_normalization() {
        let old = "a\r\nb\r\nc\r\n";
        let new = "a\nb\nc\n";
        assert!(compute_git_hunks(old, new).is_empty());
    }

    #[test]
    fn parse_blame_sample() {
        let sample = "fa9314c1234567890abcdef1234567890abcdef1 1 1 1\nauthor Oliver Kern\nauthor-time 1798329600\nsummary Release v2.0.0\n\tconst x = 1;\n";
        let b = parse_blame_porcelain(sample).unwrap();
        assert_eq!(b.hash, "fa9314c1");
        assert_eq!(b.author, "Oliver Kern");
        assert_eq!(b.date, "2026-12-27");
        assert_eq!(b.summary, "Release v2.0.0");
    }
}
