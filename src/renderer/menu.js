'use strict';
// Pop-up menus, in ZipCraft's style. items: [{ label, icon, kbd, action, danger, disabled, checked } | '-' | { header }]
(function () {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  function close() {
    document.querySelectorAll('.menu').forEach((m) => m.remove());
  }

  window.showMenu = function showMenu(anchor, items) {
    close();
    const m = document.createElement('div');
    m.className = 'menu';
    m.setAttribute('role', 'menu');
    for (const it of items) {
      if (!it) continue;
      if (it === '-') {
        m.insertAdjacentHTML('beforeend', '<div class="msep"></div>');
        continue;
      }
      if (it.header) {
        m.insertAdjacentHTML('beforeend', `<div class="mh">${esc(it.header)}</div>`);
        continue;
      }
      const el = document.createElement('div');
      el.className = `mi ${it.danger ? 'danger' : ''} ${it.disabled ? 'disabled' : ''}`;
      el.setAttribute('role', 'menuitem');
      el.innerHTML = `${it.checked !== undefined ? icon(it.checked ? 'check' : 'blank', 16) : icon(it.icon || 'keyboard', 16)}<span>${esc(it.label)}</span>${it.kbd ? `<kbd>${esc(it.kbd)}</kbd>` : ''}${it.remove ? `<button class="mi-x" title="Remove">${icon('close', 12)}</button>` : ''}`;
      el.addEventListener('click', (e) => {
        if (e.target.closest('.mi-x')) {
          close();
          it.remove();
          return;
        }
        close();
        it.action();
      });
      m.appendChild(el);
    }
    document.body.appendChild(m);
    const a = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: anchor.x, bottom: anchor.y, right: anchor.x };
    const r = m.getBoundingClientRect();
    m.style.left = `${Math.max(8, Math.min(a.left, window.innerWidth - r.width - 8))}px`;
    m.style.top = `${Math.min(a.bottom + 4, window.innerHeight - r.height - 8)}px`;
    const off = (e) => {
      if (!m.contains(e.target)) done();
    };
    const key = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        done();
      }
    };
    function done() {
      m.remove();
      document.removeEventListener('mousedown', off, true);
      document.removeEventListener('keydown', key, true);
    }
    setTimeout(() => {
      document.addEventListener('mousedown', off, true);
      document.addEventListener('keydown', key, true);
    });
  };
  window.closeMenus = close;
})();
