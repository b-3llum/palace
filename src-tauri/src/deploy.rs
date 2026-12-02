//! Server deploy: ships the sync server (`server/`) to a VPS and starts it with
//! Docker Compose, by shelling out to the user's OpenSSH `ssh`/`scp`
//! (bundled with Windows 10+, macOS and Linux). No SSH library is bundled.
//!
//! The server files are embedded at compile time, so deploy works from an
//! installed build where the repo's `server/` directory does not exist.
//!
//! Output is streamed line by line as `deploy-log` events and also returned.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::Command;

use crate::db::{err, AppError, CmdResult};

pub const DEPLOY_LOG_EVENT: &str = "deploy-log";

const SERVER_FILES: &[(&str, &str)] = &[
    ("Dockerfile", include_str!("../../server/Dockerfile")),
    ("docker-compose.yml", include_str!("../../server/docker-compose.yml")),
    ("main.py", include_str!("../../server/main.py")),
    ("requirements.txt", include_str!("../../server/requirements.txt")),
];

/// uid of the unprivileged user in server/Dockerfile; owns the bind-mounted data dir.
const CONTAINER_UID: u32 = 10001;
const SSH_STEP_TIMEOUT: Duration = Duration::from_secs(60);

/// Remote shell prelude: `$S` = "" for root else "sudo -n"; `$D` = a docker
/// invocation that works (direct if the user is in the docker group, else via sudo).
const PRELUDE: &str = "if [ \"$(id -u)\" -eq 0 ]; then S=''; else S='sudo -n'; fi; \
     if docker info >/dev/null 2>&1; then D='docker'; else D=\"$S docker\"; fi;";
const BUILD_TIMEOUT: Duration = Duration::from_secs(15 * 60);

#[derive(Debug, Clone, Deserialize)]
pub struct SshTarget {
    pub host: String,
    pub user: String,
    pub port: u16,
    pub key_path: String,
    pub deploy_dir: String,
}

// ---------------------------------------------------------------------
// validation / quoting
// ---------------------------------------------------------------------

fn validate_target(t: &SshTarget) -> CmdResult<()> {
    let host = t.host.trim();
    if host.is_empty() {
        return err("SSH host is required");
    }
    // Hostnames, IPv4, bracket-less IPv6. A leading '-' would be read as an ssh option.
    if host.starts_with('-') || !host.chars().all(|c| c.is_ascii_alphanumeric() || ".-:".contains(c)) {
        return err(format!("invalid SSH host '{host}'"));
    }
    let user = t.user.trim();
    if user.is_empty()
        || user.starts_with('-')
        || !user.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
    {
        return err(format!("invalid SSH user '{user}'"));
    }
    if t.port == 0 {
        return err("SSH port must be 1-65535");
    }
    validate_remote_dir(&t.deploy_dir)?;
    let key = key_path(&t.key_path);
    if let Some(k) = &key {
        if !k.is_file() {
            return err(format!("SSH key not found at {}", k.display()));
        }
    }
    Ok(())
}

/// Absolute POSIX path of safe characters only, so it never needs shell quoting
/// on the remote side (legacy scp passes the remote path through a shell).
fn validate_remote_dir(dir: &str) -> CmdResult<()> {
    let ok = dir.starts_with('/')
        && dir.len() > 1
        && dir.chars().all(|c| c.is_ascii_alphanumeric() || "/._-".contains(c))
        && !dir.split('/').any(|seg| seg == "..");
    if !ok {
        return err(format!(
            "deploy directory must be an absolute path like /opt/palace-sync (letters, digits, / . _ -), got '{dir}'"
        ));
    }
    Ok(())
}

fn validate_secret(secret: &str) -> CmdResult<()> {
    if secret.len() < 16 || !secret.chars().all(|c| c.is_ascii_alphanumeric() || "_-".contains(c)) {
        return err("sync secret key must be at least 16 characters of [A-Za-z0-9_-]");
    }
    Ok(())
}

/// Expands a leading `~` and returns None for an empty path (use ssh's defaults).
fn key_path(raw: &str) -> Option<PathBuf> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    if let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) {
        if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
            return Some(PathBuf::from(home).join(rest));
        }
    }
    Some(PathBuf::from(raw))
}

fn common_opts(t: &SshTarget) -> Vec<String> {
    let mut v = vec![];
    if let Some(k) = key_path(&t.key_path) {
        v.push("-i".into());
        v.push(k.display().to_string());
        v.push("-o".into());
        v.push("IdentitiesOnly=yes".into());
    }
    for o in [
        // No TTY in a GUI app: fail instead of hanging on a password/passphrase prompt.
        "BatchMode=yes",
        "StrictHostKeyChecking=accept-new",
        "ConnectTimeout=15",
        "ServerAliveInterval=15",
    ] {
        v.push("-o".into());
        v.push(o.into());
    }
    v
}

fn ssh_cmd(t: &SshTarget, remote: &str) -> Command {
    let mut cmd = Command::new("ssh");
    cmd.args(common_opts(t))
        .arg("-p")
        .arg(t.port.to_string())
        .arg(format!("{}@{}", t.user.trim(), t.host.trim()))
        .arg(remote);
    cmd
}

// ---------------------------------------------------------------------
// process runner with streaming
// ---------------------------------------------------------------------

struct Log {
    app: AppHandle,
    buf: Arc<Mutex<String>>,
}

impl Log {
    fn new(app: &AppHandle) -> Self {
        Log {
            app: app.clone(),
            buf: Arc::new(Mutex::new(String::new())),
        }
    }

    fn line(&self, line: impl Into<String>) {
        let line = line.into();
        let _ = self.app.emit(DEPLOY_LOG_EVENT, &line);
        let mut b = self.buf.lock().unwrap_or_else(|p| p.into_inner());
        b.push_str(&line);
        b.push('\n');
    }

    fn text(&self) -> String {
        self.buf.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }
}

async fn pump<R: AsyncRead + Unpin>(reader: R, log: &Log) {
    let mut lines = BufReader::new(reader).lines();
    while let Ok(Some(l)) = lines.next_line().await {
        log.line(l);
    }
}

/// Runs `cmd`, streaming stdout+stderr into `log`. Returns whether it exited 0.
async fn run(log: &Log, label: &str, mut cmd: Command, timeout: Duration) -> bool {
    log.line(format!("$ {label}"));
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW: don't flash a console window.
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            log.line("error: OpenSSH client (ssh/scp) not found on PATH. On Windows: Settings → System → Optional features → OpenSSH Client.");
            return false;
        }
        Err(e) => {
            log.line(format!("error: failed to start: {e}"));
            return false;
        }
    };
    let (out, errp) = (child.stdout.take(), child.stderr.take());
    let work = async {
        tokio::join!(
            async {
                if let Some(o) = out {
                    pump(o, log).await
                }
            },
            async {
                if let Some(e) = errp {
                    pump(e, log).await
                }
            },
        );
        child.wait().await
    };
    match tokio::time::timeout(timeout, work).await {
        Ok(Ok(status)) if status.success() => true,
        Ok(Ok(status)) => {
            log.line(format!("error: exited with {status}"));
            false
        }
        Ok(Err(e)) => {
            log.line(format!("error: {e}"));
            false
        }
        Err(_) => {
            log.line(format!("error: timed out after {}s", timeout.as_secs()));
            false
        }
    }
}

fn fail(log: &Log, hint: &str) -> AppError {
    log.line(format!("✗ {hint}"));
    AppError(log.text())
}

/// Writes the embedded server files + `.env` into a fresh local staging dir.
fn stage(server_port: u16, secret: &str, expose_public: bool) -> CmdResult<PathBuf> {
    let dir = std::env::temp_dir().join(format!("palace-sync-deploy-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir)?;
    for (name, body) in SERVER_FILES {
        std::fs::write(dir.join(name), body)?;
    }
    let env = format!(
        "# Written by Palace → Settings → Server Deploy\n\
         SERVER_PORT={server_port}\n\
         SYNC_SECRET_KEY={secret}\n\
         DATABASE_URL=sqlite:////data/palace.db\n\
         DATA_DIR=./data\n\
         BIND_ADDR={}\n",
        if expose_public { "0.0.0.0" } else { "127.0.0.1" }
    );
    std::fs::write(dir.join(".env"), env)?;
    Ok(dir)
}

fn remove_dir_quietly(p: &Path) {
    if let Err(e) = std::fs::remove_dir_all(p) {
        log::warn!("could not remove deploy staging dir {}: {e}", p.display());
    }
}

// ---------------------------------------------------------------------
// commands
// ---------------------------------------------------------------------

/// Copies the sync server to `deploy_dir` on the host and runs
/// `docker compose up -d --build` there. Returns the full log; on failure the
/// error message is the full log too.
#[tauri::command(rename_all = "snake_case")]
pub async fn deploy_server(
    app: AppHandle,
    host: String,
    user: String,
    port: u16,
    key_path: String,
    deploy_dir: String,
    server_port: u16,
    secret_key: String,
    expose_public: Option<bool>,
) -> CmdResult<String> {
    let t = SshTarget {
        host,
        user,
        port,
        key_path,
        deploy_dir: deploy_dir.trim().trim_end_matches('/').to_string(),
    };
    validate_target(&t)?;
    let secret = secret_key.trim().to_string();
    validate_secret(&secret)?;
    if server_port == 0 {
        return err("server port must be 1-65535");
    }
    let expose_public = expose_public.unwrap_or(false);
    let dir = t.deploy_dir.clone();
    let log = Log::new(&app);
    log.line(format!("Deploying Palace sync server to {}@{}:{dir}", t.user, t.host));

    // 1. Preflight + directories. The data dir is bind-mounted and must be
    //    writable by the container's non-root user.
    //    Non-root users need passwordless sudo (or ownership of the deploy dir +
    //    docker group membership).
    let preflight = format!(
        "set -e; {PRELUDE} \
         command -v docker >/dev/null || {{ echo 'docker is not installed on the host (apt-get install -y docker.io docker-compose-v2)'; exit 1; }}; \
         $D compose version >/dev/null 2>&1 || {{ echo 'docker compose plugin missing, or this user cannot run docker (needs root, the docker group, or passwordless sudo)'; exit 1; }}; \
         mkdir -p '{dir}/data' 2>/dev/null || $S mkdir -p '{dir}/data'; \
         [ -w '{dir}' ] || $S chown \"$(id -u):$(id -g)\" '{dir}'; \
         [ \"$(stat -c %u '{dir}/data')\" = {CONTAINER_UID} ] || $S chown {CONTAINER_UID}:{CONTAINER_UID} '{dir}/data'; \
         echo ok"
    );
    if !run(&log, "ssh: preflight + mkdir", ssh_cmd(&t, &preflight), SSH_STEP_TIMEOUT).await {
        return Err(fail(
            &log,
            "preflight failed (check host, user, port, key; a non-root user needs passwordless sudo)",
        ));
    }

    // 2. Copy files. Run scp from inside the staging dir with relative names so
    //    Windows drive letters ("C:") are never parsed as a host.
    let staging = stage(server_port, &secret, expose_public)?;
    let mut scp = Command::new("scp");
    scp.current_dir(&staging)
        .args(common_opts(&t))
        .arg("-P")
        .arg(t.port.to_string())
        .args(SERVER_FILES.iter().map(|(n, _)| *n))
        .arg(".env")
        .arg(format!("{}@{}:{dir}/", t.user.trim(), t.host.trim()));
    let copied = run(&log, &format!("scp server files → {dir}/"), scp, SSH_STEP_TIMEOUT * 3).await;
    remove_dir_quietly(&staging);
    if !copied {
        return Err(fail(&log, "copying files failed"));
    }

    // 3. Build + start, then wait for the health endpoint.
    let up = format!(
        "{PRELUDE} cd '{dir}' && chmod 600 .env && $D compose up -d --build 2>&1 && $D compose ps && \
         for i in 1 2 3 4 5 6 7 8 9 10; do \
           if command -v curl >/dev/null; then out=$(curl -fsS http://127.0.0.1:{server_port}/api/v1/health 2>/dev/null); \
           else out=$(wget -qO- http://127.0.0.1:{server_port}/api/v1/health 2>/dev/null); fi; \
           if [ -n \"$out\" ]; then echo \"health: $out\"; exit 0; fi; sleep 2; \
         done; echo 'health check failed; recent logs:'; $D compose logs --tail 40; exit 1"
    );
    if !run(&log, "ssh: docker compose up -d --build", ssh_cmd(&t, &up), BUILD_TIMEOUT).await {
        return Err(fail(&log, "docker compose up failed"));
    }

    log.line("✓ Sync server is running.");
    if !expose_public {
        log.line(format!(
            "Port {server_port} is bound to 127.0.0.1 on the host. Reach it with an SSH tunnel:\n  \
             ssh -N -L {server_port}:127.0.0.1:{server_port} -p {} {}@{}\n\
             then use http://127.0.0.1:{server_port} as the Server URL (or put a TLS reverse proxy in front).",
            t.port, t.user, t.host
        ));
    }
    Ok(log.text())
}

/// `docker compose ps` for the deployed server.
#[tauri::command(rename_all = "snake_case")]
pub async fn check_server_status(
    app: AppHandle,
    host: String,
    user: String,
    port: u16,
    key_path: String,
    deploy_dir: String,
) -> CmdResult<String> {
    let t = SshTarget {
        host,
        user,
        port,
        key_path,
        deploy_dir: deploy_dir.trim().trim_end_matches('/').to_string(),
    };
    validate_target(&t)?;
    let log = Log::new(&app);
    let remote = format!("{PRELUDE} $D compose -f '{}/docker-compose.yml' ps", t.deploy_dir);
    if run(&log, &format!("ssh: {remote}"), ssh_cmd(&t, &remote), SSH_STEP_TIMEOUT).await {
        Ok(log.text())
    } else {
        Err(AppError(log.text()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(host: &str, user: &str, dir: &str) -> SshTarget {
        SshTarget {
            host: host.into(),
            user: user.into(),
            port: 22,
            key_path: String::new(),
            deploy_dir: dir.into(),
        }
    }

    #[test]
    fn validates_targets() {
        assert!(validate_target(&target("172.232.10.150", "root", "/opt/palace-sync")).is_ok());
        assert!(validate_target(&target("vps.example.com", "deploy_user", "/srv/p")).is_ok());
        assert!(validate_target(&target("-oProxyCommand=x", "root", "/opt/p")).is_err());
        assert!(validate_target(&target("host", "-l", "/opt/p")).is_err());
        assert!(validate_target(&target("host", "root", "relative")).is_err());
        assert!(validate_target(&target("host", "root", "/opt/p; rm -rf /")).is_err());
        assert!(validate_target(&target("host", "root", "/opt/../etc")).is_err());
        assert!(validate_target(&target("host", "root", "/")).is_err());
    }

    #[test]
    fn validates_secret() {
        assert!(validate_secret(&"a".repeat(64)).is_ok());
        assert!(validate_secret("short").is_err());
        assert!(validate_secret("has space and $vars and more").is_err());
    }

    #[test]
    fn stages_env() {
        let d = stage(8080, &"f".repeat(64), false).unwrap();
        let env = std::fs::read_to_string(d.join(".env")).unwrap();
        assert!(env.contains("SERVER_PORT=8080"));
        assert!(env.contains("BIND_ADDR=127.0.0.1"));
        assert!(d.join("main.py").is_file());
        remove_dir_quietly(&d);
    }
}
