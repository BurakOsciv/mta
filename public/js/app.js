(function () {
  const state = {
    user: null,
    setupRequired: false,
    view: 'dashboard',
    status: null,
    ws: null,
    wsReconnectTimer: null,
    resources: [],
    resCategories: [],
    resFilter: { search: '', category: 'all', mode: 'all' },
    filePath: '',
    editingFile: null,
    configTab: 'visual',
    activeEditor: null,
    refreshDebounce: null
  };

  const VIEW_TITLES = {
    dashboard: 'Dashboard',
    console: 'Server Console',
    resources: 'Resources Manager',
    files: 'File Manager',
    config: 'Config & ACL',
    backups: 'Backups',
    network: 'Network & Public Access',
    scheduler: 'Task Scheduler',
    settings: 'Panel Settings'
  };

  const ctx = { state, applyStatus, navigate };

  async function init() {
    UI.setUnauthorizedHandler(() => { closeWs(); showAuth(false); });
    wireStaticHandlers();
    try {
      const authStatus = await UI.api('/api/auth/status');
      if (authStatus.authenticated) {
        state.user = authStatus.user;
        enterApp();
      } else {
        showAuth(authStatus.setupRequired);
      }
    } catch (err) {
      UI.toast('Failed to reach server API: ' + err.message, 'error');
      showAuth(false);
    }
  }

  function showAuth(setupRequired) {
    state.setupRequired = Boolean(setupRequired);
    document.getElementById('app-shell').classList.add('hidden');
    document.getElementById('auth-screen').classList.remove('hidden');
    document.getElementById('auth-subtitle').textContent = state.setupRequired ? 'Create your administrator account' : 'Sign in to manage your server';
    document.getElementById('auth-confirm-group').classList.toggle('hidden', !state.setupRequired);
    document.getElementById('auth-hint').classList.toggle('hidden', !state.setupRequired);
    document.getElementById('auth-submit').textContent = state.setupRequired ? 'Create Admin & Enter' : 'Sign In';
    document.getElementById('auth-password-confirm').required = state.setupRequired;
    document.getElementById('auth-error').classList.add('hidden');
  }

  function enterApp() {
    document.getElementById('auth-screen').classList.add('hidden');
    document.getElementById('app-shell').classList.remove('hidden');
    const uname = (state.user && state.user.username) || 'admin';
    document.getElementById('user-display').textContent = uname;
    document.getElementById('user-avatar').textContent = uname.charAt(0).toUpperCase();
    connectWs();
    navigate('dashboard');
  }

  function wireStaticHandlers() {
    document.getElementById('auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('auth-error');
      errEl.classList.add('hidden');
      const username = document.getElementById('auth-username').value.trim();
      const password = document.getElementById('auth-password').value;
      if (state.setupRequired && password !== document.getElementById('auth-password-confirm').value) {
        errEl.textContent = 'Passwords do not match.';
        errEl.classList.remove('hidden');
        return;
      }
      const btn = document.getElementById('auth-submit');
      btn.disabled = true;
      try {
        const res = await UI.api(state.setupRequired ? '/api/auth/setup' : '/api/auth/login', { json: { username, password } });
        state.user = res.user;
        document.getElementById('auth-password').value = '';
        document.getElementById('auth-password-confirm').value = '';
        enterApp();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('logout-btn').onclick = async () => {
      await UI.api('/api/auth/logout', { method: 'POST' }).catch(() => {});
      closeWs();
      showAuth(false);
    };

    document.getElementById('sidebar-nav').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-view]');
      if (!btn) return;
      navigate(btn.dataset.view);
      closeMobileSidebar();
    });

    document.getElementById('mobile-menu-btn').onclick = () => {
      document.getElementById('sidebar').classList.add('open');
      document.getElementById('sidebar-backdrop').classList.remove('hidden');
    };
    document.getElementById('sidebar-backdrop').onclick = closeMobileSidebar;
    document.getElementById('btn-power-start').onclick = () => powerAction('start');
    document.getElementById('btn-power-restart').onclick = () => powerAction('restart');
    document.getElementById('btn-power-stop').onclick = () => powerAction('stop');
    document.getElementById('btn-power-kill').onclick = async () => {
      if (await UI.confirmDialog('Force Kill Server', 'Killing immediately may skip saving SQLite databases. Use only if Stop is stuck.', 'Force Kill', true)) powerAction('kill');
    };
  }

  function closeMobileSidebar() {
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('sidebar-backdrop').classList.add('hidden');
  }

  async function powerAction(action) {
    try {
      await UI.api(`/api/server/${action}`, { method: 'POST' });
      UI.toast(`Server ${action} triggered.`, 'success');
    } catch (err) { UI.toast(err.message, 'error'); }
  }

  async function sendCommand(command) {
    const clean = String(command || '').trim();
    if (!clean) return;
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify({ type: 'command', command: clean }));
    } else {
      try { await UI.api('/api/server/command', { json: { command: clean } }); } catch (err) { UI.toast(err.message, 'error'); }
    }
  }

  function closeWs() {
    clearTimeout(state.wsReconnectTimer);
    if (state.ws) { state.ws.onclose = null; state.ws.close(); state.ws = null; }
  }

  function connectWs() {
    closeWs();
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    state.ws = ws;
    updateWsBadge('connecting');
    ws.onopen = () => updateWsBadge('live');
    ws.onmessage = (evt) => {
      let msg;
      try { msg = JSON.parse(evt.data); } catch { return; }
      if (msg.type === 'init') {
        applyStatus(msg.status);
        ConsoleModule.setHistory(msg.consoleHistory || []);
        if (msg.playit) ConsoleModule.setPlayitLogs(msg.playit.logs || []);
        if (state.view === 'dashboard') updateDashboardLive();
      } else if (msg.type === 'console') {
        ConsoleModule.appendLine(msg.entry);
      } else if (msg.type === 'status' || msg.type === 'metrics') {
        applyStatus(msg.status);
        if (state.view === 'dashboard') updateDashboardLive();
        const pill = document.getElementById('playit-status-pill');
        if (pill && state.status && state.status.playit) {
          pill.textContent = state.status.playit.status;
          pill.className = `pill ${state.status.playit.status === 'running' ? 'pill-green' : 'pill-muted'}`;
        }
      } else if (msg.type === 'resourcesChanged' && state.view === 'resources') {
        clearTimeout(state.refreshDebounce);
        state.refreshDebounce = setTimeout(() => loadResourcesData(), 450);
      } else if (msg.type === 'playitLog') {
        ConsoleModule.appendPlayitLog(msg.entry);
      } else if (msg.type === 'error') {
        UI.toast(msg.message || 'Command failed.', 'error');
      }
    };
    ws.onclose = () => {
      updateWsBadge('offline');
      state.wsReconnectTimer = setTimeout(connectWs, 2500);
    };
  }

  function updateWsBadge(mode) {
    const badge = document.getElementById('ws-badge');
    badge.className = mode === 'live' ? 'pill pill-green' : mode === 'connecting' ? 'pill pill-amber' : 'pill pill-red';
    badge.textContent = mode === 'live' ? 'Live' : mode === 'connecting' ? 'Connecting...' : 'Reconnecting';
  }

  function applyStatus(st) {
    if (!st) return;
    const prevStatus = state.status ? state.status.status : null;
    state.status = st;
    const env = st.environment || {};
    document.getElementById('env-badge').textContent = env.isRailway ? 'RAILWAY' : env.isDocker ? 'DOCKER' : (env.platform || 'LOCAL').toUpperCase();
    document.getElementById('sidebar-status-dot').className = `status-dot dot-${st.status}`;
    document.getElementById('sidebar-server-name').textContent = (st.ports && st.ports.serverName) || 'MTA:SA Server';
    const pCount = st.query ? st.query.playerCount : 0;
    const maxP = (st.query && st.query.maxPlayers) || (st.ports && st.ports.maxPlayers) || 32;
    const label = st.status.replace('_', ' ');
    document.getElementById('sidebar-status-meta').textContent = `${label.charAt(0).toUpperCase() + label.slice(1)} • ${pCount}/${maxP} players`;
    const isUp = ['online', 'starting'].includes(st.status);
    const isBusy = ['stopping', 'installing'].includes(st.status);
    document.getElementById('btn-power-start').disabled = isUp || isBusy || !st.installed;
    document.getElementById('btn-power-restart').disabled = isBusy || !st.installed;
    document.getElementById('btn-power-stop').disabled = !isUp && st.status !== 'stopping';
    document.getElementById('btn-power-kill').classList.toggle('hidden', !['starting', 'stopping'].includes(st.status));
    if (prevStatus !== st.status && state.view === 'dashboard') renderDashboard();
  }

  async function navigate(view, opts = {}) {
    if (state.activeEditor && state.activeEditor.isDirty()) {
      if (!(await UI.confirmDialog('Unsaved Changes', 'Discard unsaved edits before leaving this page?', 'Discard', true))) return;
    }
    state.activeEditor = null;
    ConsoleModule.detach();
    ConsoleModule.detachPlayit();
    state.view = view;
    if (opts.filePath !== undefined) state.filePath = opts.filePath;
    state.editingFile = null;
    document.querySelectorAll('#sidebar-nav .nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    document.getElementById('page-title').textContent = VIEW_TITLES[view] || 'Dashboard';
    if (!state.status) { try { applyStatus(await UI.api('/api/status')); } catch {} }
    if (view === 'dashboard') renderDashboard();
    else if (view === 'console') renderConsole();
    else if (view === 'resources') renderResources();
    else if (view === 'files') renderFiles();
    else if (view === 'config') ExtraViews.renderConfig(ctx);
    else if (view === 'backups') ExtraViews.renderBackups();
    else if (view === 'network') ExtraViews.renderNetwork(ctx);
    else if (view === 'scheduler') ExtraViews.renderScheduler();
    else if (view === 'settings') ExtraViews.renderSettings();
  }

  function sparklineSvg(values, color) {
    const w = 260, h = 64;
    if (!values || values.length < 2) return `<svg class="sparkline-box" viewBox="0 0 ${w} ${h}"><line x1="0" y1="${h - 4}" x2="${w}" y2="${h - 4}" stroke="#22314d" stroke-width="1.5"/></svg>`;
    const cap = Math.max(100, ...values, 10);
    const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - 4 - ((Math.max(0, v) / cap) * (h - 10))).toFixed(1)}`);
    return `<svg class="sparkline-box" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polygon points="0,${h} ${pts.join(' ')} ${w},${h}" fill="${color}" fill-opacity="0.14"/><polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"/></svg>`;
  }

  function renderDashboard() {
    const root = document.getElementById('view-root');
    const st = state.status || { status: 'offline', ports: {}, publicAddress: {}, metrics: { history: [] }, environment: {} };
    const isRailway = st.environment && st.environment.isRailway;
    let bannerHtml = '';
    if (st.status === 'not_installed') {
      const isWin = st.environment && st.environment.platform === 'win32';
      bannerHtml = `<div class="alert alert-warn mb-16" style="justify-content:space-between;align-items:center;flex-wrap:wrap;"><div><strong>MTA:SA server binary (${UI.esc(st.executable || 'mta-server64')}) is not installed yet.</strong><div style="margin-top:3px;">${isWin ? 'On Windows, place MTA Server files inside data/mta/, or deploy on Docker/Railway where Linux x64 installs automatically.' : 'Click Install Server &amp; Resources to download official MTA:SA Linux x64 files.'}</div></div>${isWin ? '' : '<button class="btn btn-warning btn-sm" id="dash-install-btn">Install Server &amp; Resources</button>'}</div>`;
    } else if (isRailway) {
      bannerHtml = `<div class="alert alert-info mb-16" style="justify-content:space-between;align-items:center;flex-wrap:wrap;"><div><strong>Running on Railway:</strong> Railway supports TCP/HTTPS only (no inbound UDP). Open <strong>Network &amp; Public</strong> to attach a Playit.gg UDP tunnel or see 1-command VPS Docker setup.</div><button class="btn btn-primary btn-xs" id="dash-net-btn">Network Setup</button></div>`;
    }
    const h = (st.publicAddress && st.publicAddress.host) || '';
    const gp = (st.publicAddress && st.publicAddress.gamePort) || (st.ports && st.ports.gamePort) || 22003;
    const ipPort = h ? `${h}:${gp}` : `Set public IP/tunnel (${gp}/udp)`;
    const joinUrl = h ? `mtasa://${h}:${gp}` : '';
    root.innerHTML = `
      ${bannerHtml}
      <div class="grid grid-4 mb-16">
        <div class="stat-card"><span class="stat-label">Server Status</span><div id="dash-status" class="stat-value" style="text-transform:capitalize;">${UI.esc(st.status.replace('_', ' '))}</div><span id="dash-uptime" class="stat-meta">Uptime: ${UI.formatUptime(st.uptimeSec)}</span></div>
        <div class="stat-card"><span class="stat-label">Players Online</span><div id="dash-players" class="stat-value">0 / ${UI.esc((st.ports && st.ports.maxPlayers) || 32)}</div><span id="dash-gamemode" class="stat-meta">ASE Query waiting...</span></div>
        <div class="stat-card"><span class="stat-label">CPU Usage</span><div id="dash-cpu" class="stat-value">0.0%</div><span class="stat-meta">MTA process utilization</span></div>
        <div class="stat-card"><span class="stat-label">Memory (RAM)</span><div id="dash-ram" class="stat-value">0 B</div><span id="dash-ram-total" class="stat-meta">Host total: ${UI.formatBytes(st.metrics ? st.metrics.ramTotalBytes : 0)}</span></div>
      </div>
      <div class="card mb-16">
        <div class="card-header" style="margin-bottom:10px;"><div><div class="card-title">Server Address</div><div class="card-sub">Quick Connect address for players</div></div><div style="display:flex;gap:6px;flex-wrap:wrap;"><span class="pill pill-blue">Game UDP: ${UI.esc(st.ports ? st.ports.gamePort : 22003)}</span><span class="pill pill-muted">ASE UDP: ${UI.esc(st.ports ? st.ports.asePort : 22126)}</span><span class="pill pill-muted">HTTP TCP: ${UI.esc(st.ports ? st.ports.httpPort : 22005)}</span></div></div>
        <div class="grid grid-2">
          <div class="connect-box"><span>${UI.esc(ipPort)}</span><button class="btn btn-ghost btn-xs" id="copy-ip-btn" ${h ? '' : 'disabled'}>Copy IP</button></div>
          <div class="connect-box"><span>${UI.esc(joinUrl || 'mtasa://your-ip-or-tunnel:22003')}</span><button class="btn btn-primary btn-xs" id="copy-url-btn" ${joinUrl ? '' : 'disabled'}>Copy Join URL</button></div>
        </div>
      </div>
      <div class="grid grid-sidebar mb-16">
        <div>${ConsoleModule.buildConsoleWidget({ compact: true, sendFn: sendCommand })}</div>
        <div class="grid" style="gap:16px;align-content:start;">
          <div class="card"><div class="card-header" style="margin-bottom:6px;"><span class="card-title">CPU Trend</span><span id="dash-cpu-small" class="text-muted mono" style="font-size:12px;">0%</span></div><div id="chart-cpu"></div></div>
          <div class="card"><div class="card-header" style="margin-bottom:6px;"><span class="card-title">RAM Trend</span><span id="dash-ram-small" class="text-muted mono" style="font-size:12px;">0%</span></div><div id="chart-ram"></div></div>
        </div>
      </div>
      <div class="card"><div class="card-header"><span class="card-title">Online Players</span><span class="text-muted" style="font-size:12px;">Live UDP ASE query</span></div><div id="dash-players-table"></div></div>
    `;
    ConsoleModule.wireConsoleWidget(root, sendCommand, () => UI.api('/api/console/clear', { method: 'POST' }));
    const instBtn = root.querySelector('#dash-install-btn');
    if (instBtn) instBtn.onclick = async () => { try { await UI.api('/api/server/install', { json: { mode: 'all' } }); UI.toast('Installer started!', 'info'); navigate('console'); } catch (err) { UI.toast(err.message, 'error'); } };
    const netBtn = root.querySelector('#dash-net-btn');
    if (netBtn) netBtn.onclick = () => navigate('network');
    root.querySelector('#copy-ip-btn').onclick = () => UI.copyText(ipPort);
    root.querySelector('#copy-url-btn').onclick = () => UI.copyText(joinUrl);
    updateDashboardLive();
  }

  function updateDashboardLive() {
    const st = state.status;
    const el = (id) => document.getElementById(id);
    if (!st || !el('dash-status')) return;
    el('dash-status').textContent = st.status.replace('_', ' ');
    el('dash-uptime').textContent = `Uptime: ${UI.formatUptime(st.uptimeSec)}`;
    const q = st.query;
    el('dash-players').textContent = `${q ? q.playerCount : 0} / ${(q && q.maxPlayers) || (st.ports && st.ports.maxPlayers) || 32}`;
    el('dash-gamemode').textContent = q ? `${q.gameType || 'MTA'} • ${q.mapName || 'San Andreas'} (${q.latencyMs || 0}ms)` : (st.status === 'online' ? 'ASE query disabled or warming up' : 'Server offline');
    const m = st.metrics || { cpuPercent: 0, ramUsedBytes: 0, ramTotalBytes: 0, history: [] };
    el('dash-cpu').textContent = `${Number(m.cpuPercent || 0).toFixed(1)}%`;
    el('dash-ram').textContent = UI.formatBytes(m.ramUsedBytes || 0);
    el('dash-ram-total').textContent = `Host total: ${UI.formatBytes(m.ramTotalBytes || 0)}`;
    el('chart-cpu').innerHTML = sparklineSvg((m.history || []).map((x) => x.cpu), '#38bdf8');
    el('chart-ram').innerHTML = sparklineSvg((m.history || []).map((x) => x.ramPct), '#10b981');
    el('dash-cpu-small').textContent = `${Number(m.cpuPercent || 0).toFixed(1)}%`;
    el('dash-ram-small').textContent = `${m.ramTotalBytes > 0 ? ((m.ramUsedBytes / m.ramTotalBytes) * 100).toFixed(1) : '0.0'}%`;
    const tbl = el('dash-players-table');
    if (q && q.players && q.players.length) {
      tbl.innerHTML = `<div class="table-wrap"><table><thead><tr><th>Player</th><th>Team</th><th>Score</th><th>Ping</th><th>Actions</th></tr></thead><tbody>${q.players.map((p) => `<tr><td><strong>${UI.esc(p.name)}</strong></td><td class="text-muted">${UI.esc(p.team || '—')}</td><td class="mono">${UI.esc(p.score || '0')}</td><td class="mono">${UI.esc(p.ping || '—')} ms</td><td class="actions-cell"><button class="btn btn-warning btn-xs" data-kick="${UI.esc(p.name)}">Kick</button><button class="btn btn-danger btn-xs" data-ban="${UI.esc(p.name)}">Ban</button></td></tr>`).join('')}</tbody></table></div>`;
      tbl.querySelectorAll('[data-kick]').forEach((b) => b.onclick = async () => { const r = await UI.promptDialog('Kick Player', `Reason for ${b.dataset.kick}`, 'Kicked by admin'); if (r !== null) sendCommand(`kick ${b.dataset.kick} ${r}`); });
      tbl.querySelectorAll('[data-ban]').forEach((b) => b.onclick = async () => { const r = await UI.promptDialog('Ban Player', `Reason for ${b.dataset.ban}`, 'Banned by admin'); if (r !== null) sendCommand(`ban ${b.dataset.ban} ${r}`); });
    } else {
      tbl.innerHTML = `<div class="text-muted" style="padding:8px 0;">${st.status === 'online' ? 'No players online right now.' : 'Start the server to see live online players.'}</div>`;
    }
  }

  function renderConsole() {
    const root = document.getElementById('view-root');
    root.innerHTML = ConsoleModule.buildConsoleWidget({ compact: false, sendFn: sendCommand });
    const out = root.querySelector('#console-output');
    if (out) out.style.height = 'calc(100vh - 215px)';
    ConsoleModule.wireConsoleWidget(root, sendCommand, () => UI.api('/api/console/clear', { method: 'POST' }));
  }

  async function renderResources() {
    const root = document.getElementById('view-root');
    root.innerHTML = `
      <div class="card mb-16"><div class="toolbar-row" style="margin-bottom:0;"><div style="display:flex;gap:8px;flex-wrap:wrap;"><button class="btn btn-primary btn-sm" id="res-upload-btn">+ Upload Resource (.zip)</button><button class="btn btn-ghost btn-sm" id="res-create-btn">+ New Resource</button><button class="btn btn-outline btn-sm" id="res-refresh-btn">Refresh</button><button class="btn btn-outline btn-sm" id="res-refreshall-btn">Refresh All</button><button class="btn btn-outline btn-sm" id="res-sync-btn">Sync States</button></div><div style="display:flex;gap:8px;flex-wrap:wrap;"><input id="res-search" type="text" placeholder="Search resources..." style="width:190px;"><select id="res-cat" style="width:145px;"><option value="all">All Categories</option></select><select id="res-mode" style="width:135px;"><option value="all">All States</option><option value="running">Running</option><option value="autostart">Auto-Start ON</option><option value="stopped">Stopped</option></select></div></div></div>
      <div id="res-summary" class="text-muted mb-12" style="font-size:12.5px;">Loading resources...</div>
      <div class="card" style="padding:0;overflow:hidden;"><div id="res-table-root" class="table-wrap"></div></div>
    `;
    root.querySelector('#res-upload-btn').onclick = openUploadResourceModal;
    root.querySelector('#res-create-btn').onclick = openCreateResourceModal;
    root.querySelector('#res-refresh-btn').onclick = () => runResGlobal('refresh');
    root.querySelector('#res-refreshall-btn').onclick = () => runResGlobal('refreshall');
    root.querySelector('#res-sync-btn').onclick = async () => { await runResGlobal('list'); setTimeout(loadResourcesData, 800); };
    root.querySelector('#res-search').value = state.resFilter.search;
    root.querySelector('#res-search').addEventListener('input', (e) => { state.resFilter.search = e.target.value; renderResourcesTable(); });
    root.querySelector('#res-cat').addEventListener('change', (e) => { state.resFilter.category = e.target.value; renderResourcesTable(); });
    root.querySelector('#res-mode').value = state.resFilter.mode;
    root.querySelector('#res-mode').addEventListener('change', (e) => { state.resFilter.mode = e.target.value; renderResourcesTable(); });
    await loadResourcesData();
  }

  async function runResGlobal(action) {
    try { await UI.api('/api/resources/action', { json: { action } }); UI.toast(`Sent '${action}' to server.`, 'success'); setTimeout(loadResourcesData, 700); } catch (err) { UI.toast(err.message, 'error'); }
  }

  async function loadResourcesData() {
    try {
      const data = await UI.api('/api/resources');
      state.resources = data.resources || [];
      state.resCategories = data.categories || [];
      ConsoleModule.setResourceNames(state.resources.map((r) => r.name));
      const catSel = document.getElementById('res-cat');
      if (catSel) {
        catSel.innerHTML = `<option value="all">All Categories</option>` + state.resCategories.map((c) => `<option value="${UI.esc(c)}">${UI.esc(c)}</option>`).join('');
        catSel.value = state.resCategories.includes(state.resFilter.category) ? state.resFilter.category : 'all';
      }
      renderResourcesTable();
    } catch (err) { UI.toast(err.message, 'error'); }
  }

  function renderResourcesTable() {
    const summary = document.getElementById('res-summary');
    const root = document.getElementById('res-table-root');
    if (!root) return;
    const f = state.resFilter;
    const list = state.resources.filter((r) => {
      if (f.category !== 'all' && r.category !== f.category) return false;
      if (f.mode === 'running' && r.state !== 'running') return false;
      if (f.mode === 'stopped' && r.state === 'running') return false;
      if (f.mode === 'autostart' && !r.autoStart) return false;
      if (f.search && !`${r.name} ${r.category} ${(r.meta && r.meta.author) || ''} ${(r.meta && r.meta.type) || ''}`.toLowerCase().includes(f.search.toLowerCase())) return false;
      return true;
    });
    summary.textContent = `Showing ${list.length} of ${state.resources.length} resources • ${state.resources.filter((r) => r.state === 'running').length} running • ${state.resources.filter((r) => r.autoStart).length} auto-start enabled`;
    if (!list.length) {
      const canInstall = state.status && state.status.environment && state.status.environment.platform !== 'win32';
      root.innerHTML = `<div style="padding:32px;text-align:center;"><p class="text-muted mb-12">No resources found.</p>${state.resources.length === 0 && canInstall ? '<button class="btn btn-primary btn-sm" id="empty-install-res">Download Official Default Resources</button>' : ''}</div>`;
      const b = root.querySelector('#empty-install-res');
      if (b) b.onclick = async () => { try { await UI.api('/api/server/install', { json: { mode: 'resources' } }); UI.toast('Downloading default resources...', 'info'); navigate('console'); } catch (err) { UI.toast(err.message, 'error'); } };
      return;
    }
    const bc = (s) => s === 'running' ? 'pill-green' : s === 'failed' ? 'pill-red' : s === 'offline' ? 'pill-muted' : 'pill-amber';
    root.innerHTML = `<table><thead><tr><th>Resource</th><th>Category</th><th>Type</th><th>Size</th><th>Auto-Start</th><th>State</th><th>Actions</th></tr></thead><tbody>${list.map((r) => `<tr><td><div style="font-weight:600;">${UI.esc(r.name)} <span class="pill pill-muted" style="font-size:10px;padding:1px 6px;">${UI.esc(r.format)}</span></div><div class="text-dim" style="font-size:11.5px;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${UI.esc((r.meta && (r.meta.description || r.meta.author)) || r.relPath)}</div></td><td class="mono text-muted" style="font-size:12px;">${UI.esc(r.category)}</td><td><span class="pill pill-blue">${UI.esc((r.meta && r.meta.type) || 'misc')}</span></td><td class="mono text-muted">${UI.formatBytes(r.size)}</td><td><label class="switch"><input type="checkbox" data-auto="${UI.esc(r.name)}" ${r.autoStart ? 'checked' : ''}><span class="slider"></span></label></td><td><span class="pill ${bc(r.state)}">${UI.esc(r.state)}</span></td><td><div class="actions-cell"><button class="btn btn-success btn-xs" data-ract="start" data-rname="${UI.esc(r.name)}">Start</button><button class="btn btn-danger btn-xs" data-ract="stop" data-rname="${UI.esc(r.name)}">Stop</button><button class="btn btn-warning btn-xs" data-ract="restart" data-rname="${UI.esc(r.name)}">Restart</button>${r.format === 'folder' ? `<button class="btn btn-ghost btn-xs" data-ropen="${UI.esc(r.mtaRelPath)}">Files</button>` : ''}<a class="btn btn-outline btn-xs" href="/api/resources/download?path=${encodeURIComponent(r.relPath)}" style="text-decoration:none;">ZIP</a><button class="btn btn-outline btn-xs" data-rdel="${UI.esc(r.relPath)}" data-rname="${UI.esc(r.name)}">✕</button></div></td></tr>`).join('')}</tbody></table>`;
    root.querySelectorAll('[data-ract]').forEach((b) => b.onclick = async () => { try { await UI.api('/api/resources/action', { json: { name: b.dataset.rname, action: b.dataset.ract } }); UI.toast(`${b.dataset.ract} ${b.dataset.rname}`, 'success'); setTimeout(loadResourcesData, 600); } catch (err) { UI.toast(err.message, 'error'); } });
    root.querySelectorAll('[data-auto]').forEach((chk) => chk.onchange = async () => { try { await UI.api('/api/resources/autostart', { json: { name: chk.dataset.auto, enabled: chk.checked } }); UI.toast(`Updated auto-start for ${chk.dataset.auto}`, 'success'); } catch (err) { chk.checked = !chk.checked; UI.toast(err.message, 'error'); } });
    root.querySelectorAll('[data-ropen]').forEach((b) => b.onclick = () => navigate('files', { filePath: b.dataset.ropen }));
    root.querySelectorAll('[data-rdel]').forEach((b) => b.onclick = async () => { if (!(await UI.confirmDialog('Delete Resource', `Permanently delete "${b.dataset.rname}"?`, 'Delete', true))) return; try { await UI.api(`/api/resources?path=${encodeURIComponent(b.dataset.rdel)}`, { method: 'DELETE' }); loadResourcesData(); } catch (err) { UI.toast(err.message, 'error'); } });
  }

  function openUploadResourceModal() {
    const cats = state.resCategories.filter((c) => c !== 'root');
    UI.openModal({
      title: 'Upload MTA:SA Resource (.zip)',
      bodyHtml: `<div class="dropzone mb-12" id="rz-drop"><strong>Click or drag .zip resource file(s) here</strong><div class="text-dim" style="font-size:12px;margin-top:4px;">Up to 10 archives, max 100 MB each</div><input type="file" id="rz-input" accept=".zip" multiple class="hidden"></div><div id="rz-list" class="text-muted mb-12" style="font-size:12px;"></div><div class="form-group"><label>Target Category (optional)</label><input id="rz-cat" type="text" list="rz-cl" placeholder="[gameplay] or [custom]"><datalist id="rz-cl">${cats.map((c) => `<option value="${UI.esc(c)}"></option>`).join('')}</datalist></div><div class="switch-row"><span>Extract ZIP automatically</span><label class="switch"><input type="checkbox" id="rz-extract" checked><span class="slider"></span></label></div><div class="switch-row"><span>Run 'refresh' after upload</span><label class="switch"><input type="checkbox" id="rz-refresh" checked><span class="slider"></span></label></div>`,
      footerHtml: `<button class="btn btn-ghost btn-sm" id="rz-cancel">Cancel</button><button class="btn btn-primary btn-sm" id="rz-submit" disabled>Upload</button>`,
      onMount: (el) => {
        let files = [];
        const drop = el.querySelector('#rz-drop'), inp = el.querySelector('#rz-input'), submit = el.querySelector('#rz-submit');
        const setFiles = (fl) => { files = Array.from(fl || []).filter((f) => f.name.toLowerCase().endsWith('.zip')); el.querySelector('#rz-list').textContent = files.map((f) => `${f.name} (${UI.formatBytes(f.size)})`).join(', '); submit.disabled = !files.length; };
        drop.onclick = () => inp.click(); inp.onchange = () => setFiles(inp.files);
        drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('dragover'); }; drop.ondragleave = () => drop.classList.remove('dragover');
        drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('dragover'); setFiles(e.dataTransfer.files); };
        el.querySelector('#rz-cancel').onclick = UI.closeModal;
        submit.onclick = async () => {
          submit.disabled = true; submit.textContent = 'Uploading...';
          const fd = new FormData(); files.forEach((f) => fd.append('files', f));
          fd.append('category', el.querySelector('#rz-cat').value.trim());
          fd.append('extract', String(el.querySelector('#rz-extract').checked));
          fd.append('refresh', String(el.querySelector('#rz-refresh').checked));
          try { const r = await UI.api('/api/resources/upload', { method: 'POST', body: fd }); UI.closeModal(); UI.toast(`Uploaded ${r.uploaded.length} resource(s)!`, 'success'); loadResourcesData(); } catch (err) { UI.toast(err.message, 'error'); submit.disabled = false; submit.textContent = 'Upload'; }
        };
      }
    });
  }

  function openCreateResourceModal() {
    UI.openModal({
      title: 'Create New MTA Resource',
      bodyHtml: `<div class="form-row"><div class="form-group"><label>Resource Name</label><input id="cr-name" type="text" placeholder="my_script"></div><div class="form-group"><label>Category (optional)</label><input id="cr-cat" type="text" placeholder="[custom]"></div></div><div class="form-row-3"><div class="form-group"><label>Type</label><select id="cr-type"><option value="script">script</option><option value="gamemode">gamemode</option><option value="map">map</option><option value="misc">misc</option></select></div><div class="form-group"><label>Author</label><input id="cr-author" type="text" value="Admin"></div><div class="form-group"><label>Version</label><input id="cr-ver" type="text" value="1.0.0"></div></div><div class="form-group"><label>Description</label><input id="cr-desc" type="text" placeholder="Custom MTA:SA resource"></div><div class="switch-row"><span>Include client.lua</span><label class="switch"><input id="cr-client" type="checkbox" checked><span class="slider"></span></label></div><div class="switch-row"><span>Include shared.lua</span><label class="switch"><input id="cr-shared" type="checkbox"><span class="slider"></span></label></div><div class="switch-row"><span>Run 'refresh' if running</span><label class="switch"><input id="cr-refresh" type="checkbox" checked><span class="slider"></span></label></div>`,
      footerHtml: `<button class="btn btn-ghost btn-sm" id="cr-cancel">Cancel</button><button class="btn btn-primary btn-sm" id="cr-ok">Create Resource</button>`,
      onMount: (el) => {
        el.querySelector('#cr-cancel').onclick = UI.closeModal;
        el.querySelector('#cr-ok').onclick = async () => {
          try {
            const res = await UI.api('/api/resources/create', { json: { name: el.querySelector('#cr-name').value.trim(), category: el.querySelector('#cr-cat').value.trim(), type: el.querySelector('#cr-type').value, author: el.querySelector('#cr-author').value.trim(), version: el.querySelector('#cr-ver').value.trim(), description: el.querySelector('#cr-desc').value.trim(), includeClient: el.querySelector('#cr-client').checked, includeShared: el.querySelector('#cr-shared').checked, refresh: el.querySelector('#cr-refresh').checked } });
            UI.closeModal(); UI.toast(`Created ${res.resource.name}!`, 'success'); loadResourcesData();
          } catch (err) { UI.toast(err.message, 'error'); }
        };
      }
    });
  }

  async function renderFiles() {
    const root = document.getElementById('view-root');
    if (state.editingFile) { await openFileEditor(state.editingFile); return; }
    root.innerHTML = `
      <div class="card mb-12"><div class="toolbar-row" style="margin-bottom:10px;"><div id="fm-breadcrumbs" class="breadcrumbs"></div><div style="display:flex;gap:6px;flex-wrap:wrap;"><button class="btn btn-outline btn-xs" data-jump="mods/deathmatch/mtaserver.conf" data-jf="1">mtaserver.conf</button><button class="btn btn-outline btn-xs" data-jump="mods/deathmatch/acl.xml" data-jf="1">acl.xml</button><button class="btn btn-outline btn-xs" data-jump="mods/deathmatch/logs/server.log" data-jf="1">server.log</button><button class="btn btn-outline btn-xs" data-jump="mods/deathmatch/resources">resources/</button></div></div><div style="display:flex;gap:8px;flex-wrap:wrap;"><button class="btn btn-primary btn-sm" id="fm-newfile">+ New File</button><button class="btn btn-ghost btn-sm" id="fm-newdir">+ New Folder</button><button class="btn btn-ghost btn-sm" id="fm-upload">Upload Files</button><button class="btn btn-outline btn-sm" id="fm-refresh">Refresh</button><input type="file" id="fm-upinp" multiple class="hidden"></div></div>
      <div class="card" style="padding:0;overflow:hidden;" id="fm-drop"><div id="fm-table" class="table-wrap"></div></div>
    `;
    root.querySelectorAll('[data-jump]').forEach((b) => b.onclick = () => b.dataset.jf ? openFileEditor(b.dataset.jump) : (state.filePath = b.dataset.jump, loadFilesList()));
    root.querySelector('#fm-refresh').onclick = loadFilesList;
    root.querySelector('#fm-newfile').onclick = async () => { const n = await UI.promptDialog('New File', 'Filename', '', 'script.lua'); if (!n) return; const p = state.filePath ? `${state.filePath}/${n.trim()}` : n.trim(); try { await UI.api('/api/files/write', { method: 'PUT', json: { path: p, content: '' } }); openFileEditor(p); } catch (err) { UI.toast(err.message, 'error'); } };
    root.querySelector('#fm-newdir').onclick = async () => { const n = await UI.promptDialog('New Folder', 'Folder name', '', 'my-folder'); if (!n) return; const p = state.filePath ? `${state.filePath}/${n.trim()}` : n.trim(); try { await UI.api('/api/files/folder', { json: { path: p } }); loadFilesList(); } catch (err) { UI.toast(err.message, 'error'); } };
    const inp = root.querySelector('#fm-upinp');
    root.querySelector('#fm-upload').onclick = () => inp.click();
    const doUp = async (fl) => { if (!fl || !fl.length) return; const fd = new FormData(); fd.append('dir', state.filePath); Array.from(fl).forEach((f) => fd.append('files', f)); try { const r = await UI.api('/api/files/upload', { method: 'POST', body: fd }); UI.toast(`Uploaded ${r.uploaded.length} file(s).`, 'success'); loadFilesList(); } catch (err) { UI.toast(err.message, 'error'); } };
    inp.onchange = () => { doUp(inp.files); inp.value = ''; };
    const dz = root.querySelector('#fm-drop');
    dz.ondragover = (e) => { e.preventDefault(); dz.style.borderColor = '#38bdf8'; };
    dz.ondragleave = () => { dz.style.borderColor = ''; };
    dz.ondrop = (e) => { e.preventDefault(); dz.style.borderColor = ''; doUp(e.dataTransfer.files); };
    await loadFilesList();
  }

  async function loadFilesList() {
    const tableRoot = document.getElementById('fm-table'), crumbs = document.getElementById('fm-breadcrumbs');
    if (!tableRoot) return;
    try {
      const data = await UI.api(`/api/files/list?path=${encodeURIComponent(state.filePath)}`);
      state.filePath = data.currentPath || '';
      const parts = state.filePath ? state.filePath.split('/') : [];
      crumbs.innerHTML = `<button class="crumb ${parts.length ? '' : 'active'}" data-crumb="">mta</button>` + parts.map((p, i) => `<span class="text-dim">/</span><button class="crumb ${i === parts.length - 1 ? 'active' : ''}" data-crumb="${UI.esc(parts.slice(0, i + 1).join('/'))}">${UI.esc(p)}</button>`).join('');
      crumbs.querySelectorAll('[data-crumb]').forEach((b) => b.onclick = () => { state.filePath = b.dataset.crumb; loadFilesList(); });
      const entries = data.entries || [];
      if (!entries.length) { tableRoot.innerHTML = `<div class="text-muted" style="padding:28px;text-align:center;">Empty directory. Drop files here to upload.</div>`; return; }
      tableRoot.innerHTML = `<table><thead><tr><th>Name</th><th>Size</th><th>Modified</th><th>Actions</th></tr></thead><tbody>${entries.map((e) => `<tr><td><button class="file-item-btn" data-open="${UI.esc(e.relPath)}" data-dir="${e.isDir ? '1' : '0'}" data-edit="${e.editable ? '1' : '0'}"><span>${e.isDir ? '📁' : e.isZip ? '📦' : '📄'}</span><span class="mono">${UI.esc(e.name)}</span></button></td><td class="mono text-muted">${e.isDir ? '—' : UI.formatBytes(e.size)}</td><td class="text-muted" style="font-size:12px;">${UI.formatDate(e.modifiedAt)}</td><td><div class="actions-cell">${e.editable ? `<button class="btn btn-primary btn-xs" data-fedit="${UI.esc(e.relPath)}">Edit</button>` : ''}${e.isZip ? `<button class="btn btn-warning btn-xs" data-fext="${UI.esc(e.relPath)}">Extract</button>` : ''}${e.isDir ? `<button class="btn btn-outline btn-xs" data-fzip="${UI.esc(e.relPath)}">ZIP</button>` : `<a class="btn btn-outline btn-xs" href="/api/files/download?path=${encodeURIComponent(e.relPath)}" style="text-decoration:none;">Download</a>`}<button class="btn btn-ghost btn-xs" data-fren="${UI.esc(e.relPath)}" data-fname="${UI.esc(e.name)}">Rename</button><button class="btn btn-outline btn-xs" data-fdel="${UI.esc(e.relPath)}" data-fname="${UI.esc(e.name)}">✕</button></div></td></tr>`).join('')}</tbody></table>`;
      tableRoot.querySelectorAll('[data-open]').forEach((b) => b.onclick = () => b.dataset.dir === '1' ? (state.filePath = b.dataset.open, loadFilesList()) : (b.dataset.edit === '1' && openFileEditor(b.dataset.open)));
      tableRoot.querySelectorAll('[data-fedit]').forEach((b) => b.onclick = () => openFileEditor(b.dataset.fedit));
      tableRoot.querySelectorAll('[data-fext]').forEach((b) => b.onclick = async () => { try { const r = await UI.api('/api/files/extract', { json: { path: b.dataset.fext } }); UI.toast(`Extracted ${r.extractedCount} file(s).`, 'success'); loadFilesList(); } catch (err) { UI.toast(err.message, 'error'); } });
      tableRoot.querySelectorAll('[data-fzip]').forEach((b) => b.onclick = async () => { try { const r = await UI.api('/api/files/compress', { json: { path: b.dataset.fzip } }); UI.toast(`Created ${r.relPath}`, 'success'); loadFilesList(); } catch (err) { UI.toast(err.message, 'error'); } });
      tableRoot.querySelectorAll('[data-fren]').forEach((b) => b.onclick = async () => { const n = await UI.promptDialog('Rename', 'New name', b.dataset.fname); if (!n || n === b.dataset.fname) return; const par = b.dataset.fren.includes('/') ? b.dataset.fren.slice(0, b.dataset.fren.lastIndexOf('/') + 1) : ''; try { await UI.api('/api/files/rename', { json: { oldPath: b.dataset.fren, newPath: par + n.trim() } }); loadFilesList(); } catch (err) { UI.toast(err.message, 'error'); } });
      tableRoot.querySelectorAll('[data-fdel]').forEach((b) => b.onclick = async () => { if (!(await UI.confirmDialog('Delete', `Delete "${b.dataset.fname}"?`, 'Delete', true))) return; try { await UI.api(`/api/files?path=${encodeURIComponent(b.dataset.fdel)}`, { method: 'DELETE' }); loadFilesList(); } catch (err) { UI.toast(err.message, 'error'); } });
    } catch (err) { tableRoot.innerHTML = `<div class="alert alert-error" style="margin:14px;">${UI.esc(err.message)}</div>`; }
  }

  async function openFileEditor(relPath) {
    const root = document.getElementById('view-root');
    try {
      const file = await UI.api(`/api/files/read?path=${encodeURIComponent(relPath)}`);
      state.editingFile = relPath;
      state.activeEditor = CodeEditor.mount(root, {
        title: file.relPath,
        subtitle: `${UI.formatBytes(file.size)} • Last modified ${UI.formatDate(file.modifiedAt)}`,
        content: file.content,
        onSave: async (content) => { await UI.api('/api/files/write', { method: 'PUT', json: { path: file.relPath, content } }); UI.toast(`Saved ${file.name}!`, 'success'); },
        onBack: () => { state.editingFile = null; state.activeEditor = null; renderFiles(); }
      });
    } catch (err) { UI.toast(err.message, 'error'); }
  }

  init();
})();
