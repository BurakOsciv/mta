window.UI = (function () {
  let onUnauthorized = null;

  function setUnauthorizedHandler(fn) {
    onUnauthorized = fn;
  }

  async function api(url, options = {}) {
    const opts = { credentials: 'same-origin', ...options };
    if (opts.json !== undefined) {
      opts.method = opts.method || 'POST';
      opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
      opts.body = JSON.stringify(opts.json);
      delete opts.json;
    }
    const res = await fetch(url, opts);
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json().catch(() => ({})) : await res.text().catch(() => '');
    if (!res.ok) {
      if (res.status === 401 && onUnauthorized && !url.startsWith('/api/auth/')) {
        onUnauthorized();
      }
      const msg = (data && typeof data === 'object' && data.error) ? data.error : `Request failed (${res.status})`;
      throw new Error(msg);
    }
    return data;
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let val = n / 1024;
    let idx = 0;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val.toFixed(val >= 100 ? 0 : val >= 10 ? 1 : 2)} ${units[idx]}`;
  }

  function formatUptime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    if (s === 0) return '—';
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const parts = [];
    if (d) parts.push(`${d}d`);
    if (h) parts.push(`${h}h`);
    if (m || parts.length) parts.push(`${m}m`);
    parts.push(`${r}s`);
    return parts.join(' ');
  }

  function formatDate(iso) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString();
    } catch {
      return iso;
    }
  }

  function toast(message, type = 'info') {
    const root = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.textContent = message;
    root.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.2s';
      setTimeout(() => el.remove(), 220);
    }, 3600);
  }

  function copyText(text) {
    if (!text) return;
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(() => toast('Copied to clipboard!', 'success')).catch(() => fallbackCopy(text));
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast('Copied to clipboard!', 'success'); } catch { toast('Could not copy automatically.', 'warn'); }
    ta.remove();
  }

  function closeModal() {
    document.getElementById('modal-root').innerHTML = '';
  }

  function openModal({ title, bodyHtml, footerHtml = '', large = false, onMount }) {
    const root = document.getElementById('modal-root');
    root.innerHTML = `
      <div class="modal-overlay" id="active-modal-overlay">
        <div class="modal ${large ? 'modal-lg' : ''}" role="dialog" aria-modal="true">
          <div class="modal-header">
            <h3>${esc(title)}</h3>
            <button class="btn-icon" id="modal-close-x" title="Close">✕</button>
          </div>
          <div class="modal-body">${bodyHtml}</div>
          ${footerHtml ? `<div class="modal-footer">${footerHtml}</div>` : ''}
        </div>
      </div>
    `;
    document.getElementById('modal-close-x').onclick = closeModal;
    document.getElementById('active-modal-overlay').addEventListener('click', (e) => {
      if (e.target.id === 'active-modal-overlay') closeModal();
    });
    if (typeof onMount === 'function') onMount(root.querySelector('.modal'));
  }

  function confirmDialog(title, message, confirmLabel = 'Confirm', danger = false) {
    return new Promise((resolve) => {
      openModal({
        title,
        bodyHtml: `<p class="text-muted" style="line-height:1.6">${esc(message)}</p>`,
        footerHtml: `
          <button class="btn btn-ghost btn-sm" id="dlg-cancel">Cancel</button>
          <button class="btn ${danger ? 'btn-danger' : 'btn-primary'} btn-sm" id="dlg-ok">${esc(confirmLabel)}</button>
        `,
        onMount: (el) => {
          el.querySelector('#dlg-cancel').onclick = () => { closeModal(); resolve(false); };
          el.querySelector('#dlg-ok').onclick = () => { closeModal(); resolve(true); };
        }
      });
    });
  }

  function promptDialog(title, label, defaultValue = '', placeholder = '') {
    return new Promise((resolve) => {
      openModal({
        title,
        bodyHtml: `
          <div class="form-group">
            <label>${esc(label)}</label>
            <input id="dlg-input" type="text" value="${esc(defaultValue)}" placeholder="${esc(placeholder)}">
          </div>
        `,
        footerHtml: `
          <button class="btn btn-ghost btn-sm" id="dlg-cancel">Cancel</button>
          <button class="btn btn-primary btn-sm" id="dlg-ok">Save</button>
        `,
        onMount: (el) => {
          const inp = el.querySelector('#dlg-input');
          setTimeout(() => { inp.focus(); inp.select(); }, 30);
          el.querySelector('#dlg-cancel').onclick = () => { closeModal(); resolve(null); };
          const submit = () => { const v = inp.value; closeModal(); resolve(v); };
          el.querySelector('#dlg-ok').onclick = submit;
          inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
        }
      });
    });
  }

  return {
    api,
    setUnauthorizedHandler,
    esc,
    formatBytes,
    formatUptime,
    formatDate,
    toast,
    copyText,
    openModal,
    closeModal,
    confirmDialog,
    promptDialog
  };
})();
