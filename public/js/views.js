window.ExtraViews = (function () {
  async function renderConfig(ctx) {
    const root = document.getElementById('view-root');
    root.innerHTML = `
      <div class="tabs">
        <button class="tab-btn ${ctx.state.configTab === 'visual' ? 'active' : ''}" data-ctab="visual">Visual mtaserver.conf</button>
        <button class="tab-btn ${ctx.state.configTab === 'raw' ? 'active' : ''}" data-ctab="raw">Raw mtaserver.conf</button>
        <button class="tab-btn ${ctx.state.configTab === 'acl' ? 'active' : ''}" data-ctab="acl">ACL &amp; Admins</button>
        <button class="tab-btn ${ctx.state.configTab === 'aclraw' ? 'active' : ''}" data-ctab="aclraw">Raw acl.xml</button>
      </div>
      <div id="cfg-body"></div>
    `;
    root.querySelectorAll('[data-ctab]').forEach((b) => {
      b.onclick = async () => {
        if (ctx.state.activeEditor && ctx.state.activeEditor.isDirty()) {
          const ok = await UI.confirmDialog('Unsaved Changes', 'Discard unsaved edits?', 'Discard', true);
          if (!ok) return;
        }
        ctx.state.activeEditor = null;
        ctx.state.configTab = b.dataset.ctab;
        renderConfig(ctx);
      };
    });

    const body = root.querySelector('#cfg-body');
    if (ctx.state.configTab === 'visual' || ctx.state.configTab === 'raw') {
      const data = await UI.api('/api/config/mta');
      if (ctx.state.configTab === 'raw') {
        ctx.state.activeEditor = CodeEditor.mount(body, {
          title: 'mods/deathmatch/mtaserver.conf',
          subtitle: 'Changes take effect after restarting the server',
          content: data.raw,
          onSave: async (raw) => {
            await UI.api('/api/config/mta', { method: 'PUT', json: { mode: 'raw', raw } });
            UI.toast('mtaserver.conf saved!', 'success');
          }
        });
        return;
      }
      const s = data.parsed.settings || {};
      body.innerHTML = `
        <form id="cfg-visual-form" class="card">
          <div class="form-row">
            <div class="form-group"><label>Server Name</label><input name="servername" type="text" value="${UI.esc(s.servername)}"></div>
            <div class="form-group"><label>Server Password (optional)</label><input name="password" type="text" value="${UI.esc(s.password)}" placeholder="Leave empty for public"></div>
          </div>
          <div class="form-row-3">
            <div class="form-group"><label>Game Port (UDP)</label><input name="serverport" type="number" value="${UI.esc(s.serverport || 22003)}"></div>
            <div class="form-group"><label>HTTP Port (TCP)</label><input name="httpport" type="number" value="${UI.esc(s.httpport || 22005)}"></div>
            <div class="form-group"><label>Max Players</label><input name="maxplayers" type="number" value="${UI.esc(s.maxplayers || 32)}"></div>
          </div>
          <div class="form-row-3">
            <div class="form-group"><label>Bind IP (recommended: auto)</label><input name="serverip" type="text" value="${UI.esc(s.serverip || 'auto')}"></div>
            <div class="form-group"><label>FPS Limit</label><input name="fpslimit" type="number" value="${UI.esc(s.fpslimit || 60)}"></div>
            <div class="form-group"><label>Bandwidth Reduction</label>
              <select name="bandwidth_reduction">
                ${['none', 'medium', 'maximum'].map((v) => `<option value="${v}" ${(s.bandwidth_reduction || 'medium') === v ? 'selected' : ''}>${v}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="form-group">
            <label>External HTTP Download URL (&lt;httpdownloadurl&gt;)</label>
            <input name="httpdownloadurl" type="text" value="${UI.esc(s.httpdownloadurl)}" placeholder="Optional: e.g. https://your-app.up.railway.app/mta-dl">
          </div>
          <div class="form-row-3">
            <div class="form-group"><label>ASE Server Browser (0 or 1)</label><input name="ase" type="text" value="${UI.esc(s.ase || '1')}"></div>
            <div class="form-group"><label>Built-in HTTP Server (0 or 1)</label><input name="httpserver" type="text" value="${UI.esc(s.httpserver || '1')}"></div>
            <div class="form-group"><label>Voice Chat (0 or 1)</label><input name="voice" type="text" value="${UI.esc(s.voice || '0')}"></div>
          </div>
          <div class="form-row-3">
            <div class="form-group"><label>Min Client Version</label><input name="minclientversion" type="text" value="${UI.esc(s.minclientversion)}"></div>
            <div class="form-group"><label>HTTP Max Conn/Client</label><input name="httpmaxconnectionsperclient" type="number" value="${UI.esc(s.httpmaxconnectionsperclient || 5)}"></div>
            <div class="form-group"><label>Owner Email</label><input name="owner_email_address" type="text" value="${UI.esc(s.owner_email_address)}"></div>
          </div>
          <div style="display:flex;gap:10px;margin-top:8px;flex-wrap:wrap;">
            <button type="submit" class="btn btn-success btn-sm">Save Configuration</button>
            <button type="button" id="cfg-save-restart" class="btn btn-warning btn-sm">Save &amp; Restart Server</button>
          </div>
        </form>
      `;
      const collect = () => {
        const fd = new FormData(body.querySelector('#cfg-visual-form'));
        const obj = {};
        for (const [k, v] of fd.entries()) obj[k] = String(v);
        return obj;
      };
      body.querySelector('#cfg-visual-form').onsubmit = async (e) => {
        e.preventDefault();
        try {
          await UI.api('/api/config/mta', { method: 'PUT', json: { mode: 'visual', settings: collect() } });
          UI.toast('mtaserver.conf updated!', 'success');
        } catch (err) { UI.toast(err.message, 'error'); }
      };
      body.querySelector('#cfg-save-restart').onclick = async () => {
        try {
          await UI.api('/api/config/mta', { method: 'PUT', json: { mode: 'visual', settings: collect() } });
          await UI.api('/api/server/restart', { method: 'POST' });
          UI.toast('Saved config and restarting server!', 'success');
        } catch (err) { UI.toast(err.message, 'error'); }
      };
      return;
    }

    const data = await UI.api('/api/config/acl');
    if (ctx.state.configTab === 'aclraw') {
      ctx.state.activeEditor = CodeEditor.mount(body, {
        title: 'mods/deathmatch/acl.xml',
        subtitle: 'Edit permissions carefully (stop server before major ACL edits)',
        content: data.raw,
        onSave: async (raw) => {
          await UI.api('/api/config/acl', { method: 'PUT', json: { raw } });
          UI.toast('acl.xml saved!', 'success');
        }
      });
      return;
    }
    const groups = data.groups || [];
    body.innerHTML = `
      <div class="card mb-16">
        <div class="card-title mb-12">Quick Add Admin / ACL Object</div>
        <div class="form-row-3">
          <div class="form-group"><label>ACL Group</label>
            <select id="acl-group">${groups.map((g) => `<option value="${UI.esc(g.name)}" ${g.name === 'Admin' ? 'selected' : ''}>${UI.esc(g.name)}</option>`).join('')}</select>
          </div>
          <div class="form-group"><label>Object (e.g. user.MyName or resource.myres)</label><input id="acl-obj" type="text" placeholder="user.Admin"></div>
          <div class="form-group"><label>In-game Password (optional, if running)</label><input id="acl-pass" type="text" placeholder="Auto-runs addaccount"></div>
        </div>
        <button class="btn btn-primary btn-sm" id="acl-add-btn">Add to ACL Group</button>
      </div>
      <div class="grid grid-2">
        ${groups.map((g) => `
          <div class="card">
            <div class="card-header" style="margin-bottom:8px;">
              <span class="card-title">${UI.esc(g.name)}</span>
              <span class="pill pill-muted">${g.objects.length} objects</span>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;">
              ${g.objects.length ? g.objects.map((o) => `
                <span class="pill pill-blue mono" style="gap:6px;">
                  ${UI.esc(o)}
                  <button data-aclrm-g="${UI.esc(g.name)}" data-aclrm-o="${UI.esc(o)}" style="color:#fda4af;font-weight:700;" title="Remove">×</button>
                </span>
              `).join('') : '<span class="text-dim" style="font-size:12px;">No objects</span>'}
            </div>
          </div>
        `).join('')}
      </div>
    `;
    body.querySelector('#acl-add-btn').onclick = async () => {
      try {
        await UI.api('/api/config/acl/object', {
          json: {
            group: body.querySelector('#acl-group').value,
            object: body.querySelector('#acl-obj').value.trim(),
            action: 'add',
            accountPassword: body.querySelector('#acl-pass').value.trim()
          }
        });
        UI.toast('ACL object added!', 'success');
        renderConfig(ctx);
      } catch (err) { UI.toast(err.message, 'error'); }
    };
    body.querySelectorAll('[data-aclrm-o]').forEach((b) => {
      b.onclick = async () => {
        const ok = await UI.confirmDialog('Remove ACL Object', `Remove ${b.dataset.aclrmO} from ${b.dataset.aclrmG}?`, 'Remove', true);
        if (!ok) return;
        try {
          await UI.api('/api/config/acl/object', { json: { group: b.dataset.aclrmG, object: b.dataset.aclrmO, action: 'remove' } });
          renderConfig(ctx);
        } catch (err) { UI.toast(err.message, 'error'); }
      };
    });
  }

  async function renderBackups() {
    const root = document.getElementById('view-root');
    root.innerHTML = `
      <div class="card mb-16">
        <div class="card-title mb-12">Create Backup</div>
        <div class="form-row-3">
          <div class="form-group"><label>Scope</label>
            <select id="bk-scope">
              <option value="deathmatch">Full Server (mods/deathmatch)</option>
              <option value="resources">Resources Only</option>
              <option value="config">Configs &amp; Databases Only</option>
            </select>
          </div>
          <div class="form-group"><label>Label (optional)</label><input id="bk-label" type="text" placeholder="before-update"></div>
          <div class="form-group" style="justify-content:flex-end;">
            <button class="btn btn-primary btn-sm" id="bk-create-btn">Create Backup ZIP</button>
          </div>
        </div>
        <label style="display:inline-flex;align-items:center;gap:8px;font-size:12.5px;color:var(--text-muted);cursor:pointer;">
          <input type="checkbox" id="bk-logs"> Include server logs
        </label>
      </div>
      <div class="card" style="padding:0;overflow:hidden;"><div id="bk-table" class="table-wrap"></div></div>
    `;
    root.querySelector('#bk-create-btn').onclick = async (e) => {
      e.target.disabled = true;
      e.target.textContent = 'Creating...';
      try {
        const res = await UI.api('/api/backups', {
          json: {
            scope: root.querySelector('#bk-scope').value,
            label: root.querySelector('#bk-label').value.trim(),
            includeLogs: root.querySelector('#bk-logs').checked
          }
        });
        UI.toast(`Backup created: ${res.backup.name}`, 'success');
        loadBackupsTable();
      } catch (err) { UI.toast(err.message, 'error'); }
      finally { e.target.disabled = false; e.target.textContent = 'Create Backup ZIP'; }
    };
    await loadBackupsTable();
  }

  async function loadBackupsTable() {
    const el = document.getElementById('bk-table');
    if (!el) return;
    try {
      const data = await UI.api('/api/backups');
      const list = data.backups || [];
      if (!list.length) {
        el.innerHTML = `<div class="text-muted" style="padding:28px;text-align:center;">No backups created yet.</div>`;
        return;
      }
      el.innerHTML = `
        <table>
          <thead><tr><th>Backup Archive</th><th>Scope</th><th>Size</th><th>Created</th><th>Actions</th></tr></thead>
          <tbody>
            ${list.map((b) => `
              <tr>
                <td class="mono">${UI.esc(b.name)}</td>
                <td><span class="pill pill-blue">${UI.esc(b.scope)}</span></td>
                <td class="mono text-muted">${UI.formatBytes(b.size)}</td>
                <td class="text-muted" style="font-size:12px;">${UI.formatDate(b.createdAt)}</td>
                <td class="actions-cell">
                  <a class="btn btn-outline btn-xs" href="/api/backups/download/${encodeURIComponent(b.name)}" style="text-decoration:none;">Download</a>
                  <button class="btn btn-warning btn-xs" data-bkrest="${UI.esc(b.name)}">Restore</button>
                  <button class="btn btn-danger btn-xs" data-bkdel="${UI.esc(b.name)}">Delete</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
      el.querySelectorAll('[data-bkrest]').forEach((b) => {
        b.onclick = async () => {
          const ok = await UI.confirmDialog('Restore Backup', `Restore "${b.dataset.bkrest}"? Matching files inside data/mta will be overwritten. Stop the server first for safety.`, 'Restore', true);
          if (!ok) return;
          try { await UI.api(`/api/backups/restore/${encodeURIComponent(b.dataset.bkrest)}`, { method: 'POST' }); UI.toast('Backup restored!', 'success'); } catch (err) { UI.toast(err.message, 'error'); }
        };
      });
      el.querySelectorAll('[data-bkdel]').forEach((b) => {
        b.onclick = async () => {
          const ok = await UI.confirmDialog('Delete Backup', `Delete "${b.dataset.bkdel}"?`, 'Delete', true);
          if (!ok) return;
          try { await UI.api(`/api/backups/${encodeURIComponent(b.dataset.bkdel)}`, { method: 'DELETE' }); UI.toast('Backup deleted.', 'success'); loadBackupsTable(); } catch (err) { UI.toast(err.message, 'error'); }
        };
      });
    } catch (err) {
      el.innerHTML = `<div class="alert alert-error" style="margin:14px;">${UI.esc(err.message)}</div>`;
    }
  }

  async function renderNetwork(ctx) {
    const root = document.getElementById('view-root');
    const data = await UI.api('/api/network');
    const st = data.status;
    const s = data.settings;
    const ports = st.ports || {};
    const isRailway = st.environment && st.environment.isRailway;
    const isLinuxX64 = st.environment && st.environment.platform === 'linux' && ['x64', 'amd64'].includes(st.environment.arch);

    root.innerHTML = `
      <div class="alert ${isRailway ? 'alert-warn' : 'alert-info'} mb-16">
        <div>
          <strong>How to let anyone join your MTA:SA server (Important!):</strong>
          <div style="margin-top:4px;line-height:1.55;">
            MTA:SA requires <strong>UDP ${UI.esc(ports.gamePort)}</strong> (game traffic), <strong>UDP ${UI.esc(ports.asePort)}</strong> (server browser), and <strong>TCP ${UI.esc(ports.httpPort)}</strong> (resource downloads).<br>
            • <strong>Railway limitation:</strong> Railway exposes HTTP/HTTPS and TCP proxies only — it does <strong>NOT</strong> route inbound UDP traffic directly. Your panel &amp; server stay online 24/7 on Railway, and players can connect publicly if you either:
            <br>&nbsp;&nbsp;1) Run a <strong>UDP tunnel (Playit.gg)</strong> below pointing to <code>127.0.0.1:${UI.esc(ports.gamePort)}</code>, OR
            <br>&nbsp;&nbsp;2) Deploy this exact same repo on a <strong>VPS with public UDP</strong> (Oracle Cloud Always Free, Hetzner, DigitalOcean, etc.) using <code>docker compose up -d</code>.
          </div>
        </div>
      </div>

      <div class="grid grid-2 mb-16">
        <div class="card">
          <div class="card-header">
            <span class="card-title">Ports &amp; Detected IP</span>
            <button class="btn btn-outline btn-xs" id="net-refresh-ip">Refresh IP</button>
          </div>
          <div class="form-group"><label>Detected Public IP</label>
            <div class="connect-box"><span>${UI.esc(data.detectedIp || 'Unavailable')}</span><button class="btn btn-ghost btn-xs" id="net-copy-ip">Copy</button></div>
          </div>
          <div class="form-group"><label>HTTPS Resource Download Proxy</label>
            <div class="connect-box"><span style="font-size:12px;">${UI.esc(data.proxyBaseUrl || '—')}</span><button class="btn btn-primary btn-xs" id="net-apply-proxy">Use as httpdownloadurl</button></div>
            <small>Lets clients download maps/mods fast over Railway HTTPS instead of exposing TCP ${UI.esc(ports.httpPort)}.</small>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">
            <span class="pill pill-green">UDP ${UI.esc(ports.gamePort)} Game</span>
            <span class="pill pill-blue">UDP ${UI.esc(ports.asePort)} ASE Query</span>
            <span class="pill pill-amber">TCP ${UI.esc(ports.httpPort)} HTTP</span>
          </div>
        </div>

        <div class="card">
          <div class="card-header"><span class="card-title">Displayed Public Join Address</span></div>
          <p class="card-sub mb-12">Paste your VPS IP or Playit.gg tunnel hostname &amp; port so the Dashboard shows the right join link.</p>
          <div class="form-group"><label>Public Host / Tunnel Domain</label><input id="net-pub-host" type="text" value="${UI.esc(s.publicAddressOverride || '')}" placeholder="e.g. play.yourdomain.com or 123.45.67.89"></div>
          <div class="form-row">
            <div class="form-group"><label>Public Game Port (UDP)</label><input id="net-pub-gport" type="number" value="${UI.esc(s.publicGamePortOverride || '')}" placeholder="${UI.esc(ports.gamePort)}"></div>
            <div class="form-group"><label>Public HTTP Port (TCP)</label><input id="net-pub-hport" type="number" value="${UI.esc(s.publicHttpPortOverride || '')}" placeholder="${UI.esc(ports.httpPort)}"></div>
          </div>
          <button class="btn btn-success btn-sm" id="net-save-override">Save Address</button>
        </div>
      </div>

      <div class="card mb-16">
        <div class="card-header">
          <div>
            <div class="card-title">Playit.gg UDP Tunnel Agent (Optional — for Railway / NAT)</div>
            <div class="card-sub">Exposes UDP 22003 publicly without port-forwarding or VPS inbound firewall setup</div>
          </div>
          <span id="playit-status-pill" class="pill ${data.playit.status === 'running' ? 'pill-green' : 'pill-muted'}">${UI.esc(data.playit.status)}</span>
        </div>
        ${isLinuxX64 ? '' : '<div class="alert alert-warn mb-12">Built-in Playit installer works inside Linux x64 containers (Railway / Docker / Ubuntu VPS).</div>'}
        <div class="form-row">
          <div class="form-group">
            <label>Playit.gg Secret Key ${s.hasPlayitSecret ? `<span class="pill pill-green" style="font-size:10px;">Saved (${UI.esc(s.playitSecretMasked || 'ENV')})</span>` : ''}</label>
            <input id="playit-secret" type="password" placeholder="${s.hasPlayitSecret ? 'Leave blank to use saved key' : 'Paste secret key from playit.gg'}">
          </div>
          <div class="form-group" style="justify-content:flex-end;">
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button class="btn btn-ghost btn-sm" id="playit-install" ${isLinuxX64 ? '' : 'disabled'}>${data.playit.installed ? 'Reinstall Playit' : '1. Install Playit'}</button>
              <button class="btn btn-success btn-sm" id="playit-start" ${isLinuxX64 ? '' : 'disabled'}>2. Start Tunnel</button>
              <button class="btn btn-danger btn-sm" id="playit-stop">Stop</button>
            </div>
          </div>
        </div>
        <div class="switch-row mb-12">
          <span>Auto-start Playit tunnel on container boot</span>
          <label class="switch"><input id="playit-autostart" type="checkbox" ${s.playitAutoStart ? 'checked' : ''}><span class="slider"></span></label>
        </div>
        <div class="console-wrap"><div id="playit-log-out" class="console-output compact" style="height:170px;"></div></div>
      </div>

      <div class="card">
        <div class="card-title mb-12">Option B: Direct Public Server on any VPS (1-Command Docker)</div>
        <p class="card-sub mb-12">On an Ubuntu VPS (Oracle Cloud Always Free, Hetzner, DigitalOcean) with UDP ${UI.esc(ports.gamePort)}, UDP ${UI.esc(ports.asePort)}, and TCP ${UI.esc(ports.httpPort)} allowed in firewall:</p>
        <div class="connect-box">
          <span>git clone &lt;your-github-repo-url&gt; mta &amp;&amp; cd mta &amp;&amp; docker compose up -d</span>
          <button class="btn btn-ghost btn-xs" id="copy-vps-cmd">Copy</button>
        </div>
      </div>
    `;

    ConsoleModule.setPlayitLogs(data.playit.logs || []);
    ConsoleModule.attachPlayitOutput(root.querySelector('#playit-log-out'));

    root.querySelector('#net-refresh-ip').onclick = async () => {
      try { await UI.api('/api/network/refresh-ip', { method: 'POST' }); renderNetwork(ctx); } catch (err) { UI.toast(err.message, 'error'); }
    };
    root.querySelector('#net-copy-ip').onclick = () => UI.copyText(data.detectedIp);
    root.querySelector('#net-apply-proxy').onclick = async () => {
      try {
        await UI.api('/api/network/apply-http-proxy', { json: { url: data.proxyBaseUrl } });
        UI.toast('Updated <httpdownloadurl> in mtaserver.conf! Restart server to apply.', 'success');
      } catch (err) { UI.toast(err.message, 'error'); }
    };
    root.querySelector('#net-save-override').onclick = async () => {
      try {
        await UI.api('/api/settings', {
          method: 'PUT',
          json: {
            publicAddressOverride: root.querySelector('#net-pub-host').value.trim(),
            publicGamePortOverride: root.querySelector('#net-pub-gport').value.trim(),
            publicHttpPortOverride: root.querySelector('#net-pub-hport').value.trim()
          }
        });
        UI.toast('Public join address saved!', 'success');
        ctx.applyStatus(await UI.api('/api/status'));
      } catch (err) { UI.toast(err.message, 'error'); }
    };
    root.querySelector('#playit-install').onclick = async () => {
      try { await UI.api('/api/network/playit/install', { method: 'POST' }); UI.toast('Installing Playit agent...', 'info'); } catch (err) { UI.toast(err.message, 'error'); }
    };
    root.querySelector('#playit-start').onclick = async () => {
      try {
        await UI.api('/api/network/playit/start', { json: { secretKey: root.querySelector('#playit-secret').value.trim() } });
        UI.toast('Starting Playit tunnel...', 'success');
      } catch (err) { UI.toast(err.message, 'error'); }
    };
    root.querySelector('#playit-stop').onclick = async () => {
      try { await UI.api('/api/network/playit/stop', { method: 'POST' }); UI.toast('Playit stopped.', 'info'); } catch (err) { UI.toast(err.message, 'error'); }
    };
    root.querySelector('#playit-autostart').onchange = async (e) => {
      try { await UI.api('/api/settings', { method: 'PUT', json: { playitAutoStart: e.target.checked } }); UI.toast('Saved Playit auto-start setting.', 'success'); } catch (err) { UI.toast(err.message, 'error'); }
    };
    root.querySelector('#copy-vps-cmd').onclick = () => UI.copyText('git clone <your-github-repo-url> mta && cd mta && docker compose up -d');
  }

  async function renderScheduler() {
    const root = document.getElementById('view-root');
    const data = await UI.api('/api/settings');
    const schedules = (data.settings && data.settings.schedules) || [];

    root.innerHTML = `
      <div class="card mb-16">
        <div class="card-title mb-12">Add Scheduled Task</div>
        <div class="form-row">
          <div class="form-group"><label>Task Name</label><input id="sch-name" type="text" placeholder="Auto announcement"></div>
          <div class="form-group"><label>Every (minutes, min 5)</label><input id="sch-int" type="number" min="5" value="60"></div>
        </div>
        <div class="form-row">
          <div class="form-group"><label>Type</label>
            <select id="sch-type">
              <option value="command">Console Command</option>
              <option value="backup">Create Backup</option>
              <option value="restart">Restart Server</option>
            </select>
          </div>
          <div class="form-group"><label>Payload (command or backup scope)</label><input id="sch-pay" type="text" placeholder="say Join our Discord!"></div>
        </div>
        <button class="btn btn-primary btn-sm" id="sch-add">Add Task</button>
      </div>
      <div class="card" style="padding:0;overflow:hidden;">
        <div class="table-wrap">
          ${schedules.length ? `
            <table>
              <thead><tr><th>Name</th><th>Type</th><th>Payload</th><th>Interval</th><th>Enabled</th><th>Actions</th></tr></thead>
              <tbody>${schedules.map((t) => `
                <tr>
                  <td><strong>${UI.esc(t.name)}</strong></td>
                  <td><span class="pill pill-blue">${UI.esc(t.type)}</span></td>
                  <td class="mono text-muted">${UI.esc(t.payload || '—')}</td>
                  <td class="mono">${UI.esc(t.intervalMinutes)}m</td>
                  <td><label class="switch"><input type="checkbox" data-schtog="${UI.esc(t.id)}" ${t.enabled ? 'checked' : ''}><span class="slider"></span></label></td>
                  <td class="actions-cell">
                    <button class="btn btn-ghost btn-xs" data-schrun="${UI.esc(t.id)}">Run Now</button>
                    <button class="btn btn-danger btn-xs" data-schdel="${UI.esc(t.id)}">Delete</button>
                  </td>
                </tr>
              `).join('')}</tbody>
            </table>
          ` : '<div class="text-muted" style="padding:28px;text-align:center;">No scheduled tasks yet.</div>'}
        </div>
      </div>
    `;

    root.querySelector('#sch-add').onclick = async () => {
      const name = root.querySelector('#sch-name').value.trim();
      if (!name) return UI.toast('Enter a task name.', 'warn');
      const next = [...schedules, {
        id: String(Date.now()),
        name,
        type: root.querySelector('#sch-type').value,
        payload: root.querySelector('#sch-pay').value.trim(),
        intervalMinutes: Math.max(5, parseInt(root.querySelector('#sch-int').value, 10) || 60),
        enabled: true,
        lastRunAt: new Date().toISOString()
      }];
      try { await UI.api('/api/settings', { method: 'PUT', json: { schedules: next } }); UI.toast('Task added!', 'success'); renderScheduler(); } catch (err) { UI.toast(err.message, 'error'); }
    };
    root.querySelectorAll('[data-schtog]').forEach((chk) => {
      chk.onchange = async () => {
        const next = schedules.map((t) => t.id === chk.dataset.schtog ? { ...t, enabled: chk.checked } : t);
        try { await UI.api('/api/settings', { method: 'PUT', json: { schedules: next } }); } catch (err) { UI.toast(err.message, 'error'); }
      };
    });
    root.querySelectorAll('[data-schrun]').forEach((b) => {
      b.onclick = async () => {
        try { await UI.api('/api/scheduler/run', { json: { id: b.dataset.schrun } }); UI.toast('Task executed!', 'success'); } catch (err) { UI.toast(err.message, 'error'); }
      };
    });
    root.querySelectorAll('[data-schdel]').forEach((b) => {
      b.onclick = async () => {
        const next = schedules.filter((t) => t.id !== b.dataset.schdel);
        try { await UI.api('/api/settings', { method: 'PUT', json: { schedules: next } }); renderScheduler(); } catch (err) { UI.toast(err.message, 'error'); }
      };
    });
  }

  async function renderSettings() {
    const root = document.getElementById('view-root');
    const data = await UI.api('/api/settings');
    const s = data.settings;
    const paths = data.paths || {};
    const logs = data.auditLogs || [];

    root.innerHTML = `
      <div class="grid grid-2 mb-16">
        <div class="card">
          <div class="card-title mb-12">Panel Preferences</div>
          <div class="switch-row">
            <div><div><strong>Auto-start MTA server on boot</strong></div><small class="text-dim">Starts server automatically when container restarts</small></div>
            <label class="switch"><input id="set-autostart" type="checkbox" ${s.autoStartServer ? 'checked' : ''}><span class="slider"></span></label>
          </div>
          <div class="switch-row">
            <div><div><strong>Auto-restart on crash</strong></div><small class="text-dim">Retries up to 5 times with backoff</small></div>
            <label class="switch"><input id="set-autorestart" type="checkbox" ${s.autoRestartOnCrash ? 'checked' : ''}><span class="slider"></span></label>
          </div>
          <div class="switch-row">
            <div><div><strong>External HTTP Resource Proxy (/mta-dl)</strong></div><small class="text-dim">Read-only proxy for MTA client downloads</small></div>
            <label class="switch"><input id="set-proxy" type="checkbox" ${s.externalHttpProxy ? 'checked' : ''}><span class="slider"></span></label>
          </div>
          <div class="form-group mt-12">
            <label>Max Console Buffer Lines</label>
            <input id="set-maxlines" type="number" min="200" max="5000" value="${UI.esc(s.maxConsoleLines || 1500)}">
          </div>
          <button class="btn btn-success btn-sm" id="set-save">Save Preferences</button>
        </div>

        <div class="card">
          <div class="card-title mb-12">Change Admin Password</div>
          <div class="form-group"><label>Current Password</label><input id="pw-cur" type="password"></div>
          <div class="form-group"><label>New Password (min 6 chars)</label><input id="pw-new" type="password"></div>
          <button class="btn btn-primary btn-sm" id="pw-save">Update Password</button>
          <hr style="border:none;border-top:1px solid var(--border);margin:18px 0;">
          <div class="card-title" style="font-size:13px;margin-bottom:8px;">Persistent Storage Paths</div>
          <div class="mono text-muted" style="font-size:12px;line-height:1.7;">
            DATA_DIR: ${UI.esc(paths.dataDir)}<br>
            MTA_DIR: ${UI.esc(paths.mtaDir)}<br>
            BACKUPS: ${UI.esc(paths.backupsDir)}
          </div>
          <small class="text-dim">On Railway, attach a persistent Volume mounted at <strong>/data</strong> so resources, configs, accounts, and backups survive redeploys.</small>
        </div>
      </div>

      <div class="card" style="padding:0;overflow:hidden;">
        <div class="card-header" style="padding:16px 18px 0;"><span class="card-title">Recent Audit Log</span></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Time</th><th>User</th><th>Action</th><th>Details</th></tr></thead>
            <tbody>
              ${logs.length ? logs.slice(0, 50).map((l) => `
                <tr>
                  <td class="text-muted" style="font-size:12px;white-space:nowrap;">${UI.formatDate(l.at)}</td>
                  <td><strong>${UI.esc(l.user)}</strong></td>
                  <td><span class="pill pill-muted mono">${UI.esc(l.action)}</span></td>
                  <td class="mono text-muted" style="font-size:12px;">${UI.esc(l.details)}</td>
                </tr>
              `).join('') : '<tr><td colspan="4" class="text-muted">No audit events recorded yet.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;

    root.querySelector('#set-save').onclick = async () => {
      try {
        await UI.api('/api/settings', {
          method: 'PUT',
          json: {
            autoStartServer: root.querySelector('#set-autostart').checked,
            autoRestartOnCrash: root.querySelector('#set-autorestart').checked,
            externalHttpProxy: root.querySelector('#set-proxy').checked,
            maxConsoleLines: parseInt(root.querySelector('#set-maxlines').value, 10) || 1500
          }
        });
        UI.toast('Settings saved!', 'success');
      } catch (err) { UI.toast(err.message, 'error'); }
    };
    root.querySelector('#pw-save').onclick = async () => {
      try {
        await UI.api('/api/auth/change-password', {
          json: {
            currentPassword: root.querySelector('#pw-cur').value,
            newPassword: root.querySelector('#pw-new').value
          }
        });
        root.querySelector('#pw-cur').value = '';
        root.querySelector('#pw-new').value = '';
        UI.toast('Password updated!', 'success');
      } catch (err) { UI.toast(err.message, 'error'); }
    };
  }

  return {
    renderConfig,
    renderBackups,
    renderNetwork,
    renderScheduler,
    renderSettings
  };
})();
