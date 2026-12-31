(() => {
  const invoke = window.__TAURI__?.core?.invoke;
  const MODE_INDEX = { default: 0, auto: 1, turbo: 2 };
  const MODE_HINTS = {
    default: 'Каждое изменение файла и команда ждут вашего разрешения.',
    auto: 'Файлы правятся сразу; запуск тестов и сборки — с вашего разрешения.',
    turbo: 'Всё внутри выбранной папки выполняется сразу без лишних вопросов.',
  };
  const PERM_MATRIX = {
    default: {
      read: { dot: '', text: 'Авто' },
      edit: { dot: 'ask', text: 'Спросить' },
      cmd: { dot: 'ask', text: 'Спросить' },
    },
    auto: {
      read: { dot: '', text: 'Авто' },
      edit: { dot: '', text: 'Авто' },
      cmd: { dot: 'warn', text: 'Чтение авто' },
    },
    turbo: {
      read: { dot: '', text: 'Авто' },
      edit: { dot: '', text: 'Авто' },
      cmd: { dot: '', text: 'Авто' },
    },
  };
  const TOOL_LABELS = {
    write_file: 'Записал файл',
    edit_file: 'Изменил файл',
    read_file: 'Прочитал файл',
    list_files: 'Открыл папку',
    search_text: 'Поиск по коду',
    run_command: 'Запустил команду',
    get_edit_summary: 'Сводка правок',
    get_permissions: 'Проверка прав',
  };

  const $ = (id) => document.getElementById(id);

  let config = { serverUrl: 'http://127.0.0.1:3847', publicUrl: '', apiKey: '', allowedRoot: '' };
  let state = {
    mode: 'auto',
    allowedRoot: '',
    totals: { calls: 0, filesEdited: 0, linesAdded: 0, linesRemoved: 0 },
    fileStats: [],
    recentEvents: [],
    pendingApprovals: [],
    quickFolders: [],
  };
  let remoteInfo = null;
  let tunnelState = {
    state: 'stopped',
    provider: 'quick',
    permanent: false,
    publicUrl: null,
    message: null,
    error: null,
    actionUrl: null,
    actionLabel: null,
    config: {
      provider: 'quick',
      customPublicUrl: '',
      cloudflarePublicUrl: '',
      hasCloudflareToken: false,
      tailscalePublicUrl: '',
      autoStart: true,
    },
  };
  let selectedTunnelProvider = null;
  let lastTunnelPublicUrl = null;
  let secretRevealed = false;
  let includePromptInTask = true;
  let promptConfig = {
    summaryStyle: 'card',
    autoSummaryCard: true,
    includePermissions: true,
    language: 'ru',
    systemPrefix: '',
    customRules: '',
  };
  let promptDirty = false;
  let expandedFile = null;
  let activityFilter = 'all';
  let motionEngine = null;
  let sseAbort = null;
  let activeApprovalId = null;
  let approvalTimer = null;

  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.hidden = true; }, 2400);
  }

  function humanTool(tool) {
    return TOOL_LABELS[tool] || tool;
  }

  function splitPath(fullPath) {
    const norm = String(fullPath || '').replace(/\\/g, '/');
    const idx = norm.lastIndexOf('/');
    if (idx === -1) return { name: norm || '—', dir: '' };
    return { name: norm.slice(idx + 1), dir: norm.slice(0, idx) };
  }

  function folderBaseName(fullPath) {
    const clean = String(fullPath || '').replace(/[\\/]+$/, '');
    const parts = clean.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] || clean || 'Папка не выбрана';
  }

  async function copyText(text, label = 'Скопировано') {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast(label);
    } catch {
      prompt(label, text);
    }
  }

  function setConnStatus(online, label) {
    const pill = $('connStatus');
    pill.classList.toggle('online', online);
    pill.classList.toggle('offline', !online);
    pill.querySelector('.conn-text').textContent = label || (online ? 'В сети' : 'Нет связи');
    $('startSrvBtn').hidden = online;
  }

  async function api(path, options = {}) {
    const res = await fetch(`${config.serverUrl}${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
        ...(options.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function formatTime(iso) {
    try {
      return new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch { return ''; }
  }

  function renderPermMatrix(mode) {
    const p = PERM_MATRIX[mode] || PERM_MATRIX.auto;
    const set = (dotId, valId, item) => {
      const dot = $(dotId);
      const val = $(valId);
      if (dot) dot.className = `perm-dot${item.dot ? ` ${item.dot}` : ''}`;
      if (val) val.textContent = item.text;
    };
    set('permReadDot', 'permReadVal', p.read);
    set('permEditDot', 'permEditVal', p.edit);
    set('permCmdDot', 'permCmdVal', p.cmd);
  }

  function renderMode(mode) {
    document.body.dataset.mode = mode;
    const idx = MODE_INDEX[mode] ?? 1;
    $('modeThumb').style.transform = `translateX(${idx * 100}%)`;
    $('modeBadge').textContent = mode.toUpperCase();
    $('modeBadge').className = `mode-badge ${mode}`;
    $('modeHint').textContent = MODE_HINTS[mode] || '';
    renderPermMatrix(mode);
    document.querySelectorAll('.mode-option').forEach((btn) => {
      const active = btn.dataset.mode === mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });
    if (motionEngine) motionEngine.setMode(mode);
    if (remoteInfo) renderRemotePanel();
  }

  function renderTotals() {
    const { calls, filesEdited, linesAdded, linesRemoved } = state.totals;
    window.MCPMotion.animateNumber($('kpiAdded'), linesAdded, '+');
    window.MCPMotion.animateNumber($('kpiRemoved'), linesRemoved, '−');
    window.MCPMotion.animateNumber($('kpiFiles'), filesEdited, '');
    window.MCPMotion.animateNumber($('kpiCalls'), calls, '');
    $('legendAdded').textContent = String(linesAdded);
    $('legendRemoved').textContent = String(linesRemoved);
    $('filesCountBadge').textContent = String(filesEdited);
    const subCnt = $('subFilesCount');
    if (subCnt) subCnt.textContent = String(filesEdited);
  }

  function renderRootDisplay(fullPath) {
    $('currentRootText').textContent = fullPath || '—';
    const nameEl = $('currentRootName');
    if (nameEl) nameEl.textContent = folderBaseName(fullPath);
  }

  function renderQuickFolders() {
    const root = $('quickFolders');
    root.replaceChildren();
    for (const qf of state.quickFolders || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip';
      btn.textContent = qf.label;
      btn.title = qf.path;
      btn.onclick = () => applyRoot(qf.path);
      root.append(btn);
    }
  }

  function renderFiles() {
    const root = $('filesList');
    root.replaceChildren();
    const list = state.fileStats || [];
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML = 'Изменённых файлов пока нет.<br>Когда Gemini изменит файл, здесь появится карточка правок.';
      root.append(empty);
      return;
    }
    for (const file of list) {
      const { name: baseName, dir } = splitPath(file.path);
      const card = document.createElement('div');
      card.className = 'file-card';
      const head = document.createElement('button');
      head.type = 'button';
      head.className = 'file-card-head';
      const left = document.createElement('div');
      left.style.minWidth = '0';
      const name = document.createElement('div');
      name.className = 'file-name';
      name.textContent = baseName;
      name.title = file.path;
      const meta = document.createElement('div');
      meta.className = 'file-dir';
      meta.textContent = `${dir ? `${dir} · ` : ''}${file.created ? 'Создан' : 'Изменён'} · ${formatTime(file.lastEditedAt)}`;
      left.append(name, meta);
      const right = document.createElement('div');
      right.className = 'diff-counts';
      const a = document.createElement('span'); a.className = 'add'; a.textContent = `+${file.linesAdded}`;
      const d = document.createElement('span'); d.className = 'del'; d.textContent = `−${file.linesRemoved}`;
      right.append(a, d);
      head.append(left, right);
      head.onclick = () => {
        expandedFile = expandedFile === file.path ? null : file.path;
        renderFiles();
      };
      const total = Math.max(1, file.linesAdded + file.linesRemoved);
      const bar = document.createElement('div'); bar.className = 'diff-bar';
      const bAdd = document.createElement('div'); bAdd.className = 'diff-bar-add'; bAdd.style.width = `${(file.linesAdded / total) * 100}%`;
      const bDel = document.createElement('div'); bDel.className = 'diff-bar-del'; bDel.style.width = `${(file.linesRemoved / total) * 100}%`;
      bar.append(bAdd, bDel);
      card.append(head, bar);
      if (expandedFile === file.path && Array.isArray(file.lastDiff) && file.lastDiff.length) {
        const preview = document.createElement('div');
        preview.className = 'diff-preview';
        for (const dl of file.lastDiff) {
          const line = document.createElement('div');
          line.className = `diff-line ${dl.type}`;
          const sign = dl.type === 'add' ? '+' : dl.type === 'del' ? '-' : ' ';
          line.textContent = `${sign} ${dl.line}`;
          preview.append(line);
        }
        card.append(preview);
      }
      root.append(card);
    }
  }

  function eventCategory(ev) {
    if (ev.tool === 'write_file' || ev.tool === 'edit_file') return 'edit';
    if (ev.tool === 'run_command') return 'cmd';
    return 'read';
  }

  function renderActivity() {
    const root = $('activityList');
    root.replaceChildren();
    const filtered = (state.recentEvents || []).filter(
      (ev) => activityFilter === 'all' || eventCategory(ev) === activityFilter
    );
    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'Действия Gemini появятся здесь в реальном времени.';
      root.append(empty);
      return;
    }
    for (const ev of filtered.slice(0, 60)) {
      const row = document.createElement('div');
      row.className = 'activity-row';
      const icon = document.createElement('div');
      const cat = eventCategory(ev);
      icon.className = `act-icon ${ev.status === 'ok' ? cat : ev.status}`;
      icon.textContent = ev.status === 'denied' ? '!' : ev.status === 'error' ? '×' : cat === 'edit' ? 'Δ' : cat === 'cmd' ? '>' : '•';
      const body = document.createElement('div'); body.style.minWidth = '0';
      const title = document.createElement('div'); title.className = 'act-title';
      title.textContent = ev.status === 'denied' ? `${humanTool(ev.tool)} (отклонено)` : ev.status === 'error' ? `${humanTool(ev.tool)} (ошибка)` : humanTool(ev.tool);
      const sub = document.createElement('div'); sub.className = 'act-sub';
      sub.textContent = ev.command || (ev.path ? splitPath(ev.path).name : '') || ev.note || '';
      sub.title = ev.command || ev.path || ev.note || '';
      body.append(title, sub);
      const right = document.createElement('div'); right.className = 'act-right';
      if (cat === 'edit' && (ev.linesAdded || ev.linesRemoved)) {
        right.textContent = `+${ev.linesAdded || 0} −${ev.linesRemoved || 0}`;
        right.style.color = '#a7f3d0';
      } else {
        right.textContent = `${ev.durationMs}ms`;
      }
      const time = document.createElement('div'); time.style.color = '#798499'; time.textContent = formatTime(ev.timestamp);
      right.append(time);
      row.append(icon, body, right);
      root.append(row);
    }
  }

  function renderRemotePanel() {
    if (!remoteInfo) return;
    $('oauthClientIdText').textContent = remoteInfo.oauthClientId || '—';
    $('oauthClientSecretText').textContent = secretRevealed
      ? (remoteInfo.oauthClientSecret || '—')
      : '••••••••••••••••••••';
    $('toggleSecretBtn').textContent = secretRevealed ? 'Скрыть' : 'Показать';

    const list = $('remoteUrlList');
    list.replaceChildren();
    const items = [
      { key: 'turbo', tag: 'TURBO', rec: true, desc: 'Без лишних запросов разрешений', url: remoteInfo.modeUrls?.turbo },
      { key: 'auto', tag: 'AUTO', desc: 'Правки авто, команды — запрос', url: remoteInfo.modeUrls?.auto },
      { key: 'default', tag: 'DEFAULT', desc: 'Спрашивать перед каждой правкой', url: remoteInfo.modeUrls?.default },
      { key: 'dynamic', tag: 'LIVE', desc: 'Меняется вместе с режимом здесь', url: remoteInfo.dynamicUrl },
    ];
    for (const item of items) {
      if (!item.url) continue;
      const row = document.createElement('div');
      row.className = `remote-url-row${item.key === state.mode ? ' active' : ''}`;
      const left = document.createElement('div');
      left.style.minWidth = '0';
      const head = document.createElement('div');
      head.className = 'remote-url-head';
      const tag = document.createElement('span');
      tag.className = `remote-tag ${item.key}`;
      tag.textContent = item.tag;
      head.append(tag);
      if (item.rec) {
        const rec = document.createElement('span');
        rec.className = 'rec-badge';
        rec.textContent = 'Рекомендуется';
        head.append(rec);
      }
      const desc = document.createElement('span');
      desc.className = 'remote-desc';
      desc.textContent = item.desc;
      head.append(desc);
      const code = document.createElement('code');
      code.className = 'remote-url-code';
      code.textContent = item.url;
      code.title = item.url;
      left.append(head, code);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = item.rec ? 'btn-emerald xs' : 'btn-ghost xs';
      btn.textContent = 'Копия';
      btn.onclick = () => copyText(item.url, `Адрес ${item.tag} скопирован`);
      row.append(left, btn);
      list.append(row);
    }
  }

  function renderTunnelConfigUI(provider) {
    const p = provider || tunnelState.provider || 'quick';
    document.querySelectorAll('.tunnel-mode-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tprovider === p);
    });
    const tsBox = $('tunnelCfgTailscale');
    const cfBox = $('tunnelCfgCloudflare');
    const cuBox = $('tunnelCfgCustom');
    if (tsBox) tsBox.hidden = p !== 'tailscale';
    if (cfBox) cfBox.hidden = p !== 'cloudflare-token';
    if (cuBox) cuBox.hidden = p !== 'custom';

    const cfg = tunnelState.config || {};
    const cfDomain = $('cfDomainInput');
    const cfState = $('cfTokenState');
    const customUrl = $('customUrlInput');
    if (cfDomain && document.activeElement !== cfDomain && !cfDomain.value && cfg.cloudflarePublicUrl) {
      cfDomain.value = cfg.cloudflarePublicUrl;
    }
    if (cfState) {
      cfState.textContent = cfg.hasCloudflareToken ? 'сохранён' : 'не сохранён';
    }
    if (customUrl && document.activeElement !== customUrl && !customUrl.value && cfg.customPublicUrl) {
      customUrl.value = cfg.customPublicUrl;
    }
  }

  function renderTunnelStatus(tunnel) {
    if (tunnel) tunnelState = { ...tunnelState, ...tunnel };
    const statusEl = $('tunnelStatus');
    const textEl = $('tunnelStatusText');
    const startBtn = $('startTunnelBtn');
    const stopBtn = $('stopTunnelBtn');
    const actionBtn = $('tunnelActionBtn');
    const linkBox = $('tunnelLinkBox');
    const urlText = $('tunnelUrlText');
    const permBadge = $('tunnelPermBadge');
    const hintText = $('tunnelHintText');
    const quickBtn = $('quickLinkBtn');

    const st = tunnelState.state || 'stopped';
    const provider = tunnelState.provider || 'quick';
    const isPermanent = Boolean(tunnelState.permanent ?? provider !== 'quick');
    const base = (tunnelState.publicUrl || '').replace(/\/+$/, '');
    const isPublicOnline = st === 'online' && Boolean(base) && !base.includes('127.0.0.1') && !base.includes('localhost');
    const readyGeminiUrl = isPublicOnline ? `${base}/mcp/turbo` : '';

    if (!selectedTunnelProvider) {
      selectedTunnelProvider = provider;
    }
    renderTunnelConfigUI(selectedTunnelProvider);

    if (statusEl && textEl) {
      if (st === 'online' && isPublicOnline) {
        let host = base;
        try { host = new URL(base).host; } catch {}
        statusEl.className = 'tunnel-status online';
        textEl.textContent = isPermanent
          ? `Постоянная · ${host}`
          : `Временная · ${host}`;
      } else if (st === 'downloading') {
        statusEl.className = 'tunnel-status busy';
        textEl.textContent = tunnelState.message || 'Загружаем cloudflared…';
      } else if (st === 'starting') {
        statusEl.className = 'tunnel-status busy';
        textEl.textContent = tunnelState.message || 'Открываем порт…';
      } else if (st === 'error') {
        statusEl.className = 'tunnel-status offline';
        textEl.textContent = tunnelState.message || tunnelState.error || 'Ошибка туннеля';
      } else {
        statusEl.className = 'tunnel-status offline';
        textEl.textContent = tunnelState.message || 'Порт закрыт';
      }
    }

    if (actionBtn) {
      const hasAction = Boolean(tunnelState.actionUrl);
      actionBtn.hidden = !hasAction;
      if (hasAction) {
        actionBtn.textContent = tunnelState.actionLabel || 'Открыть';
        actionBtn.dataset.url = tunnelState.actionUrl;
      }
    }

    if (startBtn) {
      const busy = st === 'downloading' || st === 'starting';
      const hideStart = st === 'online' && selectedTunnelProvider === provider;
      startBtn.hidden = hideStart;
      startBtn.disabled = busy;
      startBtn.textContent = busy
        ? 'Запуск…'
        : selectedTunnelProvider === 'tailscale'
          ? 'Включить Tailscale'
          : selectedTunnelProvider === 'cloudflare-token'
            ? 'Подключить домен'
            : selectedTunnelProvider === 'custom'
              ? 'Применить URL'
              : 'Открыть порт';
    }
    if (stopBtn) {
      stopBtn.hidden = !(st === 'online' && provider !== 'custom') && st !== 'starting';
    }
    if (linkBox && urlText) {
      linkBox.hidden = !isPublicOnline;
      urlText.textContent = readyGeminiUrl || '—';
      urlText.title = readyGeminiUrl;
    }
    if (permBadge) {
      permBadge.className = `perm-type-badge ${isPermanent ? 'perm' : 'temp'}`;
      permBadge.textContent = isPermanent ? 'Постоянная' : 'Временная';
    }
    if (hintText) {
      if (isPublicOnline && isPermanent) {
        hintText.textContent = 'Постоянная ссылка активна — вставьте её в Gemini один раз, после перезапуска она не изменится.';
      } else if (isPublicOnline) {
        hintText.textContent = 'Временная ссылка сменится при перезапуске. Чтобы не менять её каждый раз, выберите вкладку «Tailscale».';
      } else if (st === 'downloading') {
        hintText.textContent = 'Скачивается официальный бинарник Cloudflare (~30 МБ). Нужно только один раз.';
      } else if (st === 'error' && tunnelState.error) {
        hintText.textContent = tunnelState.error;
      } else {
        hintText.textContent = 'Выберите «Tailscale» для бесплатной постоянной ссылки или «Быстрая» для запуска без регистрации.';
      }
    }
    if (quickBtn) {
      quickBtn.hidden = !isPublicOnline;
      quickBtn.dataset.url = readyGeminiUrl;
      const labelSpan = quickBtn.querySelector('span:last-child');
      if (labelSpan) {
        labelSpan.textContent = isPermanent ? 'Постоянная ссылка · Копия' : 'Ссылка готова · Копировать';
      }
    }

    if (base !== lastTunnelPublicUrl) {
      lastTunnelPublicUrl = base;
      if (remoteInfo) {
        loadRemoteInfo(true);
      }
    }
  }

  async function loadRemoteInfo(skipTunnelRefresh = false) {
    try {
      remoteInfo = await api('/api/remote-info');
      if (remoteInfo.promptConfig) renderPromptConfigForm(remoteInfo.promptConfig);
      if (remoteInfo.tunnel && !skipTunnelRefresh) {
        lastTunnelPublicUrl = (remoteInfo.tunnel.publicUrl || '').replace(/\/+$/, '');
        renderTunnelStatus(remoteInfo.tunnel);
      }
      renderRemotePanel();
    } catch {}
  }

  function renderPromptConfigForm(cfg, force = false) {
    if (!cfg) return;
    if (!force && promptDirty) return;
    promptConfig = { ...promptConfig, ...cfg };
    const style = promptConfig.summaryStyle === 'compact' ? 'compact' : 'card';
    const lang = promptConfig.language === 'en' ? 'en' : 'ru';
    document.querySelectorAll('[data-pstyle]').forEach((b) => {
      b.classList.toggle('active', b.dataset.pstyle === style);
    });
    document.querySelectorAll('[data-plang]').forEach((b) => {
      b.classList.toggle('active', b.dataset.plang === lang);
    });
    const autoEl = $('pcAutoCard');
    const permsEl = $('pcIncludePerms');
    const sysEl = $('pcSystemPrefix');
    const rulesEl = $('pcCustomRules');
    if (autoEl) autoEl.checked = promptConfig.autoSummaryCard !== false;
    if (permsEl) permsEl.checked = promptConfig.includePermissions !== false;
    if (sysEl && (force || document.activeElement !== sysEl)) sysEl.value = promptConfig.systemPrefix || '';
    if (rulesEl && (force || document.activeElement !== rulesEl)) rulesEl.value = promptConfig.customRules || '';
    const badge = $('composerStyleBadge');
    if (badge) badge.textContent = style === 'card' ? 'Карточка ChatGPT' : 'Таблица';
    const prev = $('promptCardPreview');
    if (prev) {
      prev.style.borderLeftColor = style === 'card' ? 'var(--add)' : 'var(--text-muted)';
      prev.querySelector('strong').textContent = style === 'card'
        ? (lang === 'en' ? '🧾 Changes Card (ChatGPT style)' : '🧾 Карточка изменений (превью ChatGPT)')
        : (lang === 'en' ? '📊 Compact Summary Table' : '📊 Компактная таблица изменений');
    }
  }

  function renderSessionApprovals() {
    const row = $('sessionApprovedRow');
    const txt = $('sessionApprovedText');
    if (!row || !txt) return;
    const list = state.sessionApprovedTools || [];
    if (!list.length) {
      row.hidden = true;
      return;
    }
    row.hidden = false;
    txt.textContent = `Разрешено на сессию: ${list.map(humanTool).join(', ')}`;
  }

  function buildTaskPayload() {
    const task = ($('geminiInput')?.value || '').trim();
    if (!includePromptInTask) return task;
    const basePrompt = remoteInfo?.geminiPrompt || '';
    if (!task) return basePrompt;
    if (!basePrompt) return task;
    return `${basePrompt}\n\n---\nЗадача:\n${task}`;
  }

  function renderFullState(snapshot) {
    state = snapshot;
    renderRootDisplay(state.allowedRoot);
    renderMode(state.mode);
    renderTotals();
    renderQuickFolders();
    renderFiles();
    renderActivity();
    renderSessionApprovals();
    if (state.promptConfig) renderPromptConfigForm(state.promptConfig);
    if (motionEngine) motionEngine.seedFromEvents(state.recentEvents);
    if (Array.isArray(state.pendingApprovals) && state.pendingApprovals.length > 0) {
      showApproval(state.pendingApprovals[0]);
    } else {
      hideApproval();
    }
  }

  function showApproval(item) {
    activeApprovalId = item.id;
    $('approvalTitle').textContent = item.summary || humanTool(item.tool);
    $('approvalTarget').textContent = item.command || item.path || humanTool(item.tool);
    const statsEl = $('approvalStats');
    if (item.estimatedAdded !== undefined || item.estimatedRemoved !== undefined) {
      statsEl.replaceChildren();
      const a = document.createElement('span'); a.className = 'add'; a.textContent = `+${item.estimatedAdded || 0} строк`;
      const d = document.createElement('span'); d.className = 'del'; d.textContent = `−${item.estimatedRemoved || 0} строк`;
      statsEl.append(a, d);
      statsEl.hidden = false;
    } else {
      statsEl.hidden = true;
    }
    $('approvalOverlay').hidden = false;
    clearInterval(approvalTimer);
    const bar = $('approvalBar');
    const expires = new Date(item.expiresAt).getTime();
    const total = Math.max(1000, expires - new Date(item.createdAt).getTime());
    const tick = () => {
      const pct = Math.max(0, Math.min(100, ((expires - Date.now()) / total) * 100));
      bar.style.width = `${pct}%`;
      if (pct <= 0) hideApproval();
    };
    tick();
    approvalTimer = setInterval(tick, 1000);
  }

  function hideApproval() {
    activeApprovalId = null;
    clearInterval(approvalTimer);
    $('approvalOverlay').hidden = true;
  }

  async function decideApproval(approved, rememberForSession = false) {
    if (!activeApprovalId) return;
    const id = activeApprovalId;
    hideApproval();
    try {
      await api(`/api/approvals/${encodeURIComponent(id)}/decide`, {
        method: 'POST',
        body: JSON.stringify({ approved, rememberForSession }),
      });
      toast(approved ? (rememberForSession ? 'Разрешено на сессию' : 'Разрешено') : 'Отклонено');
    } catch (err) { toast(err.message); }
  }

  async function loadKeys() {
    try {
      const data = await api('/api/keys');
      const root = $('keysList');
      root.replaceChildren();
      for (const k of data.keys || []) {
        const row = document.createElement('div');
        row.className = 'key-row';
        const meta = document.createElement('div'); meta.className = 'key-meta';
        const name = document.createElement('div'); name.className = 'key-name';
        const dot = document.createElement('span'); dot.className = `status-dot ${k.status}`;
        name.append(dot, document.createTextNode(k.name));
        const sub = document.createElement('div'); sub.className = 'key-sub';
        sub.textContent = `${k.prefix} · ${(k.scopes || []).join(',')} · ${k.useCount || 0} вызовов`;
        meta.append(name, sub);
        const actions = document.createElement('div'); actions.className = 'key-actions';
        if (!k.builtin) {
          const rot = document.createElement('button'); rot.type = 'button'; rot.className = 'btn-ghost xs'; rot.textContent = 'Обновить';
          rot.onclick = async () => {
            try {
              const r = await api(`/api/keys/${encodeURIComponent(k.id)}/rotate`, { method: 'POST', body: '{}' });
              await navigator.clipboard?.writeText(r.secret).catch(() => {});
              prompt('Новый секрет ключа (показывается 1 раз):', r.secret);
              loadKeys();
            } catch (err) { toast(err.message); }
          };
          const del = document.createElement('button'); del.type = 'button'; del.className = 'btn-danger'; del.textContent = 'Отозвать';
          del.onclick = async () => {
            if (!confirm(`Отозвать ключ "${k.name}"?`)) return;
            try {
              await api(`/api/keys/${encodeURIComponent(k.id)}`, { method: 'DELETE' });
              toast('Ключ отозван');
              loadKeys();
            } catch (err) { toast(err.message); }
          };
          actions.append(rot, del);
        }
        row.append(meta, actions);
        root.append(row);
      }
    } catch {}
  }

  async function applyRoot(newPath) {
    try {
      const res = await api('/api/root', { method: 'POST', body: JSON.stringify({ path: newPath }) });
      renderRootDisplay(res.allowedRoot);
      loadRemoteInfo();
      toast('Рабочая папка обновлена');
    } catch (err) { toast(err.message); }
  }

  async function connectSSELoop() {
    if (sseAbort) sseAbort.abort();
    sseAbort = new AbortController();
    const signal = sseAbort.signal;

    while (!signal.aborted) {
      try {
        const res = await fetch(`${config.serverUrl}/api/events`, {
          headers: { Authorization: `Bearer ${config.apiKey}` },
          signal,
        });
        if (!res.ok || !res.body) throw new Error(`SSE HTTP ${res.status}`);
        setConnStatus(true, 'В сети');
        loadKeys();
        loadRemoteInfo();

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let eventType = 'message';
        let dataBuf = '';

        while (!signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() || '';
          for (const line of lines) {
            if (line.startsWith(':')) continue;
            if (line.startsWith('event:')) {
              eventType = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataBuf += line.slice(5).trim();
            } else if (line === '') {
              if (dataBuf) {
                handleSseMessage(eventType, dataBuf);
                dataBuf = '';
              }
              eventType = 'message';
            }
          }
        }
      } catch {
        setConnStatus(false, 'Переподключение…');
      }
      if (!signal.aborted) {
        await new Promise((r) => setTimeout(r, 2500));
      }
    }
  }

  function handleSseMessage(type, raw) {
    try {
      const data = JSON.parse(raw);
      if (type === 'state') {
        renderFullState(data);
      } else if (type === 'activity') {
        const { event, totals, fileStats } = data;
        state.totals = totals;
        state.fileStats = fileStats;
        state.recentEvents = [event, ...(state.recentEvents || [])].slice(0, 80);
        renderTotals();
        renderFiles();
        renderActivity();
        const target = event.command || (event.path ? splitPath(event.path).name : '') || '';
        const delta = (event.linesAdded || event.linesRemoved) ? ` (+${event.linesAdded || 0} / −${event.linesRemoved || 0})` : '';
        $('motionTicker').textContent = `${humanTool(event.tool)}${target ? `: ${target}` : ''}${delta}`;
        if (motionEngine) motionEngine.triggerEvent(event);
      } else if (type === 'approval_requested') {
        showApproval(data);
      } else if (type === 'approval_resolved') {
        if (activeApprovalId === data.id) hideApproval();
      } else if (type === 'tunnel') {
        renderTunnelStatus(data);
      }
    } catch {}
  }

  // Bind UI events
  document.querySelectorAll('.mode-option').forEach((btn) => {
    btn.onclick = async () => {
      const mode = btn.dataset.mode;
      renderMode(mode);
      try {
        await api('/api/mode', { method: 'POST', body: JSON.stringify({ mode }) });
        loadRemoteInfo();
        toast(`Режим: ${mode.toUpperCase()}`);
      } catch (err) { toast(err.message); }
    };
  });

  $('clearBtn').onclick = async () => {
    if (!confirm('Очистить историю действий и статистику правок?')) return;
    try { await api('/api/activity/clear', { method: 'POST', body: '{}' }); toast('Очищено'); }
    catch (err) { toast(err.message); }
  };

  $('nativePickBtn').onclick = async () => {
    try {
      const selected = await invoke('pick_folder_dialog', { initial: state.allowedRoot || config.allowedRoot });
      if (selected) await applyRoot(selected);
    } catch (err) { toast(String(err)); }
  };

  $('startSrvBtn').onclick = async () => {
    try {
      const msg = await invoke('start_local_server');
      toast(msg);
    } catch (err) { toast(String(err)); }
  };

  async function openSafeExternal(url) {
    if (!url) return;
    if (invoke) {
      try { await invoke('open_external_url', { url }); }
      catch (err) { toast(String(err)); }
    } else {
      window.open(url, '_blank', 'noopener');
    }
  }

  document.querySelectorAll('.tunnel-mode-btn').forEach((btn) => {
    btn.onclick = () => {
      selectedTunnelProvider = btn.dataset.tprovider;
      renderTunnelStatus();
    };
  });

  $('tunnelActionBtn')?.addEventListener('click', () => {
    openSafeExternal($('tunnelActionBtn')?.dataset?.url);
  });
  $('autoSetupTailscaleBtn')?.addEventListener('click', async () => {
    const btn = $('autoSetupTailscaleBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Настройка…'; }
    try {
      selectedTunnelProvider = 'tailscale';
      renderTunnelStatus({ state: 'starting', provider: 'tailscale', message: 'Запускаем авто-настройку Tailscale…', error: null });
      const res = await api('/api/tunnel/tailscale/setup', { method: 'POST', body: '{}' });
      if (res.tunnel) renderTunnelStatus(res.tunnel);
      if (res.step === 'online') {
        await loadRemoteInfo(true);
        toast('Постоянная ссылка Tailscale готова!');
      } else if (res.tunnel?.actionUrl) {
        toast(res.tunnel.message || 'Откройте браузер для завершения входа');
        await openSafeExternal(res.tunnel.actionUrl);
      } else if (!res.ok) {
        toast(res.tunnel?.error || 'Не удалось завершить настройку Tailscale');
      }
    } catch (err) {
      const msg = String(err.message || err);
      renderTunnelStatus({ state: 'error', provider: 'tailscale', error: msg, message: msg });
      toast(msg);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Настроить автоматически'; }
    }
  });
  $('openCfDashBtn')?.addEventListener('click', () => {
    openSafeExternal('https://one.dash.cloudflare.com/');
  });
  $('saveCfTunnelBtn')?.addEventListener('click', async () => {
    const cloudflarePublicUrl = ($('cfDomainInput')?.value || '').trim();
    const tokenVal = ($('cfTokenInput')?.value || '').trim();
    if (!cloudflarePublicUrl) return toast('Введите HTTPS-домен Cloudflare');
    const body = { provider: 'cloudflare-token', cloudflarePublicUrl, startNow: true };
    if (tokenVal) body.cloudflareToken = tokenVal;
    try {
      renderTunnelStatus({ state: 'starting', provider: 'cloudflare-token', message: 'Подключаем домен…', error: null });
      const res = await api('/api/tunnel/config', { method: 'POST', body: JSON.stringify(body) });
      if ($('cfTokenInput')) $('cfTokenInput').value = '';
      selectedTunnelProvider = 'cloudflare-token';
      if (res.tunnel) renderTunnelStatus(res.tunnel);
      await loadRemoteInfo(true);
      toast('Постоянный домен подключён');
    } catch (err) {
      const msg = String(err.message || err);
      renderTunnelStatus({ state: 'error', error: msg, message: msg });
      toast(msg);
    }
  });
  $('saveCustomUrlBtn')?.addEventListener('click', async () => {
    const customPublicUrl = ($('customUrlInput')?.value || '').trim();
    if (!customPublicUrl) return toast('Введите постоянный HTTPS-адрес');
    try {
      const res = await api('/api/tunnel/config', {
        method: 'POST',
        body: JSON.stringify({ provider: 'custom', customPublicUrl, startNow: true }),
      });
      selectedTunnelProvider = 'custom';
      if (res.tunnel) renderTunnelStatus(res.tunnel);
      await loadRemoteInfo(true);
      toast('Постоянная ссылка сохранена');
    } catch (err) {
      toast(String(err.message || err));
    }
  });

  $('refreshRemoteBtn').onclick = () => loadRemoteInfo();
  $('startTunnelBtn').onclick = async () => {
    const targetProvider = selectedTunnelProvider || tunnelState.provider || 'quick';
    if (targetProvider === 'custom') {
      $('saveCustomUrlBtn')?.click();
      return;
    }
    if (targetProvider === 'cloudflare-token' && !tunnelState.config?.hasCloudflareToken) {
      $('saveCfTunnelBtn')?.click();
      return;
    }
    try {
      renderTunnelStatus({ state: 'starting', provider: targetProvider, message: 'Открываем порт…', error: null });
      const res = await api('/api/tunnel/start', {
        method: 'POST',
        body: JSON.stringify({ provider: targetProvider }),
      });
      if (res.tunnel) renderTunnelStatus(res.tunnel);
      await loadRemoteInfo(true);
      toast(res.tunnel?.permanent ? 'Постоянная ссылка активна' : 'Публичная ссылка готова');
    } catch (err) {
      const msg = String(err.message || err);
      renderTunnelStatus({ state: 'error', error: msg, message: msg });
      toast(msg);
      loadRemoteInfo();
    }
  };
  $('stopTunnelBtn')?.addEventListener('click', async () => {
    try {
      const res = await api('/api/tunnel/stop', { method: 'POST', body: '{}' });
      if (res.tunnel) renderTunnelStatus(res.tunnel);
      await loadRemoteInfo(true);
      toast('Публичный порт закрыт');
    } catch (err) {
      toast(String(err.message || err));
    }
  });
  $('copyTunnelUrlBtn')?.addEventListener('click', () => {
    const url = tunnelState.publicUrl ? `${tunnelState.publicUrl.replace(/\/+$/, '')}/mcp/turbo` : '';
    copyText(url, 'Ссылка для Gemini скопирована');
  });
  $('quickLinkBtn')?.addEventListener('click', () => {
    const url = $('quickLinkBtn')?.dataset?.url || '';
    copyText(url, 'Ссылка для Gemini скопирована');
  });
  $('copyClientIdBtn').onclick = () => copyText(remoteInfo?.oauthClientId, 'Client ID скопирован');
  $('toggleSecretBtn').onclick = () => {
    secretRevealed = !secretRevealed;
    renderRemotePanel();
  };
  $('copySecretBtn').onclick = () => copyText(remoteInfo?.oauthClientSecret, 'Client Secret скопирован');
  $('copyGeminiPromptBtn').onclick = () => copyText(remoteInfo?.geminiPrompt, 'Промпт скопирован');

  $('newKeyBtn').onclick = async () => {
    const name = prompt('Название нового ключа:', 'Gemini Client');
    if (!name) return;
    const isAdmin = confirm('Выдать полные права (mcp + admin)?\nОК = полные права, Отмена = только файлы');
    try {
      const res = await api('/api/keys', {
        method: 'POST',
        body: JSON.stringify({ name, scopes: isAdmin ? ['mcp', 'admin'] : ['mcp'] }),
      });
      await navigator.clipboard?.writeText(res.secret).catch(() => {});
      prompt('Секрет нового ключа (скопируйте, он показывается 1 раз):', res.secret);
      loadKeys();
    } catch (err) { toast(err.message); }
  };

  $('pairCodeBtn').onclick = async () => {
    try {
      const res = await api('/api/keys/pair-code', {
        method: 'POST',
        body: JSON.stringify({ name: 'Android Phone' }),
      });
      $('pairCodeText').textContent = res.code;
      $('pairBox').hidden = false;
      toast('Код действует 5 минут');
    } catch (err) { toast(err.message); }
  };

  $('approveBtn').onclick = () => decideApproval(true, false);
  $('approveSessionBtn').onclick = () => decideApproval(true, true);
  $('denyBtn').onclick = () => decideApproval(false, false);

  $('resetSessionApprovalsBtn')?.addEventListener('click', async () => {
    try {
      await api('/api/approvals/reset-session', { method: 'POST', body: '{}' });
      toast('Разрешения сессии сброшены');
    } catch (err) { toast(err.message); }
  });

  // Quick task chips & Gemini Composer
  document.querySelectorAll('[data-quick-task]').forEach((chip) => {
    chip.onclick = () => {
      const input = $('geminiInput');
      if (!input) return;
      input.value = chip.dataset.quickTask || '';
      input.focus();
    };
  });
  $('includePromptChip')?.addEventListener('click', () => {
    includePromptInTask = !includePromptInTask;
    $('includePromptChip').classList.toggle('active', includePromptInTask);
  });
  $('copyTaskBtn')?.addEventListener('click', () => {
    const payload = buildTaskPayload();
    if (!payload) return toast('Напишите задачу для Gemini');
    copyText(payload, includePromptInTask ? 'Задача и промпт скопированы' : 'Задача скопирована');
  });
  $('openGeminiBtn')?.addEventListener('click', async () => {
    const payload = buildTaskPayload();
    if (payload) {
      await navigator.clipboard?.writeText(payload).catch(() => {});
      toast('Скопировано — открываем Gemini…');
    }
    const url = 'https://gemini.google.com/app';
    if (invoke) {
      try { await invoke('open_external_url', { url }); } catch (err) { toast(String(err)); }
    } else {
      window.open(url, '_blank', 'noopener');
    }
  });
  $('geminiInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      $('openGeminiBtn')?.click();
    }
  });

  // Prompt Customizer Controls
  document.querySelectorAll('[data-pstyle]').forEach((btn) => {
    btn.onclick = () => {
      promptDirty = true;
      promptConfig.summaryStyle = btn.dataset.pstyle;
      renderPromptConfigForm(promptConfig, true);
    };
  });
  document.querySelectorAll('[data-plang]').forEach((btn) => {
    btn.onclick = () => {
      promptDirty = true;
      promptConfig.language = btn.dataset.plang;
      renderPromptConfigForm(promptConfig, true);
    };
  });
  ['pcAutoCard', 'pcIncludePerms', 'pcSystemPrefix', 'pcCustomRules'].forEach((id) => {
    $(id)?.addEventListener('input', () => { promptDirty = true; });
    $(id)?.addEventListener('change', () => { promptDirty = true; });
  });
  $('savePromptCfgBtn')?.addEventListener('click', async () => {
    const payload = {
      summaryStyle: promptConfig.summaryStyle,
      language: promptConfig.language,
      autoSummaryCard: $('pcAutoCard')?.checked !== false,
      includePermissions: $('pcIncludePerms')?.checked !== false,
      systemPrefix: $('pcSystemPrefix')?.value || '',
      customRules: $('pcCustomRules')?.value || '',
    };
    try {
      const res = await api('/api/prompt-config', { method: 'POST', body: JSON.stringify(payload) });
      promptDirty = false;
      renderPromptConfigForm(res.promptConfig, true);
      await loadRemoteInfo();
      toast('Промпт сохранён');
    } catch (err) { toast(err.message); }
  });
  $('resetPromptCfgBtn')?.addEventListener('click', async () => {
    try {
      const res = await api('/api/prompt-config/reset', { method: 'POST', body: '{}' });
      promptDirty = false;
      renderPromptConfigForm(res.promptConfig, true);
      await loadRemoteInfo();
      toast('Настройки сброшены');
    } catch (err) { toast(err.message); }
  });

  // Activity filter chips
  document.querySelectorAll('.filter-chip').forEach((chip) => {
    chip.onclick = () => {
      activityFilter = chip.dataset.filter;
      document.querySelectorAll('.filter-chip').forEach((c) => c.classList.toggle('active', c === chip));
      renderActivity();
    };
  });

  // Right-column tabs (Файлы / Подключение / Промпт / Ключи)
  document.querySelectorAll('.desk-tab').forEach((tab) => {
    tab.onclick = () => {
      const target = tab.dataset.pane;
      document.querySelectorAll('.desk-tab').forEach((t) => t.classList.toggle('active', t === tab));
      document.querySelectorAll('.desk-pane').forEach((pane) => {
        pane.hidden = pane.dataset.pane !== target;
      });
      if (target === 'keys') loadKeys();
      if (target === 'connect' || target === 'prompt') loadRemoteInfo();
    };
  });

  // Sub-tabs inside Файлы (Изменения / История)
  document.querySelectorAll('.sub-tab').forEach((btn) => {
    btn.onclick = () => {
      const target = btn.dataset.sub;
      document.querySelectorAll('.sub-tab').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.sub-pane').forEach((p) => {
        p.hidden = p.dataset.sub !== target;
      });
    };
  });

  $('autostartToggle')?.addEventListener('change', async (e) => {
    if (!invoke) return;
    const enabled = Boolean(e.target.checked);
    try {
      await invoke('set_autostart_enabled', { enabled });
      toast(enabled ? 'Автозапуск с Windows включён' : 'Автозапуск отключён');
    } catch (err) {
      e.target.checked = !enabled;
      toast(String(err));
    }
  });

  // --- Built-in Auto-Updater (native Rust curl + PowerShell self-replace) ---
  let localVersion = { version: '1.8.0', build: 11 };
  let availableUpdate = null;
  let updateCountdownTimer = null;

  async function checkForUpdates(manual = false) {
    try {
      const urls = [`${config.serverUrl}/app/version.json`, `${config.publicUrl}/app/version.json`].filter(Boolean);
      let manifest = null;
      if (invoke) {
        try {
          const raw = await invoke('fetch_update_manifest', { urls });
          if (raw) manifest = JSON.parse(raw);
        } catch {}
      }
      if (!manifest) {
        for (const u of urls) {
          try {
            const r = await fetch(`${u}?t=${Date.now()}`, { cache: 'no-store' });
            if (r.ok) { manifest = await r.json(); break; }
          } catch {}
        }
      }
      if (!manifest?.desktop) {
        if (manual) toast('Не удалось проверить обновления');
        return;
      }
      const remote = manifest.desktop;
      if (Number(remote.build) > Number(localVersion.build)) {
        availableUpdate = remote;
        $('updateTitle').textContent = `Доступна версия v${remote.version}`;
        $('updateNotes').textContent = remote.notes || 'Новые улучшения и исправления.';
        $('updateBanner').hidden = false;
        $('checkUpdateBtn').textContent = `↑ v${remote.version}`;
        const autoOn = localStorage.getItem('mcp_auto_update') !== '0';
        if (autoOn && !manual) {
          let left = 3;
          $('cancelUpdateBtn').hidden = false;
          $('updateTitle').textContent = `Обновление до v${remote.version} через ${left}с…`;
          clearInterval(updateCountdownTimer);
          updateCountdownTimer = setInterval(() => {
            left -= 1;
            if (left <= 0) {
              clearInterval(updateCountdownTimer);
              runDesktopUpdate();
            } else {
              $('updateTitle').textContent = `Обновление до v${remote.version} через ${left}с…`;
            }
          }, 1000);
        }
      } else if (manual) {
        toast(`У вас актуальная версия v${localVersion.version}`);
      }
    } catch {
      if (manual) toast('Ошибка проверки обновлений');
    }
  }

  async function runDesktopUpdate() {
    if (!availableUpdate || !invoke) return;
    clearInterval(updateCountdownTimer);
    $('installUpdateBtn').disabled = true;
    $('cancelUpdateBtn').hidden = true;
    $('updateTitle').textContent = `Загружаем v${availableUpdate.version}…`;
    try {
      const fallbackUrl = config.serverUrl ? `${config.serverUrl}/app/MCPStudioDesktop.exe` : null;
      await invoke('apply_desktop_update', {
        downloadUrl: availableUpdate.url,
        expectedSha256: availableUpdate.sha256,
        fallbackUrl,
      });
    } catch (err) {
      $('installUpdateBtn').disabled = false;
      $('updateTitle').textContent = 'Ошибка обновления';
      $('updateNotes').textContent = String(err);
      toast(String(err));
    }
  }

  $('checkUpdateBtn').onclick = () => checkForUpdates(true);
  $('installUpdateBtn').onclick = () => runDesktopUpdate();
  $('cancelUpdateBtn').onclick = () => {
    clearInterval(updateCountdownTimer);
    $('cancelUpdateBtn').hidden = true;
    if (availableUpdate) $('updateTitle').textContent = `Доступна версия v${availableUpdate.version}`;
  };

  (async () => {
    motionEngine = new window.MCPMotion.KineticMotionEngine($('motionCanvas'));
    renderPermMatrix('auto');
    try {
      if (invoke) {
        localVersion = await invoke('get_app_version');
        $('checkUpdateBtn').textContent = `v${localVersion.version}`;
        config = await invoke('load_local_config');
        renderRootDisplay(config.allowedRoot);

        try {
          const autoRow = $('autostartRow');
          const autoToggle = $('autostartToggle');
          if (autoRow && autoToggle) {
            autoRow.hidden = false;
            autoToggle.checked = Boolean(await invoke('get_autostart_enabled'));
          }
        } catch {}

        // Auto-start local MCP server if it isn't running yet
        let alive = false;
        const probeServer = async () => {
          try {
            const ctrl = new AbortController();
            const t = setTimeout(() => ctrl.abort(), 1400);
            const r = await fetch(`${config.serverUrl}/api/auth/me`, {
              headers: { Authorization: `Bearer ${config.apiKey}` },
              signal: ctrl.signal,
              cache: 'no-store',
            });
            clearTimeout(t);
            if (!r.ok) return false;
            const me = await r.json().catch(() => ({}));
            return Boolean(me.authenticated);
          } catch {
            return false;
          }
        };
        alive = await probeServer();
        if (!alive) {
          toast('Запускаем встроенный MCP-сервер…');
          try {
            await invoke('start_local_server');
            for (let i = 0; i < 10; i++) {
              await new Promise((r) => setTimeout(r, 400));
              if (await probeServer()) {
                alive = true;
                break;
              }
            }
          } catch (err) {
            toast(String(err));
          }
        }
      }
      connectSSELoop();
      setTimeout(() => checkForUpdates(false), 1800);
      setInterval(() => checkForUpdates(false), 30 * 60 * 1000);
    } catch (err) {
      setConnStatus(false, String(err));
      toast(String(err));
    }
  })();
})();
