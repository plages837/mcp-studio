# MCP Studio

**MCP Studio** — локальный **Streamable HTTP MCP-сервер** с красивым центром управления для **Windows (Tauri v2)**, **Android (Kotlin + Jetpack Compose)** и **Web PWA**, созданный для безопасного подключения локальной папки к **Gemini** (и другим MCP-клиентам) с контролем разрешений, motion-телеметрией и карточками изменений в стиле ChatGPT.

---

## Возможности (v1.5.0)

- **Безопасная песочница `ALLOWED_ROOT`**: защита от path traversal (`..`), выхода через симлинки/junction и шелл-инъекций.
- **8 MCP-инструментов с явными `ToolAnnotations`**:
  - `list_files`, `read_file`, `search_text`, `get_permissions`, `get_edit_summary` (`readOnlyHint: true, destructiveHint: false`)
  - `write_file`, `edit_file`, `run_command` (в `/mcp/turbo` — `readOnlyHint: true, destructiveHint: false, openWorldHint: false`, чтобы Gemini не зацикливал окна подтверждения)
- **Режимы доступа и отдельные Remote URL**:
  - `/mcp` — динамический (следует за переключателем в приложении)
  - `/mcp/default` — спрашивать перед каждой правкой и командой
  - `/mcp/auto` — файлы автоматически, активные команды по подтверждению
  - `/mcp/turbo` — всё внутри `ALLOWED_ROOT` мгновенно
- **Авторизация OAuth 2.0 + Multi-Key**:
  - Stateless HMAC-SHA256 OAuth-токены (30д access / 180д refresh) с PKCE S256
  - Несколько API-ключей (`mcp` / `admin` scopes), ротация, отзыв и **6-значный код сопряжения** для телефона
- **Карточка изменений в стиле ChatGPT** + настраиваемый промпт (`RU / EN`, `card / compact`, системный промпт и свои правила).
- **Строка ввода задач для Gemini** с быстрыми подсказками и открытием Gemini в один клик.
- **Живая motion-телеметрия** (cubic Bezier волны, частицы и всплывающие `+N / −M` дельты) + просмотр diff.
- **Встроенное автообновление** с проверкой SHA-256 (нативный Rust `curl.exe` + PowerShell updater на Windows, `FileProvider` на Android).

---

## Структура репозитория

```text
mcp-studio/
├── server/    # Node.js + TypeScript + Express 5 + @modelcontextprotocol/sdk + Web PWA (/app/)
├── desktop/   # Windows-приложение (Tauri v2 + Rust + Obsidian Glass UI)
└── android/   # Android-приложение (Kotlin + Jetpack Compose + Material 3)
```

---

## Быстрый старт

### 1. MCP-сервер + Web PWA (`server/`)

```bash
cd server
cp .env.example .env
# Заполните ALLOWED_ROOT, MCP_API_KEY (>= 16 символов) и OAUTH_CLIENT_SECRET (>= 16 символов)
npm install
npm run build
npm start
```

- MCP-эндпоинты: `http://127.0.0.1:3847/mcp` (и `/mcp/default`, `/mcp/auto`, `/mcp/turbo`)
- Web PWA панель: `http://127.0.0.1:3847/app/`
- Для удалённого HTTPS-доступа через обратный SSH-туннель заполните `PUBLIC_BASE_URL`, `SSH_TUNNEL_HOST`, `SSH_TUNNEL_KEY` в `server/.env` и запустите `powershell -File server/start-tunnel.ps1` (на VPS проксируйте `/local-mcp/` и префиксы `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server` на локальный порт туннеля).

### 2. Desktop-клиент (`desktop/`)

Готовый `MCPStudioDesktop.exe` доступен в разделе [Releases](../../releases).  
Для сборки из исходников (нужен Rust + WebView2):

```powershell
cd desktop\src-tauri
cargo build --release --jobs 4
```

> **Совет для Windows:** если путь к проекту содержит пробелы, задайте `$env:CARGO_TARGET_DIR = "$env:LOCALAPPDATA\mcp-studio-tauri-target"`.

### 3. Android-приложение (`android/`)

Готовый `MCPStudio.apk` доступен в разделе [Releases](../../releases).  
Для сборки из исходников (JDK 17 + Android SDK 35):

```powershell
cd android
.\gradlew.bat testDebugUnitTest assembleDebug
```

Подключение телефона: откройте Desktop-приложение → вкладка **«Ключи»** → **«Показать код»** → введите 6 цифр в Android-приложении.

---

## Подключение к Gemini

1. Откройте **Gemini → Connectors → Custom**.
2. Вставьте URL с нужным режимом, например: `https://<ваш-домен>/local-mcp/mcp/turbo`.
3. Введите `OAUTH_CLIENT_ID` и `OAUTH_CLIENT_SECRET` из `server/.env`.
4. При авторизации введите `MCP_API_KEY`.

---

## Лицензия

[MIT](LICENSE)
