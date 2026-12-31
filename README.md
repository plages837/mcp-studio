<div align="center">

<img src="docs/assets/hero-banner.svg" alt="MCP Studio — подключение локальных файлов к веб-версии Gemini за 1 клик" width="100%" />

<br />

[![Release v1.8.0](https://img.shields.io/badge/release-v1.8.1-34d399?style=for-the-badge)](https://github.com/plages837/mcp-studio/releases/latest)
[![Windows](https://img.shields.io/badge/Windows-Tauri%20v2-818cf8?style=for-the-badge)](https://github.com/plages837/mcp-studio/releases/latest)
[![Android](https://img.shields.io/badge/Android-Kotlin%20%2B%20Compose-818cf8?style=for-the-badge)](https://github.com/plages837/mcp-studio/releases/latest)
[![Zero VPS](https://img.shields.io/badge/VPS-не%20нужен-34d399?style=for-the-badge)](#быстрый-старт-за-3-шага)
[![MIT License](https://img.shields.io/badge/license-MIT-1e293b?style=for-the-badge)](LICENSE)

**Зачем?** Чтобы обычная веб-версия **Gemini** (`gemini.google.com`) могла читать и редактировать файлы вашего проекта прямо на компьютере — безопасно, наглядно и без аренды сервера.

[Скачать v1.8.1](https://github.com/plages837/mcp-studio/releases/latest) · [Как это работает](#как-это-работает) · [Быстрый старт](#быстрый-старт-за-3-шага) · [Режимы доступа](#режимы-доступа) · [Безопасность](#безопасность-и-изоляция) · [FAQ](#частые-вопросы)

</div>

---

## Зачем нужен MCP Studio?

Обычно, чтобы поработать с кодом или заметками в браузерном Gemini, приходится вручную копировать файлы туда-сюда. **MCP Studio** убирает эту рутину: вы один раз выбираете папку на ПК, приложение **само открывает защищённый HTTPS-порт** и выдаёт готовую ссылку для вставки в Gemini.

| Без MCP Studio | С MCP Studio v1.6.0 |
| :--- | :--- |
| Копировать каждый файл в чат вручную | Gemini сам читает, ищет и правит файлы в выбранной папке |
| Непонятно, что именно изменил ИИ | Живая **motion-телеметрия**, построчный **diff** и счётчик `+N / −M` |
| Нужен VPS, домен, Nginx и правка `.env` | **Авто-туннель Cloudflare** открывается сам при запуске |
| Риск случайно дать доступ ко всему диску | Жёсткая песочница **`ALLOWED_ROOT`**: одна папка, белый список команд |
| Gemini постоянно спрашивает разрешения | Отдельный URL **`/mcp/turbo`** с нужными `ToolAnnotations` |

### Для кого это?

- **Разработчики** — подключить пет-проект или рабочий репозиторий к веб-версии Gemini с удобным контролем правок.
- **Студенты и исследователи** — дать ИИ анализировать конспекты, статьи и таблицы в одной папке.
- **Те, кто работает с телефона** — следить за изменениями и подтверждать команды с Android через 6-значный код сопряжения.

---

## Как это работает

<img src="docs/assets/how-it-works.svg" alt="Схема работы MCP Studio: Gemini Web — авто-туннель HTTPS — MCP Studio на ПК — контроль на ПК и телефоне" width="100%" />

```mermaid
sequenceDiagram
    autonumber
    participant U as Пользователь
    participant App as MCP Studio (ПК)
    participant CF as Cloudflare Tunnel
    participant G as Gemini Web

    U->>App: Запускает приложение
    App->>App: Создаёт .env, ключи и workspace (1-й запуск)
    App->>CF: Автоматически открывает HTTPS-порт (3847)
    CF-->>App: https://xxxx.trycloudflare.com
    U->>G: Вставляет готовую ссылку /mcp/turbo
    G->>CF: Запрос к файлам (OAuth 2.0)
    CF->>App: Проверка прав и песочницы ALLOWED_ROOT
    App-->>U: Живой diff, волна активности и карточка изменений
```

> **Локальным клиентам туннель не нужен:** Cursor, Claude Desktop, Gemini CLI и Antigravity подключаются напрямую по адресу `http://127.0.0.1:3847/mcp`.

---

## Быстрый старт за 3 шага

### 1. Запустите MCP Studio

- Скачайте **один файл `MCPStudioDesktop.exe`** (и по желанию `MCPStudio.apk`) со страницы [Releases](https://github.com/plages837/mcp-studio/releases/latest). В Windows-файл **уже встроен MCP-сервер** — клонировать репозиторий не нужно (потребуется только установленный Node.js LTS).
- При первом запуске из любой папки приложение **само распакует сервер** в `%LOCALAPPDATA%\MCPStudio\server`, создаст `.env`, случайные криптоключи (`MCP_API_KEY`, `OAUTH_CLIENT_SECRET`) и папку `workspace/`.

### 2. Выберите постоянную (или быструю) ссылку прямо в приложении

Во вкладке **«Подключение» → шаг 1** доступно 4 режима (править `.env` вручную больше не нужно):

| Вкладка в UI | Постоянный URL? | Кому подойдёт |
| :--- | :---: | :--- |
| **Tailscale** *(0 ₽, без домена)* | **Да** | Кнопка **«Настроить автоматически»**: сама ставит Tailscale (`winget`), запускает вход, включает Funnel и сохраняет постоянный `https://<пк>.<tailnet>.ts.net` |
| **CF Домен** *(Cloudflare Token)* | **Да** | Свой домен в Cloudflare (`https://mcp.вашдомен.ru`) — можно вставить всю команду `cloudflared service install ...`, токен извлекается сам |
| **Свой URL** *(VPS / ngrok)* | **Да** | Вставьте готовый `PUBLIC_BASE_URL` прямо в интерфейсе |
| **Быстрая** *(Quick Tunnel)* | Нет | Мгновенный старт без регистрации (ссылка меняется при перезапуске) |

Также в шаге 1 есть галочка **«Запускать MCP Studio вместе с Windows»** — после перезагрузки ПК и сервер, и постоянная ссылка поднимаются сами. Как только порт откроется, в шапке окна появится зелёная кнопка **«Постоянная ссылка · Копия»** (или «Ссылка готова»).

### 3. Вставьте ссылку в Gemini

1. Откройте **Gemini → Connectors → Custom**.
2. Вставьте скопированную ссылку `https://.../mcp/turbo`.
3. Если Gemini запросит **OAuth Client ID** и **Client Secret** — скопируйте их в шаге 3 вкладки **«Подключение»**.
4. При входе введите **`MCP_API_KEY`** (из `server/.env`) или нажмите **«Копировать готовый промпт»** в приложении.

<details>
<summary><b>Хотите постоянную ссылку вместо временной?</b> (Tailscale Funnel · ngrok · свой VPS)</summary>

<br />

Бесплатная ссылка Cloudflare Quick Tunnel меняется после перезапуска. Если нужна **постоянная**:

| Способ | Команда | Что прописать в `server/.env` |
| :--- | :--- | :--- |
| **Tailscale Funnel** *(бесплатно, постоянный URL)* | `tailscale funnel 3847` | `PUBLIC_BASE_URL=https://<pc>.<tailnet>.ts.net` |
| **ngrok** *(статический бесплатный домен)* | `ngrok http --url=<name>.ngrok-free.app 3847` | `PUBLIC_BASE_URL=https://<name>.ngrok-free.app` |
| **Свой VPS + SSH-туннель** | `powershell -File server/start-tunnel.ps1` | `PUBLIC_BASE_URL=https://<domain>/local-mcp` + `SSH_TUNNEL_HOST` |

Когда `PUBLIC_BASE_URL` задан, авто-туннель отключается автоматически и сервер сразу использует ваш адрес.

</details>

---

## Режимы доступа

<img src="docs/assets/permission-modes.svg" alt="Режимы доступа Default, Auto и Turbo" width="100%" />

| Режим | Remote URL | Чтение | Правки | Команды (allowlist) | Когда выбрать |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **Default** | `/mcp/default` | Авто | Спросить | Спросить | Работа с важным проектом |
| **Auto** | `/mcp/auto` | Авто | Авто | Только чтение авто | Ежедневная работа за ПК |
| **Turbo** | `/mcp/turbo` | Авто | Авто | Авто | Веб-версия Gemini без лишних окон |
| **Live** | `/mcp` | — | — | — | Следует за переключателем в приложении |

---

## Что умеет Gemini (8 инструментов)

| Инструмент | Что делает | `readOnlyHint` |
| :--- | :--- | :---: |
| `list_files` | Список файлов и папок внутри `ALLOWED_ROOT` | ✅ |
| `read_file` | Чтение текстового файла | ✅ |
| `search_text` | Поиск текста по файлам в папке | ✅ |
| `get_permissions` | Показывает текущий режим, папку и доступные команды | ✅ |
| `get_edit_summary` | Возвращает статистику правок по файлам (`+N / −M`) | ✅ |
| `write_file` | Создание или перезапись файла | ⚡ в `/mcp/turbo` |
| `edit_file` | Точечная замена фрагмента в файле | ⚡ в `/mcp/turbo` |
| `run_command` | Запуск только команд из белого списка (`git status`, `pytest`, `npm test`…) | ⚡ в `/mcp/turbo` |

### Карточка изменений в стиле ChatGPT

После редактирования файлов Gemini может автоматически показывать компактную карточку (настраивается во вкладке **«Промпт»**: язык `RU / EN`, стиль `Карточка / Таблица`, свои правила):

> ### 🧾 Карточка изменений
> | Файл | Действие | Строки | Баланс |
> | :--- | :--- | :---: | :---: |
> | `src/app.ts` | ✏️ Изменён | **`+14` / `−3`** | 🟩🟩🟩🟩🟥 |
> | **Итого: 1 файл** | — | **`+14` / `−3`** | — |

---

## Безопасность и изоляция

<img src="docs/assets/security-sandbox.svg" alt="Песочница безопасности MCP Studio: что разрешено и что заблокировано" width="100%" />

- Сервер слушает **только `127.0.0.1:3847`** — наружу открывается только зашифрованный HTTPS-туннель.
- Все пути нормализуются через `realpath` — выход через `..`, симлинки и junction невозможен.
- Ключи API делятся на **`mcp`** (только инструменты) и **`admin`** (управление панелью), их можно ротировать и мгновенно отзывать.
- Поддерживается **OAuth 2.0 с PKCE S256** и stateless HMAC-SHA256 токены (30 дней access / 180 дней refresh).
- Автообновление Desktop-клиента строго проверяет заголовок `MZ` и **SHA-256** контрольную сумму.

---

## Экосистема: Windows · Android · Web PWA

| Приложение | Стек | Главное |
| :--- | :--- | :--- |
| **`server/`** | Node.js · TypeScript · Express 5 · MCP SDK | Streamable HTTP сервер, авто-инициализация `.env`, встроенный `TunnelManager`, Web PWA на `/app/` |
| **`desktop/`** | Tauri v2 · Rust · Obsidian Glass UI | Автозапуск сервера и туннеля, кнопка «Ссылка готова», живые волны и diff, вкладка «Промпт», автообновление |
| **`android/`** | Kotlin · Jetpack Compose · Material 3 | 4 вкладки (`Главная · Файлы · Папка · Gemini`), сопряжение по 6-значному коду, подтверждения с телефона |

### Подключение телефона (Android)

1. На ПК откройте вкладку **«Ключи»** → нажмите **«Показать код»**.
2. В приложении **MCP Studio** на Android введите полученные **6 цифр**.
3. Готово — можно видеть изменения и подтверждать действия с телефона.

<details>
<summary><b>Сборка из исходников</b></summary>

#### Сервер + Web PWA (`server/`)
```bash
cd server
npm install
npm run build
npm start
```
*(Файл `.env` и папка `workspace/` создадутся автоматически. При необходимости отключить авто-туннель: `AUTO_TUNNEL=0`.)*

#### Windows Desktop (`desktop/`)
```powershell
# 1. Соберите встроенный standalone-сервер (esbuild)
cd server
npm install
npm run bundle:desktop

# 2. Соберите самодостаточный MCPStudioDesktop.exe (нужен Rust + WebView2)
cd ..\desktop\src-tauri
cargo build --release --jobs 4
```

#### Android APK (`android/`)
```powershell
# JDK 17 + Android SDK 35
cd android
.\gradlew.bat testDebugUnitTest assembleDebug
```

</details>

---

## Частые вопросы

<details>
<summary><b>Нужно ли держать компьютер включённым?</b></summary>
Да — файлы находятся на вашем ПК, поэтому пока вы работаете с ними в Gemini, MCP Studio должен быть открыт. В любой момент можно нажать <b>«Остановить»</b> во вкладке «Подключение», чтобы мгновенно закрыть публичный порт.
</details>

<details>
<summary><b>Безопасно ли открывать порт через Cloudflare Quick Tunnel?</b></summary>
Туннель ведёт только к <code>127.0.0.1:3847</code> по HTTPS, а каждый запрос требует действительный OAuth-токен или API-ключ. Без ключа сервер отвечает <code>401 Unauthorized</code>. Внутри доступ ограничен одной папкой <code>ALLOWED_ROOT</code>.
</details>

<details>
<summary><b>Почему ссылка меняется после перезапуска?</b></summary>
Бесплатный Cloudflare Quick Tunnel не требует аккаунта, поэтому выдаёт случайный адрес на каждую сессию. Нужен постоянный URL — используйте бесплатный <b>Tailscale Funnel</b>, статический домен <b>ngrok</b> или свой VPS (инструкция выше).
</details>

<details>
<summary><b>У меня уже запущен сервер на VPS — он не сломается?</b></summary>
Нет. Если в <code>server/.env</code> задан ваш <code>PUBLIC_BASE_URL</code> (не содержащий <code>example.com</code>), авто-туннель не запускается — приложение сразу работает с вашим адресом.
</details>

---

<div align="center">

Лицензия [MIT](LICENSE) · Сделано для удобной и безопасной работы с локальными файлами в Gemini

</div>
