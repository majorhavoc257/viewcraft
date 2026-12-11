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
    el.innerHTML = `${icon(kind === 'ok' ? 'check' : kind === 'info' ? 'info' : 'alert', 18)}<div>${html}</div>`;
    el.hidden = false;
  }

  const SECURITY_LABEL = { none: 'No password', vnc: 'VNC password', ard: 'Mac login', tls: 'Encrypted', 'tls+vnc': 'Encrypted', 'tls+plain': 'Encrypted', plain: 'Not encrypted' };

  async function connect(e, authError) {
    if (e) e.preventDefault();
    if (S.busy && !authError) return;
    const address = $('address').value.trim();
    if (!address) {
      $('address').focus();
      return;
    }
    setBusy(true);
    $('result').hidden = true;
    $('status').textContent = `Connecting to ${address}…`;
    try {
      const info = await api.call('vnc:connect', { address, authError });
      showViewer(info);
    } catch (err) {
      if (err.code === 'AUTH_FAILED') return connect(null, err.message); // ask again, with the reason
      if (err.code !== 'CANCELLED') showResult('err', esc(err.message));
      $('status').textContent = 'Ready';
    } finally {
      closeLogin();
      setBusy(false);
    }
  }

  // ---------------------------------------------------------------------------
  // Login dialog
  // ---------------------------------------------------------------------------
  function openLogin(req) {
    S.loginId = req.id;
    const mac = req.kind === 'mac';
    $('loginIcon').innerHTML = icon('lock', 18);
    $('loginTitle').textContent = mac ? 'Log in to the Mac' : 'Log in';
    $('loginSub').textContent = mac
      ? `Use a user account on ${req.host}, the same name and password you log in to the Mac with.`
      : req.needUsername
        ? `${req.host} needs a username and password.`
        : `${req.host} needs its VNC password.`;
    $('loginError').textContent = req.error || '';
    $('loginError').hidden = !req.error;
    $('userField').hidden = !req.needUsername;
    $('loginPass').value = '';
    $('loginBackdrop').hidden = false;
    (req.needUsername && !$('loginUser').value ? $('loginUser') : $('loginPass')).focus();
  }

  function closeLogin() {
    $('loginBackdrop').hidden = true;
    S.loginId = null;
  }

  async function answerLogin(cancel) {
    if (!S.loginId) return;
    const id = S.loginId;
    closeLogin();
    await api.call('vnc:credentials-reply', { id, cancel, username: $('loginUser').value, password: $('loginPass').value });
    $('loginPass').value = '';
  }

  // ---------------------------------------------------------------------------
  // Viewer
  // ---------------------------------------------------------------------------
  const canvas = () => $('screen');
  let ctx = null;

  function showViewer(info) {
    S.session = info;
    const c = canvas();
    c.width = info.width;
    c.height = info.height;
    ctx = c.getContext('2d', { alpha: false });
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, c.width, c.height);
    c.style.cursor = 'default';
    document.querySelector('.app').classList.add('connected');
    $('home').hidden = true;
    $('viewer').hidden = false;
    $('sessionBar').hidden = false;
    $('sessionActions').hidden = false;
    $('sessionName').textContent = info.name || info.host;
    $('sessionSecurity').textContent = SECURITY_LABEL[info.security] || info.security;
    $('status').textContent = `Connected to ${info.host}, ${info.width} × ${info.height}`;
    fit();
    c.focus();
  }

  function showHome(reason) {
    releaseKeys();
    S.session = null;
    S.buttons = 0;
    document.querySelector('.app').classList.remove('connected');
    $('viewer').hidden = true;
    $('home').hidden = false;
    $('sessionBar').hidden = true;
    $('sessionActions').hidden = true;
    $('status').textContent = 'Ready';
    if (reason) showResult('err', `<b>Disconnected.</b> ${esc(reason)}`);
    $('address').focus();
  }

  // Scale the remote screen down to fit the window, never up past 100%.
  function fit() {
    if (!S.session) return;
    const c = canvas();
    const box = $('viewer');
    const scale = Math.min(1, (box.clientWidth - 16) / c.width, (box.clientHeight - 16) / c.height);
    c.style.width = `${Math.floor(c.width * scale)}px`;
    c.style.height = `${Math.floor(c.height * scale)}px`;
  }

  function applyOps(ops) {
    if (!ctx) return;
    for (const op of ops) {
      if (op.t === 'img') {
        const data = new Uint8ClampedArray(op.data.buffer, op.data.byteOffset, op.data.byteLength);
        ctx.putImageData(new ImageData(data, op.w, op.h), op.x, op.y);
      } else if (op.t === 'copy') {
        ctx.drawImage(canvas(), op.sx, op.sy, op.w, op.h, op.x, op.y, op.w, op.h);
      } else if (op.t === 'resize') {
        const c = canvas();
        c.width = op.w;
        c.height = op.h;
        S.session.width = op.w;
        S.session.height = op.h;
        $('status').textContent = `Connected to ${S.session.host}, ${op.w} × ${op.h}`;
        fit();
      }
    }
  }

  function setCursor(cur) {
    const c = canvas();
    if (!cur.w || !cur.h) {
      c.style.cursor = 'default';
      return;
    }
    const tmp = document.createElement('canvas');
    tmp.width = cur.w;
    tmp.height = cur.h;
    const data = new Uint8ClampedArray(cur.data.buffer, cur.data.byteOffset, cur.data.byteLength);
    tmp.getContext('2d').putImageData(new ImageData(data, cur.w, cur.h), 0, 0);
    c.style.cursor = `url(${tmp.toDataURL()}) ${cur.hotX} ${cur.hotY}, default`;
  }

  // ---------------------------------------------------------------------------
  // Mouse and keyboard
  // ---------------------------------------------------------------------------
  S.buttons = 0;
  S.keysDown = new Map(); // event.code -> keysym that was sent

  function remotePos(e) {
    const c = canvas();
    const r = c.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * c.width) / r.width, y: ((e.clientY - r.top) * c.height) / r.height };
  }

  // Browser buttons: 1 left, 2 right, 4 middle. VNC: 1 left, 2 middle, 4 right.
  function vncMask(buttons) {
    return (buttons & 1) | ((buttons & 4) >> 1) | ((buttons & 2) << 1);
  }

  function onPointer(e) {
    if (!S.session) return;
    e.preventDefault();
    if (e.type === 'pointerdown') {
      canvas().focus();
      canvas().setPointerCapture(e.pointerId);
    }
    S.buttons = vncMask(e.buttons);
    const p = remotePos(e);
    api.pointer(S.buttons, p.x, p.y);
  }

  // Each wheel notch is a press and release of buttons 4/5 (up/down) or 6/7 (left/right).
  S.wheelX = 0;
  S.wheelY = 0;
  function onWheel(e) {
    if (!S.session) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 1 : 50;
    S.wheelY += e.deltaY / unit;
    S.wheelX += e.deltaX / unit;
    const p = remotePos(e);
    const click = (bit) => {
      api.pointer(S.buttons | bit, p.x, p.y);
      api.pointer(S.buttons, p.x, p.y);
    };
    while (Math.abs(S.wheelY) >= 1) {
      click(S.wheelY < 0 ? 8 : 16);
      S.wheelY -= Math.sign(S.wheelY);
    }
    while (Math.abs(S.wheelX) >= 1) {
      click(S.wheelX < 0 ? 32 : 64);
      S.wheelX -= Math.sign(S.wheelX);
    }
  }

  function onKey(e) {
    if (!S.session || !$('loginBackdrop').hidden) return;
    const down = e.type === 'keydown';
    e.preventDefault();
    if (down) {
      const sym = keysymFor(e);
      if (!sym) return;
      S.keysDown.set(e.code || e.key, sym);
      api.key(true, sym);
    } else {
      const id = e.code || e.key;
      const sym = S.keysDown.get(id) || keysymFor(e);
      S.keysDown.delete(id);
      if (sym) api.key(false, sym);
    }
  }

  // Keys held when the window loses focus would otherwise stay down on the remote computer.
  function releaseKeys() {
    for (const sym of S.keysDown.values()) api.key(false, sym);
    S.keysDown.clear();
  }

  function sendCtrlAltDel() {
    const seq = [KEYSYM.CONTROL_L, KEYSYM.ALT_L, KEYSYM.DELETE];
    seq.forEach((k) => api.key(true, k));
    seq.reverse().forEach((k) => api.key(false, k));
    canvas().focus();
  }

  async function disconnect() {
    await api.call('vnc:disconnect');
    showHome();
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
    $('connectForm').addEventListener('submit', (e) => connect(e));
    $('btnCad').innerHTML = 'Ctrl+Alt+Del';
    $('btnDisconnect').innerHTML = `${icon('close', 14)}Disconnect`;
    $('btnCad').addEventListener('click', sendCtrlAltDel);
    $('btnDisconnect').addEventListener('click', disconnect);

    $('loginForm').addEventListener('submit', (e) => {
      e.preventDefault();
      answerLogin(false);
    });
    $('loginCancel').addEventListener('click', () => answerLogin(true));
    $('loginBackdrop').addEventListener('keydown', (e) => e.key === 'Escape' && answerLogin(true));

    const c = canvas();
    for (const t of ['pointerdown', 'pointerup', 'pointermove']) c.addEventListener(t, onPointer);
    c.addEventListener('wheel', onWheel, { passive: false });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('blur', releaseKeys);
    window.addEventListener('resize', fit);

    api.onCredentials(openLogin);
    api.onUpdate(applyOps);
    api.onCursor(setCursor);
    api.onClosed(({ reason }) => showHome(reason || 'The remote computer closed the connection.'));
  }

  window.toast = toast;
  init().catch((err) => toast(err.message || String(err), 'err'));
})();
