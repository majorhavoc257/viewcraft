'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const S = { settings: {}, busy: false, scale: 'fit', fullscreen: false };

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

  const SECURITY_LABEL = { none: 'No password', vnc: 'VNC password', ard: 'Mac login', tls: 'Encrypted', 'tls+vnc': 'Encrypted', 'tls+plain': 'Encrypted', plain: 'Not encrypted', ra2: 'Encrypted', ra2ne: 'Encrypted login', anon: 'Encrypted', 'anon+vnc': 'Encrypted', 'anon+plain': 'Encrypted' };

  async function connect(e, authError) {
    if (e) e.preventDefault();
    if (S.busy && !authError) return;
    const address = $('address').value.trim();
    if (!authError) $('loginUser').value = (S.saved.find((c) => c.address === address) || {}).username || '';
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
      loadSaved();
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
    await api.call('vnc:credentials-reply', { id, cancel, username: $('loginUser').value, password: $('loginPass').value, remember: $('loginRemember').checked });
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
    $('sessionName').textContent = info.title;
    $('fsName').textContent = info.title;
    setScale(info.scale || 'fit', false);
    $('sessionSecurity').textContent = SECURITY_LABEL[info.security] || info.security;
    $('status').textContent = `Connected to ${info.host}, ${info.width} × ${info.height}`;
    fit();
    c.focus();
  }

  function showHome(reason) {
    releaseKeys();
    if (S.fullscreen) api.call('window:fullscreen', { on: false });
    loadSaved();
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

  // "fit" scales the remote screen to the window (down always, up only in full screen);
  // "actual" shows it pixel for pixel with scroll bars.
  function fit() {
    if (!S.session) return;
    const c = canvas();
    const box = $('viewer');
    const actual = S.scale === 'actual';
    box.classList.toggle('actual', actual);
    const pad = S.fullscreen ? 0 : 16;
    const scale = actual ? 1 : Math.min(S.fullscreen ? Infinity : 1, (box.clientWidth - pad) / c.width, (box.clientHeight - pad) / c.height);
    c.style.width = `${Math.floor(c.width * scale)}px`;
    c.style.height = `${Math.floor(c.height * scale)}px`;
  }

  function setScale(mode, save = true) {
    S.scale = mode;
    $('btnScale').innerHTML = icon(mode === 'fit' ? 'actual' : 'fit', 18);
    $('btnScale').title = mode === 'fit' ? 'Show at actual size' : 'Fit to window';
    fit();
    if (save && S.session && S.session.id) api.call('connections:update', { id: S.session.id, scale: mode }).catch(() => {});
  }

  function toggleFullscreen() {
    api.call('window:fullscreen', { on: !S.fullscreen });
  }

  function onFullscreen(on) {
    S.fullscreen = on;
    document.querySelector('.app').classList.toggle('fullscreen', on);
    $('fsBar').hidden = !on;
    $('fsBar').classList.remove('show');
    $('btnFullscreen').innerHTML = icon(on ? 'exitFullscreen' : 'fullscreen', 18);
    setTimeout(fit, 50);
  }

  // In full screen, a bar slides down when the pointer touches the top edge.
  function onFsHover(e) {
    if (!S.fullscreen) return;
    const bar = $('fsBar');
    if (e.clientY <= 2) bar.classList.add('show');
    else if (!bar.contains(e.target) && e.clientY > bar.offsetHeight + 30) bar.classList.remove('show');
  }

  // ---------------------------------------------------------------------------
  // Saved computers
  // ---------------------------------------------------------------------------
  S.saved = [];

  async function loadSaved() {
    S.saved = await api.call('connections:list');
    const grid = $('savedGrid');
    grid.innerHTML = '';
    for (const c of S.saved) {
      const el = document.createElement('div');
      el.className = 'pc';
      el.title = `Connect to ${c.address}`;
      el.innerHTML = `<span class="side-ic">${icon('monitor', 20, '', true)}</span>
        <div class="meta"><div class="name">${esc(c.name || c.address)}</div>
        <div class="addr">${c.hasPassword ? icon('lock', 12) : ''}${esc(c.address)}</div></div>
        <button class="icon-btn edit" title="Edit">${icon('edit', 15)}</button>`;
      el.addEventListener('click', (e) => {
        if (e.target.closest('.edit')) return openEdit(c);
        $('address').value = c.address;
        connect();
      });
      grid.appendChild(el);
    }
    $('saved').hidden = S.saved.length === 0;
  }

  function openEdit(c) {
    S.editing = c;
    $('editIcon').innerHTML = icon('edit', 18);
    $('editName').value = c.name || '';
    $('editAddress').value = c.address;
    $('editUser').value = c.username || '';
    $('editUserField').hidden = !c.username;
    $('editForget').checked = false;
    $('editForgetRow').hidden = !c.hasPassword;
    $('editBackdrop').hidden = false;
    $('editName').focus();
  }

  function closeEdit() {
    $('editBackdrop').hidden = true;
    S.editing = null;
  }

  async function saveEdit(e) {
    e.preventDefault();
    if (!S.editing) return;
    const address = $('editAddress').value.trim();
    if (!address) return $('editAddress').focus();
    await api.call('connections:update', { id: S.editing.id, name: $('editName').value, address, username: $('editUser').value, forgetPassword: $('editForget').checked });
    closeEdit();
    loadSaved();
  }

  async function removeEdit() {
    if (!S.editing) return;
    await api.call('connections:remove', { id: S.editing.id });
    toast(`Removed ${S.editing.name || S.editing.address}.`);
    closeEdit();
    loadSaved();
  }

  // Updates are applied strictly in order; JPEG rectangles decode asynchronously, so they queue.
  S.queue = Promise.resolve();
  function applyOps(ops) {
    S.queue = S.queue.then(() => drawOps(ops)).catch((e) => console.error(e));
  }

  async function drawOps(ops) {
    if (!ctx) return;
    for (const op of ops) {
      if (op.t === 'img') {
        const data = new Uint8ClampedArray(op.data.buffer, op.data.byteOffset, op.data.byteLength);
        ctx.putImageData(new ImageData(data, op.w, op.h), op.x, op.y);
      } else if (op.t === 'jpeg') {
        const bmp = await createImageBitmap(new Blob([op.data], { type: 'image/jpeg' }));
        ctx.drawImage(bmp, op.x, op.y, op.w, op.h);
        bmp.close();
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
    if (!S.session || S.reconnecting) return;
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
    if (!S.session || S.reconnecting || !$('loginBackdrop').hidden || !$('confirmBackdrop').hidden) return;
    const down = e.type === 'keydown';
    e.preventDefault();
    // Ctrl+Alt+Enter is ViewCraft's own shortcut for full screen, so it isn't sent on.
    if (down && e.key === 'Enter' && e.ctrlKey && e.altKey) {
      releaseKeys();
      toggleFullscreen();
      return;
    }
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
    S.reconnecting = null;
    $('lost').hidden = true;
    await api.call('vnc:disconnect');
    showHome();
  }

  // ---------------------------------------------------------------------------
  // Reconnect: when the connection drops, keep the last picture up and try again
  // a few times (after 1, 2, 4, 8 and 15 seconds) before going back home.
  // ---------------------------------------------------------------------------
  const RETRY_DELAYS = [1000, 2000, 4000, 8000, 15000];

  async function onClosed({ reason }) {
    const session = S.session;
    if (!session) return;
    releaseKeys();
    const attempt = { address: session.address };
    S.reconnecting = attempt;
    $('lost').hidden = false;
    let lastError = reason || 'The remote computer closed the connection.';
    for (let i = 0; i < RETRY_DELAYS.length; i++) {
      $('lostText').textContent = `Reconnecting (try ${i + 1} of ${RETRY_DELAYS.length})…`;
      $('status').textContent = lastError;
      await new Promise((r) => setTimeout(r, RETRY_DELAYS[i]));
      if (S.reconnecting !== attempt) return; // cancelled
      try {
        const info = await api.call('vnc:connect', { address: attempt.address, reconnect: true });
        if (S.reconnecting !== attempt) {
          api.call('vnc:disconnect');
          return;
        }
        S.reconnecting = null;
        $('lost').hidden = true;
        showViewer(info);
        toast('Reconnected.', 'ok');
        return;
      } catch (err) {
        lastError = err.message;
        if (err.code === 'AUTH_FAILED' || err.code === 'CANCELLED') break;
      }
    }
    if (S.reconnecting !== attempt) return;
    S.reconnecting = null;
    $('lost').hidden = true;
    showHome(lastError);
  }

  function cancelReconnect() {
    S.reconnecting = null;
    $('lost').hidden = true;
    api.call('vnc:disconnect');
    showHome();
  }

  // ---------------------------------------------------------------------------
  // Yes/no questions from the connection (for example a changed certificate)
  // ---------------------------------------------------------------------------
  function openConfirm(req) {
    S.confirmId = req.id;
    $('confirmIcon').innerHTML = icon('alert', 18);
    $('confirmTitle').textContent = req.title;
    $('confirmText').textContent = req.message;
    $('confirmYes').textContent = req.yes || 'Continue';
    $('confirmNo').textContent = req.no || 'Cancel';
    $('confirmYes').classList.toggle('danger', !!req.danger);
    $('confirmBackdrop').hidden = false;
    $('confirmNo').focus();
  }

  function answerConfirm(yes) {
    if (!S.confirmId) return;
    const id = S.confirmId;
    S.confirmId = null;
    $('confirmBackdrop').hidden = true;
    api.call('vnc:confirm-reply', { id, yes });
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
    loadSaved();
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

    $('btnScale').addEventListener('click', () => setScale(S.scale === 'fit' ? 'actual' : 'fit'));
    $('btnFullscreen').innerHTML = icon('fullscreen', 18);
    $('btnFullscreen').addEventListener('click', toggleFullscreen);
    $('fsExit').innerHTML = `${icon('exitFullscreen', 14)}Exit full screen`;
    $('fsExit').addEventListener('click', toggleFullscreen);
    $('fsCad').addEventListener('click', sendCtrlAltDel);
    $('fsDisconnect').addEventListener('click', disconnect);
    window.addEventListener('pointermove', onFsHover);
    api.onFullscreen(onFullscreen);

    $('editForm').addEventListener('submit', saveEdit);
    $('editCancel').addEventListener('click', closeEdit);
    $('editRemove').addEventListener('click', removeEdit);
    $('editBackdrop').addEventListener('keydown', (e) => e.key === 'Escape' && closeEdit());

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
    api.onClosed(onClosed);
    api.onConfirm(openConfirm);
    $('lostCancel').addEventListener('click', cancelReconnect);
    $('confirmYes').addEventListener('click', () => answerConfirm(true));
    $('confirmNo').addEventListener('click', () => answerConfirm(false));
    $('confirmBackdrop').addEventListener('keydown', (e) => e.key === 'Escape' && answerConfirm(false));
  }

  window.toast = toast;
  init().catch((err) => toast(err.message || String(err), 'err'));
})();
