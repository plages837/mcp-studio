(() => {
  const BASE = location.pathname.replace(/\/app(?:\/.*)?$/, '');
  const MODE_INDEX = { default: 0, auto: 1, turbo: 2 };
  const MODE_HINTS = {
    default: 'Каждое изменение файла и команда ждут вашего разрешения.',
    auto: 'Файлы правятся сразу; запуск тестов и сборки — с вашего разрешения.',
    turbo: 'Всё внутри выбранной папки выполняется сразу без лишних вопросов.',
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
  function humanTool(t) { return TOOL_LABELS[t] || t; }
  function splitPath(fullPath) {
    const norm = String(fullPath || '').replace(/\\/g, '/');
    const idx = norm.lastIndexOf('/');
    return idx === -1 ? { name: norm || '—', dir: '' } : { name: norm.slice(idx + 1), dir: norm.slice(0, idx) };
  }
  function folderBaseName(fullPath) {
    const clean = String(fullPath || '').replace(/[\\/]+$/, '');
    const parts = clean.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] || clean || 'Папка не выбрана';
  }
  function renderRootDisplay(p) {
    if ($('currentRootText')) $('currentRootText').textContent = p || '—';
    if ($('currentRootName')) $('currentRootName').textContent = folderBaseName(p);
  }
  const PERM_MATRIX = {
    default: {
      read: { dot: '', text: 'Авто' },
      edit: { dot: 'ask', text: 'По запросу' },
      cmd: { dot: 'ask', text: 'По запросу' },
    },
    auto: {
      read: { dot: '', text: 'Авто' },
      edit: { dot: '', text: 'Авто' },
      cmd: { dot: 'warn', text: 'Чтение — авто' },
    },
    turbo: {
      read: { dot: '', text: 'Авто' },
      edit: { dot: '', text: 'Авто' },
      cmd: { dot: '', text: 'Авто' },
    },
  };
  let remoteInfo = null;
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

  const $ = (id) => document.getElementById(id);

  let state = {
    mode: 'auto',
    allowedRoot: '',
    totals: { calls: 0, filesEdited: 0, linesAdded: 0, linesRemoved: 0 },
    fileStats: [],
    recentEvents: [],
    pendingApprovals: [],
    quickFolders: [],
  };
  let expandedFile = null;
  let activityFilter = 'all';
  let browseState = { current: '', parent: null, entries: [] };
  let sse = null;
  let motionEngine = null;
  let activeApprovalId = null;
  let approvalTimer = null;
  let deferredInstall = null;

  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.hidden = true; }, 2400);
  }

  async function api(path, options = {}) {
    const res = await fetch(`${BASE}${path}`, {
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      ...options,
    });
    if (res.status === 401 && path !== '/api/auth/login') {
      showLogin();
      throw new Error('Требуется вход');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  function showLogin() {
    if (sse) { sse.close(); sse = null; }
    $('appView').hidden = true;
    $('loginView').hidden = false;
  }

  function showApp() {
    $('loginView').hidden = true;
    $('appView').hidden = false;
    if (!motionEngine) {
      motionEngine = new window.MCPMotion.KineticMotionEngine($('motionCanvas'));
    } else {
      motionEngine.resize();
    }
    connectSSE();
    loadBrowse('');
    loadKeys();
    loadRemoteInfo();
  }

  function formatTime(iso) {
    try {
      return new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      return '';
    }
  }

  function setConnStatus(online) {
    const pill = $('connStatus');
    pill.classList.toggle('online', online);
    pill.classList.toggle('offline', !online);
    pill.querySelector('.conn-text').textContent = online ? 'В сети (Live)' : 'Переподключение…';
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

  async function copyText(text, label = 'Скопировано') {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast(label);
    } catch {
      prompt(label, text);
    }
  }

  function renderRemotePanel() {
    if (!remoteInfo) return;
    const cid = $('oauthClientIdText');
    const csec = $('oauthClientSecretText');
    const tbtn = $('toggleSecretBtn');
    const list = $('remoteUrlList');
    if (cid) cid.textContent = remoteInfo.oauthClientId || '—';
    if (csec) csec.textContent = secretRevealed ? (remoteInfo.oauthClientSecret || '—') : '••••••••••••••••••••';
    if (tbtn) tbtn.textContent = secretRevealed ? 'Скрыть' : 'Показать';
    if (!list) return;
    list.replaceChildren();
    const items = [
      { key: 'dynamic', tag: 'LIVE', desc: 'Следует за переключателем режима', url: remoteInfo.dynamicUrl },
      { key: 'turbo', tag: 'TURBO', desc: 'Всё автоматически без подтверждения', url: remoteInfo.modeUrls?.turbo },
      { key: 'auto', tag: 'AUTO', desc: 'Файлы авто, активные команды — запрос', url: remoteInfo.modeUrls?.auto },
      { key: 'default', tag: 'DEFAULT', desc: 'Правки и команды — по подтверждению', url: remoteInfo.modeUrls?.default },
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
      const desc = document.createElement('span');
      desc.className = 'remote-desc';
      desc.textContent = item.desc;
      head.append(tag, desc);
      const code = document.createElement('code');
      code.className = 'remote-url-code';
      code.textContent = item.url;
      left.append(head, code);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-ghost xs';
      btn.textContent = 'Копия';
      btn.onclick = () => copyText(item.url, `URL ${item.tag} скопирован`);
      row.append(left, btn);
      list.append(row);
    }
  }

  let tunnelState = { state: 'stopped', provider: 'quick', permanent: false, publicUrl: null, message: null, error: null, actionUrl: null, actionLabel: null, config: {} };
  let selectedTunnelProvider = null;

  function renderTunnelStatus(tunnel) {
    if (tunnel) tunnelState = { ...tunnelState, ...tunnel };
    const statusEl = $('tunnelStatus');
    const textEl = $('tunnelStatusText');
    const startBtn = $('startTunnelBtn');
    const stopBtn = $('stopTunnelBtn');
    const actionLink = $('tunnelActionLink');
    const linkBox = $('tunnelLinkBox');
    const urlText = $('tunnelUrlText');
    const permBadge = $('tunnelPermBadge');
    const st = tunnelState.state || 'stopped';
    const provider = tunnelState.provider || 'quick';
    const isPermanent = Boolean(tunnelState.permanent ?? provider !== 'quick');
    const base = (tunnelState.publicUrl || '').replace(/\/+$/, '');
    const isOnline = st === 'online' && Boolean(base) && !base.includes('127.0.0.1') && !base.includes('localhost');

    if (!selectedTunnelProvider) selectedTunnelProvider = provider;
    document.querySelectorAll('.tunnel-mode-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tprovider === selectedTunnelProvider);
    });
    if ($('tunnelCfgTailscale')) $('tunnelCfgTailscale').hidden = selectedTunnelProvider !== 'tailscale';
    if ($('tunnelCfgCustom')) $('tunnelCfgCustom').hidden = selectedTunnelProvider !== 'custom';
    if ($('tunnelCfgCloudflare')) $('tunnelCfgCloudflare').hidden = selectedTunnelProvider !== 'cloudflare-token';

    if (statusEl && textEl) {
      if (isOnline) {
        let host = base;
        try { host = new URL(base).host; } catch {}
        statusEl.className = 'tunnel-status online';
        textEl.textContent = isPermanent ? `Постоянная · ${host}` : `Временная · ${host}`;
      } else if (st === 'downloading' || st === 'starting') {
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
    if (actionLink) {
      actionLink.hidden = !tunnelState.actionUrl;
      if (tunnelState.actionUrl) {
        actionLink.href = tunnelState.actionUrl;
        actionLink.textContent = tunnelState.actionLabel || 'Открыть';
      }
    }
    if (startBtn) {
      const busy = st === 'downloading' || st === 'starting';
      startBtn.hidden = st === 'online' && selectedTunnelProvider === provider;
      startBtn.disabled = busy;
      startBtn.textContent = busy ? 'Запуск…' : 'Открыть порт';
    }
    if (stopBtn) {
      stopBtn.hidden = !(st === 'online' && provider !== 'custom') && st !== 'starting';
    }
    if (linkBox && urlText) {
      linkBox.hidden = !isOnline;
      urlText.textContent = isOnline ? `${base}/mcp/turbo` : '—';
    }
    if (permBadge) {
      permBadge.className = `perm-type-badge ${isPermanent ? 'perm' : 'temp'}`;
      permBadge.textContent = isPermanent ? 'Постоянная' : 'Временная';
    }
  }

  async function loadRemoteInfo() {
    try {
      remoteInfo = await api('/api/remote-info');
      if (remoteInfo.promptConfig) renderPromptConfigForm(remoteInfo.promptConfig);
      if (remoteInfo.tunnel) renderTunnelStatus(remoteInfo.tunnel);
      renderRemotePanel();
    } catch {}
  }

  function renderPromptConfigForm(cfg, force = false) {
    if (!cfg || (!force && promptDirty)) return;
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
  }

  function buildTaskPayload() {
    const task = ($('geminiInput')?.value || '').trim();
    if (!includePromptInTask) return task;
    const basePrompt = remoteInfo?.geminiPrompt || '';
    if (!task) return basePrompt;
    if (!basePrompt) return task;
    return `${basePrompt}\n\n---\nЗадача:\n${task}`;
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
      btn.onclick = () => applyNewRoot(qf.path);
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
      empty.textContent = 'Gemini ещё не редактировал файлы в этой сессии.';
      root.append(empty);
      return;
    }

    for (const file of list) {
      const card = document.createElement('div');
      card.className = 'file-card';

      const head = document.createElement('button');
      head.type = 'button';
      head.className = 'file-card-head';

      const left = document.createElement('div');
      left.style.minWidth = '0';
      const { name: baseName, dir } = splitPath(file.path);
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
      const addSpan = document.createElement('span');
      addSpan.className = 'add';
      addSpan.textContent = `+${file.linesAdded}`;
      const delSpan = document.createElement('span');
      delSpan.className = 'del';
      delSpan.textContent = `−${file.linesRemoved}`;
      right.append(addSpan, delSpan);

      head.append(left, right);
      head.onclick = () => {
        expandedFile = expandedFile === file.path ? null : file.path;
        renderFiles();
      };

      const total = Math.max(1, file.linesAdded + file.linesRemoved);
      const bar = document.createElement('div');
      bar.className = 'diff-bar';
      const bAdd = document.createElement('div');
      bAdd.className = 'diff-bar-add';
      bAdd.style.width = `${(file.linesAdded / total) * 100}%`;
      const bDel = document.createElement('div');
      bDel.className = 'diff-bar-del';
      bDel.style.width = `${(file.linesRemoved / total) * 100}%`;
      bar.append(bAdd, bDel);

      card.append(head, bar);

      if (expandedFile === file.path && Array.isArray(file.lastDiff) && file.lastDiff.length) {
        const preview = document.createElement('div');
        preview.className = 'diff-preview';
        for (const d of file.lastDiff) {
          const line = document.createElement('div');
          line.className = `diff-line ${d.type}`;
          const sign = d.type === 'add' ? '+' : d.type === 'del' ? '-' : ' ';
          line.textContent = `${sign} ${d.line}`;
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
      empty.textContent = 'События появятся здесь автоматически.';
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

      const body = document.createElement('div');
      body.style.minWidth = '0';
      const title = document.createElement('div');
      title.className = 'act-title';
      title.textContent = ev.status === 'denied' ? `${humanTool(ev.tool)} (отклонено)` : ev.status === 'error' ? `${humanTool(ev.tool)} (ошибка)` : humanTool(ev.tool);
      const sub = document.createElement('div');
      sub.className = 'act-sub';
      sub.textContent = ev.command || (ev.path ? splitPath(ev.path).name : '') || ev.note || '';
      body.append(title, sub);

      const right = document.createElement('div');
      right.className = 'act-right';
      if (cat === 'edit' && (ev.linesAdded || ev.linesRemoved)) {
        right.textContent = `+${ev.linesAdded || 0} −${ev.linesRemoved || 0}`;
        right.style.color = '#a7f3d0';
      } else {
        right.textContent = `${ev.durationMs}ms`;
      }
      const time = document.createElement('div');
      time.style.color = '#64748b';
      time.textContent = formatTime(ev.timestamp);
      right.append(time);

      row.append(icon, body, right);
      root.append(row);
    }
  }

  function renderFullState(snapshot) {
    state = snapshot;
    renderRootDisplay(state.allowedRoot);
    renderMode(state.mode);
    renderTotals();
    renderQuickFolders();
    renderFiles();
    renderActivity();
    if (state.promptConfig) renderPromptConfigForm(state.promptConfig);
    if (motionEngine) {
      motionEngine.seedFromEvents(state.recentEvents);
    }
    if (Array.isArray(state.pendingApprovals) && state.pendingApprovals.length > 0) {
      showApproval(state.pendingApprovals[0]);
    } else {
      hideApproval();
    }
  }

  function showApproval(item) {
    activeApprovalId = item.id;
    $('approvalTitle').textContent = item.summary || item.tool;
    $('approvalTarget').textContent = item.command || item.path || item.tool;
    const statsEl = $('approvalStats');
    if (item.estimatedAdded !== undefined || item.estimatedRemoved !== undefined) {
      statsEl.replaceChildren();
      const a = document.createElement('span');
      a.className = 'add';
      a.textContent = `+${item.estimatedAdded || 0} строк`;
      const d = document.createElement('span');
      d.className = 'del';
      d.textContent = `−${item.estimatedRemoved || 0} строк`;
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
    } catch (err) {
      toast(err.message);
    }
  }

  function connectSSE() {
    if (sse) sse.close();
    sse = new EventSource(`${BASE}/api/events`, { withCredentials: true });
    sse.onopen = () => setConnStatus(true);
    sse.onerror = () => setConnStatus(false);

    sse.addEventListener('state', (e) => {
      try {
        renderFullState(JSON.parse(e.data));
      } catch {}
    });

    sse.addEventListener('activity', (e) => {
      try {
        const { event, totals, fileStats } = JSON.parse(e.data);
        state.totals = totals;
        state.fileStats = fileStats;
        state.recentEvents = [event, ...(state.recentEvents || [])].slice(0, 80);
        renderTotals();
        renderFiles();
        renderActivity();
        const target = event.command || (event.path ? splitPath(event.path).name : '') || '';
        const delta = (event.linesAdded || event.linesRemoved)
          ? ` (+${event.linesAdded || 0} / −${event.linesRemoved || 0})`
          : '';
        $('motionTicker').textContent = `${humanTool(event.tool)}${target ? `: ${target}` : ''}${delta}`;
        if (motionEngine) motionEngine.triggerEvent(event);
      } catch {}
    });

    sse.addEventListener('approval_requested', (e) => {
      try {
        const info = JSON.parse(e.data);
        showApproval(info);
        if (navigator.vibrate) navigator.vibrate([40, 30, 40]);
      } catch {}
    });

    sse.addEventListener('approval_resolved', (e) => {
      try {
        const { id } = JSON.parse(e.data);
        if (activeApprovalId === id) hideApproval();
      } catch {}
    });

    sse.addEventListener('tunnel', (e) => {
      try {
        const data = JSON.parse(e.data);
        renderTunnelStatus(data);
        loadRemoteInfo();
      } catch {}
    });
  }

  async function loadBrowse(targetPath) {
    try {
      const data = await api(`/api/browse?path=${encodeURIComponent(targetPath || '')}`);
      browseState = data;
      $('browseCurrent').textContent = data.current || 'Выберите диск';
      $('browseUpBtn').disabled = data.parent === null;
      $('applyBrowseBtn').disabled = !data.current;

      const list = $('browseList');
      list.replaceChildren();
      if (!data.entries.length) {
        const empty = document.createElement('div');
        empty.className = 'muted tiny';
        empty.style.padding = '12px';
        empty.textContent = 'Подпапок нет — можно выбрать текущую.';
        list.append(empty);
        return;
      }
      for (const entry of data.entries) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'browse-item';
        btn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>';
        const span = document.createElement('span');
        span.textContent = entry.name;
        btn.append(span);
        btn.onclick = () => loadBrowse(entry.path);
        list.append(btn);
      }
    } catch (err) {
      toast(err.message);
    }
  }

  async function applyNewRoot(newPath) {
    try {
      const res = await api('/api/root', {
        method: 'POST',
        body: JSON.stringify({ path: newPath }),
      });
      renderRootDisplay(res.allowedRoot);
      toast('Рабочая папка обновлена');
    } catch (err) {
      toast(err.message);
    }
  }

  // Event bindings
  $('loginForm').onsubmit = async (e) => {
    e.preventDefault();
    const errEl = $('loginError');
    errEl.hidden = true;
    $('loginBtn').disabled = true;
    try {
      await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ apiKey: $('apiKeyInput').value.trim() }),
      });
      $('apiKeyInput').value = '';
      showApp();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    } finally {
      $('loginBtn').disabled = false;
    }
  };

  $('logoutBtn').onclick = async () => {
    await api('/api/auth/logout', { method: 'POST', body: '{}' }).catch(() => {});
    showLogin();
  };

  document.querySelectorAll('.mode-option').forEach((btn) => {
    btn.onclick = async () => {
      const mode = btn.dataset.mode;
      renderMode(mode);
      try {
        await api('/api/mode', { method: 'POST', body: JSON.stringify({ mode }) });
        toast(`Режим: ${mode.toUpperCase()}`);
      } catch (err) {
        toast(err.message);
      }
    };
  });

  $('clearBtn').onclick = async () => {
    if (!confirm('Сбросить историю вызовов и статистику правок?')) return;
    try {
      await api('/api/activity/clear', { method: 'POST', body: '{}' });
      toast('Статистика сброшена');
    } catch (err) {
      toast(err.message);
    }
  };

  $('browseUpBtn').onclick = () => {
    if (browseState.parent !== null) loadBrowse(browseState.parent);
  };
  $('applyBrowseBtn').onclick = () => {
    if (browseState.current) applyNewRoot(browseState.current);
  };
  $('nativePickBtn').onclick = async () => {
    toast('Открываем окно выбора папки на ПК…');
    try {
      const res = await api('/api/pick-folder-native', {
        method: 'POST',
        body: JSON.stringify({ apply: true }),
      });
      if (!res.cancelled && res.path) {
        $('currentRootText').textContent = res.path;
        toast('Папка выбрана');
      }
    } catch (err) {
      toast(err.message);
    }
  };

  $('approveBtn').onclick = () => decideApproval(true, false);
  $('approveSessionBtn')?.addEventListener('click', () => decideApproval(true, true));
  $('denyBtn').onclick = () => decideApproval(false, false);

  $('includePromptChip')?.addEventListener('click', () => {
    includePromptInTask = !includePromptInTask;
    $('includePromptChip').classList.toggle('active', includePromptInTask);
  });
  $('copyTaskBtn')?.addEventListener('click', () => {
    const payload = buildTaskPayload();
    if (!payload) return toast('Введите задачу для Gemini');
    copyText(payload, includePromptInTask ? 'Задача + промпт скопированы' : 'Задача скопирована');
  });
  $('openGeminiBtn')?.addEventListener('click', async () => {
    const payload = buildTaskPayload();
    if (payload) {
      await navigator.clipboard?.writeText(payload).catch(() => {});
      toast('Скопировано — открываем Gemini…');
    }
    window.open('https://gemini.google.com/app', '_blank', 'noopener');
  });
  $('geminiInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      $('openGeminiBtn')?.click();
    }
  });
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

  document.querySelectorAll('.filter-chip').forEach((chip) => {
    chip.onclick = () => {
      activityFilter = chip.dataset.filter;
      document.querySelectorAll('.filter-chip').forEach((c) => c.classList.toggle('active', c === chip));
      renderActivity();
    };
  });

  document.querySelectorAll('.sub-tab').forEach((btn) => {
    btn.onclick = () => {
      const target = btn.dataset.sub;
      document.querySelectorAll('.sub-tab').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.sub-pane').forEach((p) => {
        p.hidden = p.dataset.sub !== target;
      });
    };
  });

  document.querySelectorAll('[data-quick-task]').forEach((chip) => {
    chip.onclick = () => {
      const input = $('geminiInput');
      if (!input) return;
      input.value = chip.dataset.quickTask || '';
      input.focus();
    };
  });

  document.querySelectorAll('.nav-tab').forEach((tab) => {
    tab.onclick = () => {
      const target = tab.dataset.tab;
      document.querySelectorAll('.nav-tab').forEach((t) => t.classList.toggle('active', t === tab));
      document.querySelectorAll('.view-panel').forEach((panel) => {
        panel.classList.toggle('active', panel.dataset.view === target);
      });
      if (target === 'pulse' && motionEngine) {
        setTimeout(() => motionEngine.resize(), 40);
      }
    };
  });

  async function loadKeys() {
    const root = $('keysList');
    if (!root) return;
    try {
      const data = await api('/api/keys');
      root.replaceChildren();
      for (const k of data.keys || []) {
        const row = document.createElement('div');
        row.className = 'key-row';
        const meta = document.createElement('div');
        meta.className = 'key-meta';
        const name = document.createElement('div');
        name.className = 'key-name';
        const dot = document.createElement('span');
        dot.className = `status-dot ${k.status}`;
        name.append(dot, document.createTextNode(k.name));
        const sub = document.createElement('div');
        sub.className = 'key-sub';
        sub.textContent = `${k.prefix} · ${(k.scopes || []).join(',')} · ${k.useCount || 0} вызовов`;
        meta.append(name, sub);

        const actions = document.createElement('div');
        actions.className = 'key-actions';
        if (!k.builtin) {
          const rot = document.createElement('button');
          rot.type = 'button';
          rot.className = 'btn-ghost xs';
          rot.textContent = 'Ротация';
          rot.onclick = async () => {
            try {
              const r = await api(`/api/keys/${encodeURIComponent(k.id)}/rotate`, { method: 'POST', body: '{}' });
              await navigator.clipboard?.writeText(r.secret).catch(() => {});
              prompt('Новый секрет ключа (показывается 1 раз):', r.secret);
              loadKeys();
            } catch (err) { toast(err.message); }
          };
          const del = document.createElement('button');
          del.type = 'button';
          del.className = 'btn-danger';
          del.textContent = 'Отозвать';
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
    } catch (err) {
      toast(err.message);
    }
  }

  $('newKeyBtn')?.addEventListener('click', async () => {
    const name = prompt('Название нового ключа (например, Gemini CLI):', 'Gemini Client');
    if (!name) return;
    const isAdmin = confirm('Выдать полные права (mcp + admin)?\nОК = mcp + admin, Отмена = только mcp');
    try {
      const res = await api('/api/keys', {
        method: 'POST',
        body: JSON.stringify({ name, scopes: isAdmin ? ['mcp', 'admin'] : ['mcp'] }),
      });
      await navigator.clipboard?.writeText(res.secret).catch(() => {});
      prompt('Секрет нового ключа (скопируйте, он показывается 1 раз):', res.secret);
      loadKeys();
    } catch (err) { toast(err.message); }
  });

  $('pairCodeBtn')?.addEventListener('click', async () => {
    try {
      const res = await api('/api/keys/pair-code', {
        method: 'POST',
        body: JSON.stringify({ name: 'Android Phone' }),
      });
      $('pairCodeText').textContent = res.code;
      $('pairBox').hidden = false;
      toast('Код действует 5 минут');
    } catch (err) { toast(err.message); }
  });

  document.querySelectorAll('.tunnel-mode-btn').forEach((btn) => {
    btn.onclick = () => {
      selectedTunnelProvider = btn.dataset.tprovider;
      renderTunnelStatus();
    };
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
        await loadRemoteInfo();
        toast('Постоянная ссылка Tailscale готова!');
      } else if (res.tunnel?.actionUrl) {
        toast(res.tunnel.message || 'Откройте ссылку для входа');
        window.open(res.tunnel.actionUrl, '_blank', 'noopener');
      } else if (!res.ok) {
        toast(res.tunnel?.error || 'Не удалось настроить Tailscale');
      }
    } catch (err) {
      toast(String(err.message || err));
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Настроить автоматически'; }
    }
  });
  $('saveCustomUrlBtn')?.addEventListener('click', async () => {
    const customPublicUrl = ($('customUrlInput')?.value || '').trim();
    if (!customPublicUrl) return toast('Введите HTTPS-адрес');
    try {
      const res = await api('/api/tunnel/config', { method: 'POST', body: JSON.stringify({ provider: 'custom', customPublicUrl, startNow: true }) });
      selectedTunnelProvider = 'custom';
      if (res.tunnel) renderTunnelStatus(res.tunnel);
      await loadRemoteInfo();
      toast('Постоянная ссылка сохранена');
    } catch (err) { toast(String(err.message || err)); }
  });
  $('saveCfTunnelBtn')?.addEventListener('click', async () => {
    const cloudflarePublicUrl = ($('cfDomainInput')?.value || '').trim();
    const cloudflareToken = ($('cfTokenInput')?.value || '').trim();
    if (!cloudflarePublicUrl) return toast('Введите HTTPS-домен Cloudflare');
    const body = { provider: 'cloudflare-token', cloudflarePublicUrl, startNow: true };
    if (cloudflareToken) body.cloudflareToken = cloudflareToken;
    try {
      const res = await api('/api/tunnel/config', { method: 'POST', body: JSON.stringify(body) });
      selectedTunnelProvider = 'cloudflare-token';
      if ($('cfTokenInput')) $('cfTokenInput').value = '';
      if (res.tunnel) renderTunnelStatus(res.tunnel);
      await loadRemoteInfo();
      toast('Постоянный домен подключён');
    } catch (err) { toast(String(err.message || err)); }
  });
  $('refreshRemoteBtn')?.addEventListener('click', () => loadRemoteInfo());
  $('startTunnelBtn')?.addEventListener('click', async () => {
    const p = selectedTunnelProvider || tunnelState.provider || 'quick';
    try {
      renderTunnelStatus({ state: 'starting', provider: p, message: 'Открываем порт…', error: null });
      const res = await api('/api/tunnel/start', { method: 'POST', body: JSON.stringify({ provider: p }) });
      if (res.tunnel) renderTunnelStatus(res.tunnel);
      await loadRemoteInfo();
      toast(res.tunnel?.permanent ? 'Постоянная ссылка активна' : 'Публичная ссылка готова');
    } catch (err) {
      toast(String(err.message || err));
      loadRemoteInfo();
    }
  });
  $('stopTunnelBtn')?.addEventListener('click', async () => {
    try {
      const res = await api('/api/tunnel/stop', { method: 'POST', body: '{}' });
      if (res.tunnel) renderTunnelStatus(res.tunnel);
      await loadRemoteInfo();
      toast('Порт закрыт');
    } catch (err) { toast(String(err.message || err)); }
  });
  $('copyTunnelUrlBtn')?.addEventListener('click', () => {
    const url = tunnelState.publicUrl ? `${tunnelState.publicUrl.replace(/\/+$/, '')}/mcp/turbo` : '';
    copyText(url, 'Ссылка для Gemini скопирована');
  });
  $('copyClientIdBtn')?.addEventListener('click', () => copyText(remoteInfo?.oauthClientId, 'Client ID скопирован'));
  $('toggleSecretBtn')?.addEventListener('click', () => {
    secretRevealed = !secretRevealed;
    renderRemotePanel();
  });
  $('copySecretBtn')?.addEventListener('click', () => copyText(remoteInfo?.oauthClientSecret, 'Client Secret скопирован'));
  $('copyGeminiPromptBtn')?.addEventListener('click', () => copyText(remoteInfo?.geminiPrompt, 'Промпт с правами скопирован'));

  // PWA install prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e;
    $('installBtn').hidden = false;
  });
  $('installBtn').onclick = async () => {
    if (!deferredInstall) return;
    await deferredInstall.prompt();
    deferredInstall = null;
    $('installBtn').hidden = true;
  };
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // Bootstrap
  (async () => {
    try {
      const me = await api('/api/auth/me');
      if (me.authenticated) showApp();
      else showLogin();
    } catch {
      showLogin();
    }
  })();
})();
