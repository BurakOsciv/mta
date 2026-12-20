window.CodeEditor = (function () {
  function mount(container, { title, subtitle = '', content = '', onSave, onBack, saveLabel = 'Save (Ctrl+S)' }) {
    let initial = content;
    let dirty = false;
    let wrap = false;
    let fontSize = 12.5;

    container.innerHTML = `
      <div class="editor-shell">
        <div class="editor-header">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;">
            ${onBack ? '<button class="btn btn-ghost btn-xs" id="ed-back">← Back</button>' : ''}
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;">
                <strong class="mono" style="font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${UI.esc(title)}</strong>
                <span id="ed-dirty" class="pill pill-amber hidden">Unsaved</span>
              </div>
              ${subtitle ? `<div class="text-dim" style="font-size:11.5px;">${UI.esc(subtitle)}</div>` : ''}
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <button class="btn btn-outline btn-xs" id="ed-wrap">Wrap: OFF</button>
            <button class="btn btn-outline btn-xs" id="ed-font">A+/A-</button>
            <button class="btn btn-success btn-xs" id="ed-save">${UI.esc(saveLabel)}</button>
          </div>
        </div>
        <div class="editor-body">
          <div class="editor-gutter" id="ed-gutter">1</div>
          <textarea class="editor-textarea" id="ed-textarea" spellcheck="false"></textarea>
        </div>
      </div>
    `;

    const ta = container.querySelector('#ed-textarea');
    const gutter = container.querySelector('#ed-gutter');
    const dirtyBadge = container.querySelector('#ed-dirty');
    const saveBtn = container.querySelector('#ed-save');
    ta.value = content;

    function updateLines() {
      const count = ta.value.split('\n').length;
      const lines = [];
      for (let i = 1; i <= count; i++) lines.push(i);
      gutter.textContent = lines.join('\n');
    }

    function setDirty(flag) {
      dirty = flag;
      dirtyBadge.classList.toggle('hidden', !flag);
    }

    async function doSave() {
      saveBtn.disabled = true;
      try {
        await onSave(ta.value);
        initial = ta.value;
        setDirty(false);
      } finally {
        saveBtn.disabled = false;
      }
    }

    ta.addEventListener('input', () => {
      updateLines();
      setDirty(ta.value !== initial);
    });
    ta.addEventListener('scroll', () => {
      gutter.scrollTop = ta.scrollTop;
    });
    ta.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        doSave();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        ta.value = ta.value.slice(0, start) + '    ' + ta.value.slice(end);
        ta.selectionStart = ta.selectionEnd = start + 4;
        updateLines();
        setDirty(ta.value !== initial);
      }
    });

    saveBtn.onclick = doSave;
    const backBtn = container.querySelector('#ed-back');
    if (backBtn) {
      backBtn.onclick = async () => {
        if (dirty) {
          const ok = await UI.confirmDialog('Unsaved Changes', 'Discard your unsaved changes and go back?', 'Discard', true);
          if (!ok) return;
        }
        onBack();
      };
    }
    container.querySelector('#ed-wrap').onclick = (e) => {
      wrap = !wrap;
      ta.classList.toggle('wrap', wrap);
      e.target.textContent = `Wrap: ${wrap ? 'ON' : 'OFF'}`;
    };
    container.querySelector('#ed-font').onclick = () => {
      fontSize = fontSize >= 15 ? 11.5 : fontSize + 1;
      ta.style.fontSize = `${fontSize}px`;
      gutter.style.fontSize = `${fontSize}px`;
    };

    updateLines();
    return {
      isDirty: () => dirty,
      getValue: () => ta.value
    };
  }

  return { mount };
})();
