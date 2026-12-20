window.ConsoleModule = (function () {
  const BASE_COMMANDS = [
    'start ', 'stop ', 'restart ', 'refresh', 'refreshall', 'list', 'status',
    'say ', 'kick ', 'ban ', 'addaccount ', 'chgpass ', 'aclrequest list all',
    'aclrequest allow ', 'info ', 'upgrade ', 'debugscript', 'help', 'shutdown'
  ];

  const state = {
    lines: [],
    playitLogs: [],
    history: [],
    historyIdx: -1,
    showTimestamps: true,
    autoScroll: true,
    filter: '',
    resourceNames: [],
    outputEl: null,
    playitOutputEl: null
  };

  function setResourceNames(names) {
    state.resourceNames = Array.isArray(names) ? names : [];
  }

  function formatLineHtml(entry) {
    const ts = state.showTimestamps && entry.ts
      ? `<span class="console-ts">${UI.esc(new Date(entry.ts).toLocaleTimeString())}</span>`
      : '';
    const cls = `line-${entry.type || 'stdout'}`;
    return `<div class="console-line ${cls}">${ts}${UI.esc(entry.text)}</div>`;
  }

  function matchesFilter(entry) {
    if (!state.filter) return true;
    return String(entry.text || '').toLowerCase().includes(state.filter.toLowerCase());
  }

  function setHistory(entries) {
    state.lines = Array.isArray(entries) ? entries.slice(-1500) : [];
    renderAll();
  }

  function appendLine(entry) {
    state.lines.push(entry);
    if (state.lines.length > 1500) state.lines.shift();
    if (state.outputEl && matchesFilter(entry)) {
      state.outputEl.insertAdjacentHTML('beforeend', formatLineHtml(entry));
      if (state.outputEl.childNodes.length > 1200) {
        state.outputEl.removeChild(state.outputEl.firstChild);
      }
      if (state.autoScroll) state.outputEl.scrollTop = state.outputEl.scrollHeight;
    }
  }

  function clearView() {
    state.lines = [];
    renderAll();
  }

  function renderAll() {
    if (!state.outputEl) return;
    const filtered = state.lines.filter(matchesFilter).slice(-1000);
    if (!filtered.length) {
      state.outputEl.innerHTML = `<div class="console-line line-system">[Console] Waiting for server output... Start the MTA server or run a command.</div>`;
      return;
    }
    state.outputEl.innerHTML = filtered.map(formatLineHtml).join('');
    if (state.autoScroll) state.outputEl.scrollTop = state.outputEl.scrollHeight;
  }

  function setPlayitLogs(entries) {
    state.playitLogs = Array.isArray(entries) ? entries.slice(-150) : [];
    renderPlayit();
  }

  function appendPlayitLog(entry) {
    state.playitLogs.push(entry);
    if (state.playitLogs.length > 150) state.playitLogs.shift();
    if (state.playitOutputEl) {
      const ts = entry.ts ? `<span class="console-ts">${UI.esc(new Date(entry.ts).toLocaleTimeString())}</span>` : '';
      state.playitOutputEl.insertAdjacentHTML('beforeend', `<div class="console-line line-stdout">${ts}${UI.esc(entry.text)}</div>`);
      state.playitOutputEl.scrollTop = state.playitOutputEl.scrollHeight;
    }
  }

  function renderPlayit() {
    if (!state.playitOutputEl) return;
    if (!state.playitLogs.length) {
      state.playitOutputEl.innerHTML = '<div class="console-line line-system">Playit agent output will appear here...</div>';
      return;
    }
    state.playitOutputEl.innerHTML = state.playitLogs.map((e) => {
      const ts = e.ts ? `<span class="console-ts">${UI.esc(new Date(e.ts).toLocaleTimeString())}</span>` : '';
      return `<div class="console-line line-stdout">${ts}${UI.esc(e.text)}</div>`;
    }).join('');
    state.playitOutputEl.scrollTop = state.playitOutputEl.scrollHeight;
  }

  function attachOutput(el) {
    state.outputEl = el;
    renderAll();
  }

  function attachPlayitOutput(el) {
    state.playitOutputEl = el;
    renderPlayit();
  }

  function detach() {
    state.outputEl = null;
  }

  function detachPlayit() {
    state.playitOutputEl = null;
  }

  function autocomplete(value) {
    const raw = String(value || '');
    const resMatch = raw.match(/^(start|stop|restart|info|upgrade)\s+(.*)$/i);
    if (resMatch) {
      const prefix = resMatch[1];
      const partial = resMatch[2].toLowerCase();
      const hit = state.resourceNames.find((n) => n.toLowerCase().startsWith(partial));
      return hit ? `${prefix} ${hit}` : raw;
    }
    const hit = BASE_COMMANDS.find((c) => c.toLowerCase().startsWith(raw.toLowerCase()));
    return hit || raw;
  }

  function bindInput(inputEl, sendFn) {
    if (!inputEl) return;
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const cmd = inputEl.value.trim();
        if (!cmd) return;
        state.history.unshift(cmd);
        if (state.history.length > 100) state.history.pop();
        state.historyIdx = -1;
        inputEl.value = '';
        sendFn(cmd);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (state.historyIdx + 1 < state.history.length) {
          state.historyIdx++;
          inputEl.value = state.history[state.historyIdx];
        }
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (state.historyIdx > 0) {
          state.historyIdx--;
          inputEl.value = state.history[state.historyIdx];
        } else {
          state.historyIdx = -1;
          inputEl.value = '';
        }
      } else if (e.key === 'Tab') {
        e.preventDefault();
        inputEl.value = autocomplete(inputEl.value);
      }
    });
  }

  function buildConsoleWidget({ compact = false, sendFn, onClearServer }) {
    return `
      <div class="console-wrap">
        <div class="console-toolbar">
          <div class="console-toolbar-group">
            <button class="btn btn-ghost btn-xs" data-qcmd="refresh">refresh</button>
            <button class="btn btn-ghost btn-xs" data-qcmd="refreshall">refreshall</button>
            <button class="btn btn-ghost btn-xs" data-qcmd="list">list</button>
            <button class="btn btn-ghost btn-xs" data-qcmd="status">status</button>
            <button class="btn btn-ghost btn-xs" data-qcmd="aclrequest list all">aclrequest</button>
            <button class="btn btn-ghost btn-xs" data-qcmd="help">help</button>
            ${compact ? '' : '<button class="btn btn-outline btn-xs" id="btn-console-say">say...</button>'}
          </div>
          <div class="console-toolbar-group">
            ${compact ? '' : '<input id="console-filter" type="text" placeholder="Filter logs..." style="width:160px;padding:4px 8px;font-size:12px;">'}
            <button class="btn btn-outline btn-xs" id="btn-console-ts">TS: ${state.showTimestamps ? 'ON' : 'OFF'}</button>
            <button class="btn btn-outline btn-xs" id="btn-console-scroll">Scroll: ${state.autoScroll ? 'ON' : 'OFF'}</button>
            <a class="btn btn-outline btn-xs" href="/api/console/log-download" target="_blank" style="text-decoration:none;">server.log</a>
            <button class="btn btn-outline btn-xs" id="btn-console-clear">Clear</button>
          </div>
        </div>
        <div id="console-output" class="console-output ${compact ? 'compact' : ''}"></div>
        <div class="console-input-bar">
          <span class="console-prompt">&gt;</span>
          <input id="console-input" class="console-input" type="text" placeholder="Type MTA console command (e.g. start play, refresh, say hello) • Tab autocompletes">
          <button id="console-send-btn" class="btn btn-primary btn-xs">Send</button>
        </div>
      </div>
    `;
  }

  function wireConsoleWidget(root, sendFn, onClearServer) {
    const outputEl = root.querySelector('#console-output');
    const inputEl = root.querySelector('#console-input');
    const sendBtn = root.querySelector('#console-send-btn');
    attachOutput(outputEl);
    bindInput(inputEl, sendFn);
    if (sendBtn) {
      sendBtn.onclick = () => {
        const cmd = inputEl.value.trim();
        if (!cmd) return;
        state.history.unshift(cmd);
        state.historyIdx = -1;
        inputEl.value = '';
        sendFn(cmd);
      };
    }
    root.querySelectorAll('[data-qcmd]').forEach((btn) => {
      btn.onclick = () => sendFn(btn.dataset.qcmd);
    });
    const sayBtn = root.querySelector('#btn-console-say');
    if (sayBtn) {
      sayBtn.onclick = async () => {
        const msg = await UI.promptDialog('Broadcast Message', 'Message sent to all players via console say', '', 'Server restarting in 5 minutes!');
        if (msg) sendFn(`say ${msg}`);
      };
    }
    const filterEl = root.querySelector('#console-filter');
    if (filterEl) {
      filterEl.value = state.filter;
      filterEl.addEventListener('input', () => {
        state.filter = filterEl.value;
        renderAll();
      });
    }
    const tsBtn = root.querySelector('#btn-console-ts');
    if (tsBtn) {
      tsBtn.onclick = () => {
        state.showTimestamps = !state.showTimestamps;
        tsBtn.textContent = `TS: ${state.showTimestamps ? 'ON' : 'OFF'}`;
        renderAll();
      };
    }
    const scBtn = root.querySelector('#btn-console-scroll');
    if (scBtn) {
      scBtn.onclick = () => {
        state.autoScroll = !state.autoScroll;
        scBtn.textContent = `Scroll: ${state.autoScroll ? 'ON' : 'OFF'}`;
        if (state.autoScroll && outputEl) outputEl.scrollTop = outputEl.scrollHeight;
      };
    }
    const clrBtn = root.querySelector('#btn-console-clear');
    if (clrBtn) {
      clrBtn.onclick = async () => {
        clearView();
        if (typeof onClearServer === 'function') await onClearServer();
      };
    }
  }

  return {
    setResourceNames,
    setHistory,
    appendLine,
    clearView,
    setPlayitLogs,
    appendPlayitLog,
    attachOutput,
    attachPlayitOutput,
    detach,
    detachPlayit,
    buildConsoleWidget,
    wireConsoleWidget
  };
})();
