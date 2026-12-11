'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const S = { settings: {}, busy: false };

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  // ---------------------------------------------------------------------------
  // Theme: light and dark follow Windows unless the person picks one.
  // ---------------------------------------------------------------------------
  function applyTheme() {
    const t = S.settings.theme;
    const dark = t === 'dark' || (t === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    $('btnTheme').innerHTML = icon(dark ? 'sun' : 'moon', 18);
  }

  async function toggleTheme() {
    const dark = document.documentElement.dataset.theme === 'dark';
    S.settings = await api.call('settings:set', { theme: dark ? 'light' : 'dark' });
    applyTheme();
  }

  // ---------------------------------------------------------------------------
  // Toasts
  // ---------------------------------------------------------------------------
  function toast(msg, kind = '') {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.innerHTML = `${icon(kind === 'err' ? 'alert' : kind === 'ok' ? 'check' : 'info', 18)}<div class="msg">${esc(msg)}</div>`;
    $('toasts').appendChild(el);
    setTimeout(() => el.remove(), 5000);
  }

  // ---------------------------------------------------------------------------
  // Connect
  // ---------------------------------------------------------------------------
  function setBusy(busy) {
    S.busy = busy;
    $('btnConnect').disabled = busy;
    $('btnConnect').innerHTML = busy ? '<span class="spin"></span>Connecting' : `${icon('connect', 18)}Connect`;
  }

  function showResult(kind, html) {
    const el = $('result');
    el.className = `result ${kind}`;
    el.innerHTML = `${icon(kind === 'ok' ? 'check' : 'alert', 18)}<div>${html}</div>`;
    el.hidden = false;
  }

  async function connect(e) {
    e.preventDefault();
    if (S.busy) return;
    const address = $('address').value.trim();
    if (!address) {
      $('address').focus();
      return;
    }
    setBusy(true);
    $('status').textContent = `Connecting to ${address}…`;
    try {
      const r = await api.call('vnc:probe', { address });
      showResult('ok', `<b>Found a VNC server</b> at ${esc(r.host)}, port ${r.port} (protocol ${r.version.major}.${r.version.minor}).<br><span class="hint">Viewing the screen comes in the next update.</span>`);
      $('status').textContent = `Found ${r.host}`;
    } catch (err) {
      showResult('err', esc(err.message));
      $('status').textContent = 'Ready';
    } finally {
      setBusy(false);
    }
  }

  // ---------------------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------------------
  async function init() {
    S.settings = await api.call('settings:get');
    const info = await api.call('app:info');
    applyTheme();
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

    $('brandMark').innerHTML = icon('monitor', 16);
    $('homeTile').innerHTML = icon('monitor', 34, '', true);
    $('version').textContent = `v${info.version}`;
    $('address').value = S.settings.lastHost || '';
    $('address').select();
    setBusy(false);

    $('btnTheme').addEventListener('click', toggleTheme);
    $('connectForm').addEventListener('submit', connect);
  }

  window.toast = toast;
  init().catch((err) => toast(err.message || String(err), 'err'));
})();
