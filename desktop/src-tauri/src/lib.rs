use serde::Serialize;
use std::fs;
use std::io::Read;
use std::path::PathBuf;
use std::process::Command;
use tauri_plugin_dialog::DialogExt;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

const APP_VERSION: &str = "1.8.0";
const APP_BUILD: u32 = 11;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalConfig {
    server_url: String,
    public_url: String,
    api_key: String,
    allowed_root: String,
    server_dir: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppVersionInfo {
    version: String,
    build: u32,
}

fn server_entry_rel(dir: &PathBuf) -> Option<&'static str> {
    if dir.join("dist").join("server.js").is_file() {
        Some("dist/server.js")
    } else if dir.join("dist").join("server.cjs").is_file() {
        Some("dist/server.cjs")
    } else {
        None
    }
}

fn resolve_node_exe() -> Result<PathBuf, String> {
    let mut probe = Command::new("node");
    probe.arg("--version");
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        probe.creation_flags(CREATE_NO_WINDOW);
    }
    if probe.output().map(|o| o.status.success()).unwrap_or(false) {
        return Ok(PathBuf::from("node"));
    }
    let mut fallbacks: Vec<PathBuf> = vec![
        PathBuf::from(r"C:\Program Files\nodejs\node.exe"),
        PathBuf::from(r"C:\Program Files (x86)\nodejs\node.exe"),
    ];
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        fallbacks.push(PathBuf::from(local).join("Programs").join("nodejs").join("node.exe"));
    }
    for candidate in fallbacks {
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    Err("Не найден Node.js. Установите Node.js LTS (https://nodejs.org) и перезапустите MCP Studio.".to_string())
}

fn pick_free_port(preferred: u16) -> u16 {
    for p in preferred..=3899 {
        if std::net::TcpListener::bind(("127.0.0.1", p)).is_ok() {
            return p;
        }
    }
    preferred
}

#[cfg(has_embedded_server)]
fn ensure_embedded_server() -> Result<PathBuf, String> {
    let base = std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .or_else(|_| std::env::var("USERPROFILE").map(|h| PathBuf::from(h).join(".mcp-studio")))
        .map_err(|_| "Не удалось определить папку данных пользователя".to_string())?;
    let server_dir = base.join("MCPStudio").join("server");
    let dist_dir = server_dir.join("dist");
    let app_dir = server_dir.join("public").join("app");
    let stamp_path = server_dir.join(".embedded-version");
    let expected_stamp = format!("{APP_VERSION}-{APP_BUILD}");

    let up_to_date = dist_dir.join("server.cjs").is_file()
        && fs::read_to_string(&stamp_path)
            .map(|s| s.trim() == expected_stamp)
            .unwrap_or(false);
    if up_to_date {
        return Ok(server_dir);
    }

    fs::create_dir_all(&dist_dir)
        .map_err(|e| format!("Не удалось создать папку сервера: {e}"))?;
    fs::create_dir_all(&app_dir)
        .map_err(|e| format!("Не удалось создать папку интерфейса: {e}"))?;

    fs::write(
        dist_dir.join("server.cjs"),
        include_bytes!("../embedded/server.cjs"),
    )
    .map_err(|e| format!("Не удалось распаковать server.cjs: {e}"))?;

    let assets: &[(&str, &[u8])] = &[
        ("index.html", include_bytes!("../embedded/app/index.html")),
        ("app.js", include_bytes!("../embedded/app/app.js")),
        ("styles.css", include_bytes!("../embedded/app/styles.css")),
        ("motion.js", include_bytes!("../embedded/app/motion.js")),
        ("icon.svg", include_bytes!("../embedded/app/icon.svg")),
        ("manifest.webmanifest", include_bytes!("../embedded/app/manifest.webmanifest")),
        ("sw.js", include_bytes!("../embedded/app/sw.js")),
    ];
    for (name, bytes) in assets {
        fs::write(app_dir.join(name), bytes)
            .map_err(|e| format!("Не удалось распаковать {name}: {e}"))?;
    }

    fs::write(&stamp_path, expected_stamp)
        .map_err(|e| format!("Не удалось сохранить версию встроенного сервера: {e}"))?;

    Ok(server_dir)
}

fn find_server_dir() -> Result<PathBuf, String> {
    let mut candidates: Vec<PathBuf> = vec![
        PathBuf::from(r"..\server"),
        PathBuf::from(r"..\..\server"),
        PathBuf::from(r".\server"),
        PathBuf::from(r"..\local-mcp-server"),
    ];
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("server"));
            candidates.push(dir.join("local-mcp-server"));
            candidates.push(dir.join(r"..\server"));
        }
    }
    if let Some(found) = candidates
        .into_iter()
        .find(|p| server_entry_rel(p).is_some())
    {
        return Ok(found);
    }
    #[cfg(has_embedded_server)]
    {
        return ensure_embedded_server();
    }
    #[cfg(not(has_embedded_server))]
    {
        Err("Не найдена папка server/dist/server.js".to_string())
    }
}

fn ensure_local_env(server_dir: &PathBuf) -> Result<(), String> {
    if server_dir.join(".env").is_file() {
        return Ok(());
    }
    let node_exe = resolve_node_exe()?;
    let entry = server_entry_rel(server_dir)
        .ok_or_else(|| "Не найден файл запуска MCP-сервера".to_string())?;
    let port = pick_free_port(3847);
    let mut cmd = Command::new(node_exe);
    cmd.args([entry, "--init-env"])
        .env("MCP_INIT_PORT", port.to_string())
        .current_dir(server_dir);
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd
        .output()
        .map_err(|e| format!("Не удалось создать начальный .env (проверьте Node.js): {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("Ошибка инициализации .env (код {})", out.status)
        } else {
            stderr
        });
    }
    Ok(())
}

fn is_allowed_update_url(url: &str) -> bool {
    if url.starts_with("http://127.0.0.1:") || url.starts_with("http://localhost:") {
        return true;
    }
    url.starts_with("https://")
        && (url.ends_with("/version.json") || url.ends_with("/MCPStudioDesktop.exe"))
}

fn compute_sha256_file(path: &PathBuf) -> Result<String, String> {
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-Command",
        &format!(
            "(Get-FileHash -Path '{}' -Algorithm SHA256).Hash.ToLowerInvariant()",
            path.to_string_lossy().replace('\'', "''")
        ),
    ]);
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd
        .output()
        .map_err(|e| format!("Не удалось проверить SHA-256: {e}"))?;
    if !out.status.success() {
        return Err("Ошибка вычисления SHA-256".to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_lowercase())
}

#[tauri::command]
async fn fetch_update_manifest(urls: Vec<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut last_err = String::from("Нет доступных URL для проверки обновлений");
        for raw in urls {
            let url = raw.trim();
            if url.is_empty() || !is_allowed_update_url(url) {
                continue;
            }
            let sep = if url.contains('?') { "&" } else { "?" };
            let ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            let target = format!("{url}{sep}t={ts}");
            let mut cmd = Command::new("curl.exe");
            cmd.args(["-fsSL", "--max-time", "8", &target]);
            #[cfg(target_os = "windows")]
            {
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }
            match cmd.output() {
                Ok(out) if out.status.success() => {
                    let body = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    if body.starts_with('{') {
                        return Ok(body);
                    }
                    last_err = "Некорректный JSON манифеста".to_string();
                }
                Ok(out) => {
                    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    last_err = if stderr.is_empty() {
                        format!("curl завершился с кодом {}", out.status)
                    } else {
                        stderr
                    };
                }
                Err(e) => {
                    last_err = format!("Ошибка запуска curl.exe: {e}");
                }
            }
        }
        Err(last_err)
    })
    .await
    .map_err(|e| format!("Ошибка фоновой проверки обновлений: {e}"))?
}

#[tauri::command]
fn get_app_version() -> AppVersionInfo {
    AppVersionInfo {
        version: APP_VERSION.to_string(),
        build: APP_BUILD,
    }
}

#[tauri::command]
fn load_local_config() -> Result<LocalConfig, String> {
    let server_dir = find_server_dir()?;
    ensure_local_env(&server_dir)?;
    let env_text = fs::read_to_string(server_dir.join(".env"))
        .map_err(|e| format!("Ошибка чтения .env: {e}"))?;

    let mut port = String::from("3847");
    let mut api_key = String::new();
    let mut allowed_root = String::new();
    let mut public_url = String::new();

    for line in env_text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let key = k.trim();
            let val = v.trim();
            match key {
                "PORT" => port = val.to_string(),
                "MCP_API_KEY" => api_key = val.to_string(),
                "ALLOWED_ROOT" => allowed_root = val.to_string(),
                "PUBLIC_BASE_URL" if !val.is_empty() => public_url = val.to_string(),
                _ => {}
            }
        }
    }

    if public_url.is_empty() {
        public_url = format!("http://127.0.0.1:{port}");
    }

    if api_key.is_empty() {
        return Err("MCP_API_KEY не задан в .env".to_string());
    }

    Ok(LocalConfig {
        server_url: format!("http://127.0.0.1:{port}"),
        public_url,
        api_key,
        allowed_root,
        server_dir: server_dir.to_string_lossy().to_string(),
    })
}

#[tauri::command]
async fn pick_folder_dialog(app: tauri::AppHandle, initial: Option<String>) -> Result<Option<String>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let mut builder = app.dialog().file().set_title("Выберите рабочую папку для MCP Studio");
    if let Some(dir) = initial {
        let p = PathBuf::from(dir);
        if p.is_dir() {
            builder = builder.set_directory(p);
        }
    }
    builder.pick_folder(move |folder| {
        let _ = tx.send(folder.map(|f| f.to_string()));
    });

    rx.recv()
        .map_err(|_| "Диалог выбора папки был прерван".to_string())
}

#[tauri::command]
fn start_local_server() -> Result<String, String> {
    let server_dir = find_server_dir()?;
    ensure_local_env(&server_dir)?;
    let node_exe = resolve_node_exe()?;
    let entry = server_entry_rel(&server_dir)
        .ok_or_else(|| "Не найден файл запуска MCP-сервера".to_string())?;
    let mut cmd = Command::new(node_exe);
    cmd.arg(entry).current_dir(&server_dir);
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.spawn()
        .map_err(|e| format!("Не удалось запустить MCP-сервер: {e}"))?;
    Ok("Сервер запускается...".to_string())
}

#[tauri::command]
fn start_remote_tunnel() -> Result<String, String> {
    let server_dir = find_server_dir()?;
    let env_text = fs::read_to_string(server_dir.join(".env")).unwrap_or_default();

    let mut ssh_host = std::env::var("SSH_TUNNEL_HOST").unwrap_or_default();
    let mut ssh_key = std::env::var("SSH_TUNNEL_KEY").unwrap_or_default();
    let mut local_port = String::from("3847");
    let mut remote_port = String::from("13847");

    for line in env_text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let val = v.trim().to_string();
            match k.trim() {
                "SSH_TUNNEL_HOST" if !val.is_empty() => ssh_host = val,
                "SSH_TUNNEL_KEY" if !val.is_empty() => ssh_key = val,
                "PORT" if !val.is_empty() => local_port = val,
                "SSH_TUNNEL_REMOTE_PORT" if !val.is_empty() => remote_port = val,
                _ => {}
            }
        }
    }

    if ssh_host.is_empty() || ssh_host.contains("example.com") {
        return Err("Укажите SSH_TUNNEL_HOST (например user@your-vps) в server/.env".to_string());
    }

    let user_profile = std::env::var("USERPROFILE").unwrap_or_default();
    let resolved_key = if ssh_key.is_empty() {
        PathBuf::from(&user_profile).join(".ssh").join("id_ed25519")
    } else if ssh_key.starts_with('~') {
        PathBuf::from(ssh_key.replacen('~', &user_profile, 1))
    } else {
        PathBuf::from(ssh_key)
    };
    if !resolved_key.is_file() {
        return Err(format!("SSH-ключ не найден: {}", resolved_key.to_string_lossy()));
    }

    let forward_spec = format!("127.0.0.1:{remote_port}:127.0.0.1:{local_port}");
    let mut cmd = Command::new("ssh");
    cmd.args([
        "-i",
        &resolved_key.to_string_lossy(),
        "-N",
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "ServerAliveInterval=30",
        "-o",
        "ServerAliveCountMax=3",
        "-o",
        "ExitOnForwardFailure=yes",
        "-R",
        &forward_spec,
        &ssh_host,
    ]);
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        cmd.creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS);
    }
    cmd.spawn()
        .map_err(|e| format!("Не удалось запустить SSH-туннель: {e}"))?;
    Ok("SSH-туннель запускается…".to_string())
}

#[tauri::command]
async fn apply_desktop_update(
    app: tauri::AppHandle,
    download_url: String,
    expected_sha256: String,
    fallback_url: Option<String>,
) -> Result<String, String> {
    let primary_url = download_url.trim().to_string();
    let local_first = fallback_url
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && is_allowed_update_url(s));

    if !is_allowed_update_url(&primary_url) && local_first.is_none() {
        return Err("Недопустимый URL обновления".to_string());
    }

    let expected = expected_sha256.trim().to_lowercase();
    if expected.len() != 64 || !expected.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Некорректный SHA-256 в манифесте обновления".to_string());
    }

    let current_exe = std::env::current_exe()
        .map_err(|e| format!("Не удалось определить путь exe: {e}"))?;
    let exe_dir = current_exe
        .parent()
        .ok_or_else(|| "Некорректная папка exe".to_string())?
        .to_path_buf();
    let staged_exe = exe_dir.join("MCPStudioDesktop.exe.new");

    let mut candidates: Vec<String> = Vec::new();
    if let Some(u) = local_first {
        candidates.push(u);
    }
    if is_allowed_update_url(&primary_url) && !candidates.contains(&primary_url) {
        candidates.push(primary_url);
    }

    let staged_clone = staged_exe.clone();
    let expected_clone = expected.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let mut downloaded = false;
        let mut last_err = String::from("Не удалось скачать файл обновления");

        for url in candidates {
            let _ = fs::remove_file(&staged_clone);
            let mut cmd = Command::new("curl.exe");
            cmd.args([
                "-fsSL",
                "--max-time",
                "120",
                "-o",
                &staged_clone.to_string_lossy(),
                &url,
            ]);
            #[cfg(target_os = "windows")]
            {
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }
            match cmd.output() {
                Ok(out) if out.status.success() => {
                    downloaded = true;
                    break;
                }
                Ok(out) => {
                    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    last_err = if stderr.is_empty() {
                        format!("curl ошибка: {}", out.status)
                    } else {
                        stderr
                    };
                }
                Err(e) => {
                    last_err = format!("Ошибка запуска curl.exe: {e}");
                }
            }
        }

        if !downloaded {
            let _ = fs::remove_file(&staged_clone);
            return Err(format!("Не удалось скачать обновление: {last_err}"));
        }

        // Verify PE header (MZ)
        let mut header = [0u8; 2];
        let pe_ok = fs::File::open(&staged_clone)
            .and_then(|mut f| f.read_exact(&mut header))
            .map(|_| header[0] == b'M' && header[1] == b'Z')
            .unwrap_or(false);
        if !pe_ok {
            let _ = fs::remove_file(&staged_clone);
            return Err("Скачанный файл не является корректным Windows EXE".to_string());
        }

        // Verify SHA-256 strictly
        let actual_sha = compute_sha256_file(&staged_clone)?;
        if actual_sha != expected_clone {
            let _ = fs::remove_file(&staged_clone);
            return Err("Контрольная сумма SHA-256 не совпала! Обновление отменено.".to_string());
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Ошибка фоновой загрузки: {e}"))??;

    // Write detached PowerShell self-replacing updater script in TEMP (avoids broken `timeout /t` under DETACHED_PROCESS)
    let script_path = std::env::temp_dir().join("mcp-studio-update.ps1");
    let log_path = std::env::temp_dir().join("mcp-studio-update.log");
    let pid = std::process::id();
    let esc_src = staged_exe.to_string_lossy().replace('\'', "''");
    let esc_dst = current_exe.to_string_lossy().replace('\'', "''");
    let esc_log = log_path.to_string_lossy().replace('\'', "''");

    let ps_script = format!(
        "$ErrorActionPreference = 'Stop'\r\n\
         $src = '{esc_src}'\r\n\
         $dst = '{esc_dst}'\r\n\
         $log = '{esc_log}'\r\n\
         $parentPid = {pid}\r\n\
         function Write-Log($msg) {{ Add-Content -LiteralPath $log -Value ('[' + (Get-Date -Format 's') + '] ' + $msg) -ErrorAction SilentlyContinue }}\r\n\
         try {{\r\n\
           Write-Log \"Start update pid=$parentPid src=$src dst=$dst\"\r\n\
           try {{ Wait-Process -Id $parentPid -Timeout 15 -ErrorAction SilentlyContinue }} catch {{}}\r\n\
           Start-Sleep -Milliseconds 350\r\n\
           $moved = $false\r\n\
           for ($i = 1; $i -le 30; $i++) {{\r\n\
             try {{\r\n\
               Move-Item -LiteralPath $src -Destination $dst -Force\r\n\
               $moved = $true\r\n\
               Write-Log \"Replaced on attempt $i\"\r\n\
               break\r\n\
             }} catch {{\r\n\
               Start-Sleep -Milliseconds 400\r\n\
             }}\r\n\
           }}\r\n\
           if (-not $moved) {{ throw 'Could not replace destination EXE after 30 attempts' }}\r\n\
           $wd = Split-Path -Parent $dst\r\n\
           Start-Process -FilePath $dst -WorkingDirectory $wd | Out-Null\r\n\
           Write-Log 'Relaunched updated EXE successfully'\r\n\
         }} catch {{\r\n\
           Write-Log ('ERROR: ' + $_.Exception.Message)\r\n\
         }} finally {{\r\n\
           Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue\r\n\
         }}\r\n"
    );
    fs::write(&script_path, ps_script)
        .map_err(|e| format!("Не удалось создать скрипт обновления: {e}"))?;

    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-File",
        &script_path.to_string_lossy(),
    ]);
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        cmd.creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS);
    }
    cmd.spawn()
        .map_err(|e| format!("Не удалось запустить установщик обновления: {e}"))?;

    app.exit(0);
    Ok("Обновление устанавливается...".to_string())
}

#[tauri::command]
fn open_external_url(url: String) -> Result<String, String> {
    let clean = url.trim();
    let allowed = clean.starts_with("https://gemini.google.com/")
        || clean.starts_with("https://aistudio.google.com/")
        || clean.starts_with("https://tailscale.com/")
        || clean.starts_with("https://login.tailscale.com/")
        || clean.starts_with("https://one.dash.cloudflare.com/");
    if !allowed {
        return Err("Неразрешённый внешний адрес".to_string());
    }
    let mut cmd = Command::new("cmd.exe");
    cmd.args(["/C", "start", "", clean]);
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.spawn()
        .map_err(|e| format!("Не удалось открыть ссылку: {e}"))?;
    Ok("Открыто в браузере".to_string())
}

#[tauri::command]
fn get_autostart_enabled() -> bool {
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = Command::new("reg.exe");
        cmd.args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
            "/v",
            "MCPStudio",
        ]);
        cmd.creation_flags(CREATE_NO_WINDOW);
        return cmd.output().map(|o| o.status.success()).unwrap_or(false);
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

#[tauri::command]
fn set_autostart_enabled(enabled: bool) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = Command::new("reg.exe");
        if enabled {
            let exe = std::env::current_exe()
                .map_err(|e| format!("Не удалось определить путь exe: {e}"))?;
            let value = format!("\"{}\"", exe.to_string_lossy());
            cmd.args([
                "add",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                "MCPStudio",
                "/t",
                "REG_SZ",
                "/d",
                &value,
                "/f",
            ]);
            cmd.creation_flags(CREATE_NO_WINDOW);
            let out = cmd
                .output()
                .map_err(|e| format!("Не удалось включить автозапуск: {e}"))?;
            if !out.status.success() {
                return Err("Ошибка записи автозапуска в реестр Windows".to_string());
            }
        } else {
            cmd.args([
                "delete",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                "MCPStudio",
                "/f",
            ]);
            cmd.creation_flags(CREATE_NO_WINDOW);
            let _ = cmd.output();
        }
        Ok(enabled)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = enabled;
        Err("Автозапуск поддерживается только на Windows".to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            get_app_version,
            load_local_config,
            pick_folder_dialog,
            start_local_server,
            start_remote_tunnel,
            open_external_url,
            get_autostart_enabled,
            set_autostart_enabled,
            fetch_update_manifest,
            apply_desktop_update
        ])
        .run(tauri::generate_context!())
        .expect("error while running MCP Studio Desktop");
}
