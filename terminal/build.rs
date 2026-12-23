//! Gives the binary the commit it was built from, for the benchmark report.

use std::path::{Path, PathBuf};
use std::process::Command;

fn main() {
    let crate_dir = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").unwrap());
    let commit = packaged(&crate_dir).or_else(|| checked_out(&crate_dir));
    if let Some(commit) = commit {
        println!("cargo:rustc-env=TTFP_COMMIT={commit}");
    }
}

/// The commit `cargo package` recorded, in a crate from crates.io.
fn packaged(crate_dir: &Path) -> Option<String> {
    let info = std::fs::read_to_string(crate_dir.join(".cargo_vcs_info.json")).ok()?;
    let sha1 = info.split("\"sha1\"").nth(1)?.split('"').nth(1)?;
    let dirty = info.contains("\"dirty\": true") || info.contains("\"dirty\":true");
    Some(format!(
        "{}{}",
        sha1.get(..12).unwrap_or(sha1),
        if dirty { "-dirty" } else { "" }
    ))
}

/// A vendored copy must not report the enclosing project's revision.
fn checked_out(crate_dir: &Path) -> Option<String> {
    let git = |args: &[&str]| {
        let output = Command::new("git")
            .arg("-C")
            .arg(crate_dir)
            .args(args)
            .output()
            .ok()?;
        let text = String::from_utf8(output.stdout).ok()?;
        output.status.success().then(|| text.trim().to_string())
    };
    let root = git(&["rev-parse", "--show-toplevel"])?;
    let same = |path: &Path| std::fs::canonicalize(path).ok();
    if same(&Path::new(&root).join("terminal")) != same(crate_dir) {
        return None;
    }
    git(&["ls-files", "--error-unmatch", "--", "Cargo.toml"])?;
    // A commit moves the branch, a checkout moves HEAD, and an edit makes the tree dirty.
    let branch = git(&["symbolic-ref", "-q", "HEAD"]).unwrap_or_else(|| "HEAD".into());
    for watched in ["HEAD", branch.as_str()] {
        if let Some(path) = git(&["rev-parse", "--git-path", watched]) {
            println!("cargo:rerun-if-changed={path}");
        }
    }
    for path in ["src", "Cargo.toml", "Cargo.lock", "build.rs"] {
        println!("cargo:rerun-if-changed={path}");
    }
    // A Web tag can point at this commit too. Report the commit itself.
    let commit = git(&["rev-parse", "--verify", "HEAD"])?;
    let changes = git(&["status", "--porcelain", "--untracked-files=no", "--", "."])?;
    let suffix = if changes.is_empty() { "" } else { "-dirty" };
    Some(format!("{}{suffix}", commit.get(..12)?))
}
