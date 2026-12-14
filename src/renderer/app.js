'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const S = {
    settings: {},
    sessions: [], // open Session objects, in tab order
    active: null, // the Session in front, or null for the home tab
    fullscreen: false,
    saved: [],
    loginQueue: [],
    connecting: new Map(), // sid -> Session not yet in a tab
    login: null,
  };

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  // ---------------------------------------------------------------------------
  // Theme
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
  // Toasts, optionally with a button
  // ---------------------------------------------------------------------------
  function toast(msg, kind = '', action) {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.innerHTML = `${icon(kind === 'err' ? 'alert' : kind === 'ok' ? 'check' : 'info', 18)}<div class="msg">${esc(msg)}</div>`;
    if (action) {
      const b = document.createElement('button');
      b.className = 'btn small';
      b.textContent = action.label;
      b.addEventListener('click', () => {
        el.remove();
        action.run();
      });
      el.appendChild(b);
    }
    $('toasts').appendChild(el);
    setTimeout(() => el.remove(), action ? 9000 : 5000);
  }

  // ---------------------------------------------------------------------------
  // Updates: downloads quietly, then offers a restart. Click the version to check now.
  // ---------------------------------------------------------------------------
  function showUpdate(u) {
    const badge = $('version');
    if (!u) return;
    if (u.state === 'checking') badge.textContent = 'Checking…';
    else if (u.state === 'downloading') badge.textContent = `Updating ${u.percent || 0}%`;
    else badge.textContent = `v${S.version}`;
    if (u.state === 'ready' && S.readyShown !== u.version) {
      S.readyShown = u.version;
      badge.textContent = `v${u.version} ready`;
      toast(`ViewCraft ${u.version} is ready.`, 'ok', { label: 'Restart to update', run: () => api.call('update:install') });
    }
    if (!S.manualUpdate) return;
    if (u.state === 'none') {
      S.manualUpdate = false;
      toast(`You have the latest version (${S.version}).`, 'ok');
    } else if (u.state === 'error') {
      S.manualUpdate = false;
      toast(u.message, 'err');
    } else if (u.state === 'downloading' || u.state === 'ready') S.manualUpdate = false;
  }

  const SECURITY_LABEL = {
    webrtc: 'End-to-end encrypted', none: 'No password', vnc: 'VNC password', ard: 'Mac login', plain: 'Not encrypted', ra2ne: 'Encrypted login',
    tls: 'Encrypted', 'tls+vnc': 'Encrypted', 'tls+plain': 'Encrypted', ra2: 'Encrypted', anon: 'Encrypted', 'anon+vnc': 'Encrypted', 'anon+plain': 'Encrypted',
  };

  // ---------------------------------------------------------------------------
  // Tabs: Home, then one per open computer
  // ---------------------------------------------------------------------------
  function renderTabs() {
    const tabs = $('tabs');
    tabs.innerHTML = '';
    const home = document.createElement('button');
    home.className = `tab home-tab ${S.active ? '' : 'on'}`;
    home.title = 'Home';
    home.innerHTML = icon('home', 16);
    home.addEventListener('click', () => activate(null));
    tabs.appendChild(home);
    for (const s of S.sessions) {
      const t = document.createElement('div');
      t.className = `tab ${S.active === s ? 'on' : ''} ${s.reconnecting ? 'lost' : ''}`;
      t.title = s.address;
      t.innerHTML = `<span class="tab-dot"></span><span class="tab-name">${esc(s.title)}</span><button class="tab-x" title="Disconnect">${icon('close', 12)}</button>`;
      t.addEventListener('click', (e) => (e.target.closest('.tab-x') ? closeSession(s) : activate(s)));
      t.addEventListener('auxclick', (e) => e.button === 1 && closeSession(s));
      tabs.appendChild(t);
    }
  }

  function activate(s) {
    if (S.active && S.active !== s) S.active.show(false);
    S.active = s;
    $('home').hidden = !!s;
    $('viewers').hidden = !s;
    $('sessionActions').hidden = !s;
    document.body.classList.toggle('in-session', !!s);
    if (s) {
      s.show(true);
      syncToolbar();
    } else {
      if (S.fullscreen) api.call('window:fullscreen', { on: false });
      $('stats').textContent = '';
      $('pathBadge').hidden = true;
      $('status').textContent = S.sessions.length ? `${S.sessions.length} open` : 'Ready';
      loadSaved();
      $('address').focus();
    }
    api.call('session:activate', { sid: s ? s.sid : null });
    renderTabs();
  }

  function syncToolbar() {
    const s = S.active;
    if (!s || !s.info) return;
    $('quality').value = s.info.quality || 'balanced';
    $('btnViewOnly').innerHTML = icon(s.viewOnly ? 'eyeOff' : 'eye', 18);
    $('btnViewOnly').classList.toggle('on', s.viewOnly);
    $('btnViewOnly').title = s.viewOnly ? 'View only is on: click to control again' : 'View only (stop sending mouse and keyboard)';
    $('btnScale').innerHTML = icon(s.scale === 'fit' ? 'actual' : 'fit', 18);
    $('btnScale').title = s.scale === 'fit' ? 'Show at actual size' : 'Fit to window';
    $('btnScreens').hidden = (s.isVideo ? (s.remoteScreens || { list: [] }).list : s.screens).length < 2;
    $('btnRecord').innerHTML = icon(s.recording ? 'stop' : 'record', 18);
    $('btnRecord').classList.toggle('rec', !!s.recording);
    $('btnFiles').hidden = !s.info.ssh && !s.isVideo;
    $('btnFiles').title = s.isVideo ? 'Files on this PC' : 'Files (over SSH)';
    $('btnSound').hidden = !s.isVideo;
    $('btnSound').innerHTML = icon(s.sound ? 'sound' : 'soundOff', 18);
    $('btnSound').classList.toggle('on', !!s.sound);
    $('btnSound').title = s.sound ? "Sound is on: click to mute the other PC" : "Play the other PC's sound here";
    $('fsName').textContent = s.title;
    showStats(s);
  }

  function showStats(s) {
    if (S.active !== s || !s.info) return;
    const parts = [`${s.info.width} × ${s.info.height}`, `${s.fps} fps`, s.kbps >= 1000 ? `${(s.kbps / 1000).toFixed(1)} Mb/s` : `${s.kbps} kb/s`];
    if (s.rtt !== null && s.rtt !== undefined) parts.push(`${s.rtt} ms`);
    $('stats').textContent = parts.join(' · ');
    const badge = $('pathBadge');
    badge.hidden = !s.path;
    badge.textContent = s.path || '';
    badge.className = `pill path ${s.path === 'Relayed' ? 'relayed' : 'direct'}`;
    badge.title = s.path === 'Relayed' ? 'Going through your relay server (still end-to-end encrypted)' : 'Straight between the two PCs';
    $('status').textContent = `${s.viewOnly ? 'Viewing' : 'Connected to'} ${s.isVideo ? s.title : s.info.host} · ${SECURITY_LABEL[s.info.security] || s.info.security}${s.info.ssh ? ' · via SSH' : ''}${s.recording ? ` · Recording ${fmtTime(Date.now() - s.recording.started)}` : ''}`;
  }

  const fmtTime = (ms) => {
    const t = Math.floor(ms / 1000);
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  };

  // ---------------------------------------------------------------------------
  // Connecting
  // ---------------------------------------------------------------------------
  function setBusy(busy) {
    $('btnConnect').disabled = busy;
    $('btnConnect').innerHTML = busy ? '<span class="spin"></span>Connecting' : `${icon('connect', 18)}Connect`;
  }

  function showResult(kind, html) {
    const el = $('result');
    el.className = `result ${kind}`;
    el.innerHTML = `${icon(kind === 'ok' ? 'check' : kind === 'info' ? 'info' : 'alert', 18)}<div>${html}</div>`;
    el.hidden = false;
  }

  const hooks = {
    isFullscreen: () => S.fullscreen,
    onStats: (s) => showStats(s),
    onCancelReconnect: (s) => closeSession(s),
    // Messages from a ViewCraft PC: its monitors, sound state, problems.
    onRemote: (s, m) => {
      if (m.t === 'audio' && m.error) toast(m.error, 'err');
      if (m.t === 'notice') toast(m.text, 'err');
      if (S.active === s) syncToolbar();
    },
    onDropped: (s, reason) => {
      api.call('session:disconnect', { sid: s.sid }).catch(() => {});
      onClosed({ sid: s.sid, reason });
    },
  };

  async function openComputer(address, kind = 'vnc') {
    address = String(address || '').trim();
    if (kind === 'remote' && /^[\d\s-]+$/.test(address) && address.replace(/\D/g, '').length === 9) address = fmtId(address.replace(/\D/g, ''));
    if (!address) return $('address').focus();
    const existing = S.sessions.find((x) => x.address === address && x.kind === kind);
    if (existing) return activate(existing);
    const s = new Session(address, hooks, kind);
    $('viewers').appendChild(s.el);
    S.connecting.set(s.sid, s);
    setBusy(true);
    $('result').hidden = true;
    $('status').textContent = `Connecting to ${address}…`;
    let authError;
    for (;;) {
      try {
        await s.connect(authError);
        break;
      } catch (err) {
        if (err.code === 'AUTH_FAILED') {
          authError = err.message; // ask again, with the reason
          continue;
        }
        S.connecting.delete(s.sid);
        s.destroy();
        setBusy(false);
        $('status').textContent = 'Ready';
        if (err.code !== 'CANCELLED') {
          showResult('err', esc(err.message));
          const saved = S.saved.find((c) => c.address === address && c.kind === kind);
          if (saved && saved.mac && /reach|answer|refused/i.test(err.message)) {
            toast(`${saved.name || address} may be asleep.`, '', { label: 'Wake it up', run: () => wake(saved) });
          }
        }
        return;
      }
    }
    setBusy(false);
    $('result').hidden = true;
    S.connecting.delete(s.sid);
    S.sessions.push(s);
    s.thumbTimer = setInterval(() => saveThumb(s), 60000);
    setTimeout(() => saveThumb(s), 3000);
    activate(s);
  }

  async function closeSession(s, reason) {
    if (s.recording) await stopRecording(s);
    saveThumb(s);
    await api.call('session:disconnect', { sid: s.sid });
    const i = S.sessions.indexOf(s);
    if (i >= 0) S.sessions.splice(i, 1);
    s.destroy();
    if (S.active === s) activate(S.sessions[Math.min(i, S.sessions.length - 1)] || null);
    else renderTabs();
    if (reason) {
      if (!S.active) showResult('err', `<b>Disconnected from ${esc(s.title)}.</b> ${esc(reason)}`);
      else toast(`Disconnected from ${s.title}. ${reason}`, 'err');
    }
  }

  function saveThumb(s) {
    if (!s.info || !s.info.id) return;
    const dataUrl = s.thumbnail();
    if (dataUrl) api.call('thumbs:save', { id: s.info.id, dataUrl }).catch(() => {});
  }

  // When a connection drops, keep the last picture up and retry after 1, 2, 4, 8 and 15 seconds.
  const RETRY_DELAYS = [1000, 2000, 4000, 8000, 15000];
  async function onClosed({ sid, reason, final }) {
    const s = S.sessions.find((x) => x.sid === sid);
    if (!s || s.reconnecting) return;
    s.releaseKeys();
    // The other side hung up on purpose (or said no): don't knock again.
    if (final) return closeSession(s, reason);
    const attempt = {};
    s.reconnecting = attempt;
    renderTabs();
    let lastError = reason || 'The remote computer closed the connection.';
    for (let i = 0; i < RETRY_DELAYS.length; i++) {
      s.showLost(`Reconnecting (try ${i + 1} of ${RETRY_DELAYS.length})…`);
      await new Promise((r) => setTimeout(r, RETRY_DELAYS[i]));
      if (s.reconnecting !== attempt) return;
      try {
        await s.connect();
        if (s.reconnecting !== attempt) return api.call('session:disconnect', { sid: s.sid });
        s.reconnecting = null;
        s.showLost(null);
        renderTabs();
        if (S.active === s) {
          api.call('session:activate', { sid: s.sid });
          syncToolbar();
        }
        toast(`Reconnected to ${s.title}.`, 'ok');
        return;
      } catch (err) {
        lastError = err.message;
        if (err.code === 'AUTH_FAILED' || err.code === 'CANCELLED') break;
      }
    }
    if (s.reconnecting !== attempt) return;
    s.reconnecting = null;
    closeSession(s, lastError);
  }

  // ---------------------------------------------------------------------------
  // Login and yes/no dialogs (several connections can ask at once, so they queue)
  // ---------------------------------------------------------------------------
  function queueLogin(req) {
    S.loginQueue.push(req);
    if (!S.login) nextLogin();
  }

  function nextLogin() {
    const req = S.loginQueue.shift();
    S.login = req || null;
    if (!req) return ($('loginBackdrop').hidden = true);
    const mac = req.kind === 'mac';
    const ssh = req.kind === 'ssh';
    const un = req.kind === 'unattended';
    $('loginIcon').innerHTML = icon('lock', 18);
    $('loginTitle').textContent = ssh ? 'SSH login' : mac ? 'Log in to the Mac' : un ? 'Unattended access' : 'Log in';
    $('loginCancel').textContent = un ? 'Ask instead' : 'Cancel';
    $('loginSubmit').textContent = un ? 'Connect' : 'Log in';
    $('loginSub').textContent = un
      ? `${req.host} has unattended access. Type its password to connect now, or click Ask instead to have someone there allow you.`
      : ssh
      ? `Log in to ${req.host} over SSH to open the tunnel.`
      : mac
        ? `Use a user account on ${req.host}, the same name and password you log in to the Mac with.`
        : req.needUsername
          ? `${req.host} needs a username and password.`
          : `${req.host} needs its VNC password.`;
    $('loginError').textContent = req.error || '';
    $('loginError').hidden = !req.error;
    $('userField').hidden = !req.needUsername;
    $('loginRememberRow').hidden = ssh;
    const saved = S.saved.find((c) => c.address && req.host && c.address.startsWith(req.host));
    if (req.needUsername && !$('loginUser').value && saved) $('loginUser').value = (ssh ? saved.ssh && saved.ssh.username : saved.username) || '';
    if (ssh && req.username) $('loginUser').value = req.username;
    $('loginPass').value = '';
    $('loginBackdrop').hidden = false;
    (req.needUsername && !$('loginUser').value ? $('loginUser') : $('loginPass')).focus();
  }

  async function answerLogin(cancel) {
    const req = S.login;
    if (!req) return;
    await api.call('session:credentials-reply', { id: req.id, cancel, username: $('loginUser').value, password: $('loginPass').value, remember: $('loginRemember').checked });
    $('loginPass').value = '';
    nextLogin();
  }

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
    api.call('session:confirm-reply', { id, yes });
  }

  // ---------------------------------------------------------------------------
  // Home: "This PC" (Share this PC) and which kind of computer the connect box opens
  // ---------------------------------------------------------------------------
  const KIND_TEXT = {
    vnc: { placeholder: 'raspberrypi.local or 192.168.1.20', hint: 'Add <b>:1</b> for display 1 (port 5901), or <b>::5905</b> for an exact port.', sub: 'Type the name or IP address of a computer running a VNC server, such as a Raspberry Pi, a Mac with Screen Sharing on, or a Windows PC.' },
    remote: { placeholder: '123 456 789 or 192.168.1.20', hint: 'The other PC needs ViewCraft open with <b>Share this PC</b> turned on. Someone there clicks Allow.', sub: 'Type the ID of a PC running ViewCraft (from anywhere, through your server), or its address on your home network.' },
  };

  function setConnectKind(kind) {
    S.connectKind = KIND_TEXT[kind] ? kind : 'vnc';
    for (const b of document.querySelectorAll('#kindSwitch button')) b.classList.toggle('on', b.dataset.kind === S.connectKind);
    const t = KIND_TEXT[S.connectKind];
    $('address').placeholder = t.placeholder;
    $('connectHint').innerHTML = t.hint;
    $('connectSub').textContent = t.sub;
    if (S.settings.lastKind !== S.connectKind) api.call('settings:set', { lastKind: S.connectKind }).then((st) => (S.settings = st)).catch(() => {});
  }

  const fmtId = (id) => String(id || '').replace(/^(\d{3})(\d{3})(\d{3})$/, '$1 $2 $3');

  function showHost(st) {
    if (!st) return;
    S.host = st;
    const sv = st.server || { configured: false };
    $('btnServer').innerHTML = `${icon('settings', 14)}${sv.configured ? 'Server' : 'Set up server'}`;
    $('thisPcId').hidden = !sv.configured || !sv.id;
    if (sv.id) {
      const state = sv.state === 'online' ? 'online' : sv.state === 'error' ? 'error' : '';
      const label = sv.state === 'online' ? (st.sharing ? 'online' : 'online, sharing off') : sv.state === 'error' ? 'offline' : 'connecting…';
      $('thisPcId').innerHTML = `${esc(fmtId(sv.id))}<span class="muted"><span class="dot-state ${state}"></span>${label}</span>`;
    }
    $('thisPcName').textContent = st.name;
    $('shareToggle').checked = st.sharing;
    $('thisPc').classList.toggle('sharing', st.sharing && st.listening);
    let line;
    if (!st.sharing) line = st.unattended ? 'Turn on to let your other PCs connect to this one.' : 'Turn on to let your other PCs connect to this one. You approve every connection.';
    else if (st.error) line = st.error;
    else if (!st.listening) line = 'Starting…';
    else line = `Others on your network connect to ${st.addresses.length ? st.addresses.map(esc).join(' or ') : 'this PC'}`;
    $('thisPcLine').innerHTML = st.sharing && st.listening && st.addresses.length ? `Others on your network connect to <b>${st.addresses.map(esc).join('</b> or <b>')}</b>` : esc(line);
    $('thisPcKey').textContent = `Key ${st.fingerprint}`;
    $('btnUnattended').innerHTML = `${icon('lock', 14)}${st.unattended ? 'Unattended: on' : 'Unattended access'}`;
    $('btnUnattended').classList.toggle('on', !!st.unattended);
    const warn = (st.sharing && st.control) || (sv.configured && sv.state === 'error' ? `Server: ${sv.error}` : '');
    $('thisPcWarn').hidden = !warn;
    $('thisPcWarn').textContent = warn || '';
    const p = st.peer;
    $('thisPcPeer').hidden = !p;
    if (p) $('thisPcPeerText').textContent = p.state === 'connected' ? `${p.name} is connected` : `${p.name} is connecting…`;
  }

  function openUnattended() {
    const on = !!(S.host && S.host.unattended);
    $('unattendedIcon').innerHTML = icon('lock', 18);
    $('unattendedPass').value = '';
    $('unattendedPass2').value = '';
    $('unattendedPassLabel').textContent = on ? 'New password (leave empty to keep the current one)' : 'Password';
    $('unattendedLogin').checked = on ? !!S.host.startAtLogin : true;
    $('unattendedOff').hidden = !on;
    $('unattendedError').hidden = true;
    $('unattendedBackdrop').hidden = false;
    $('unattendedPass').focus();
  }

  async function saveUnattended(e) {
    e.preventDefault();
    const on = !!(S.host && S.host.unattended);
    const pw = $('unattendedPass').value;
    const fail = (m) => {
      $('unattendedError').hidden = false;
      $('unattendedError').textContent = m;
    };
    if (pw || !on) {
      if (pw.length < 8) return fail('Use at least 8 characters.');
      if (pw !== $('unattendedPass2').value) return fail("The two passwords don't match.");
    }
    try {
      showHost(await api.call('host:unattended', { password: pw || undefined, startAtLogin: $('unattendedLogin').checked }));
      $('unattendedBackdrop').hidden = true;
      toast(on && !pw ? 'Saved.' : 'Unattended access is on. Connect from your other PCs with this password.', 'ok');
    } catch (err) {
      fail(err.message);
    }
  }

  async function unattendedOff() {
    showHost(await api.call('host:unattended', { off: true }));
    $('unattendedBackdrop').hidden = true;
    toast('Unattended access is off. Someone at this PC has to allow each connection again.');
  }

  function openServer() {
    const sv = (S.host && S.host.server) || {};
    $('serverIcon').innerHTML = icon('settings', 18);
    $('serverUrl').value = sv.url ? sv.url.replace(/^wss:\/\//, '').replace(/\/$/, '') : '';
    $('serverEnroll').value = '';
    $('serverRelay').checked = !!sv.relayOnly;
    $('serverError').hidden = !(sv.configured && sv.state === 'error');
    $('serverError').textContent = sv.error || '';
    $('serverBackdrop').hidden = false;
    $('serverUrl').focus();
  }

  async function saveServer(e) {
    e.preventDefault();
    const enroll = $('serverEnroll').value.trim();
    try {
      showHost(await api.call('server:set', { url: $('serverUrl').value, enroll: enroll || undefined, relayOnly: $('serverRelay').checked }));
      $('serverBackdrop').hidden = true;
      toast($('serverUrl').value.trim() ? 'Connecting to your server…' : 'Server turned off.', 'ok');
    } catch (err) {
      $('serverError').hidden = false;
      $('serverError').textContent = err.message;
    }
  }

  // ---------------------------------------------------------------------------
  // Home: saved computers, with a picture of each screen from last time
  // ---------------------------------------------------------------------------
  async function loadSaved() {
    S.saved = await api.call('connections:list');
    const grid = $('savedGrid');
    grid.innerHTML = '';
    for (const c of S.saved) {
      const open = S.sessions.some((s) => s.address === c.address && s.kind === c.kind);
      const el = document.createElement('div');
      el.className = 'pc';
      el.title = `Connect to ${c.address}`;
      el.innerHTML = `<div class="thumb">${c.thumb ? `<img src="${c.thumb}" alt="" />` : icon('monitor', 34, '', true)}${open ? '<span class="pill live">Open</span>' : ''}</div>
        <div class="pc-foot"><div class="meta"><div class="name">${esc(c.name || c.address)}</div>
        <div class="addr">${c.hasPassword ? icon('lock', 12) : ''}${c.kind === 'remote' ? `<span class="tag vc">ViewCraft</span>` : ''}${c.ssh ? `<span class="tag">SSH</span>` : ''}${esc(c.address)}</div></div>
        <button class="icon-btn more" title="More">${icon('more', 16)}</button></div>`;
      el.addEventListener('click', (e) => {
        if (e.target.closest('.more')) return cardMenu(e.target.closest('.more'), c);
        openComputer(c.address, c.kind);
      });
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        cardMenu({ getBoundingClientRect: () => ({ left: e.clientX, bottom: e.clientY }) }, c);
      });
      grid.appendChild(el);
    }
    $('emptySaved').hidden = S.saved.length > 0;
  }

  function cardMenu(anchor, c) {
    showMenu(anchor, [
      { label: 'Connect', icon: 'connect', action: () => openComputer(c.address, c.kind) },
      { label: 'Edit', icon: 'edit', action: () => openEdit(c) },
      c.mac ? { label: 'Wake up', icon: 'power', action: () => wake(c) } : null,
      '-',
      { label: 'Remove', icon: 'trash', danger: true, action: () => removeComputer(c) },
    ]);
  }

  async function wake(c) {
    try {
      await api.call('wol:wake', { mac: c.mac, address: c.address });
      toast(`Sent a wake-up signal to ${c.name || c.address}. It can take a minute to start.`, 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function removeComputer(c) {
    await api.call('connections:remove', { id: c.id });
    toast(`Removed ${c.name || c.address}.`);
    loadSaved();
  }

  function openEdit(c) {
    S.editing = c;
    $('editIcon').innerHTML = icon('edit', 18);
    $('editName').value = c.name || '';
    $('editAddress').value = c.address;
    $('editUser').value = c.username || '';
    $('editUserField').hidden = !c.username;
    $('editMac').value = c.mac || '';
    $('editSsh').checked = !!c.ssh;
    $('sshFields').hidden = !c.ssh;
    $('editSshRow').hidden = c.kind === 'remote'; // ViewCraft PCs don't use SSH
    $('editSshHost').value = c.ssh && (c.ssh.host !== hostOf(c.address) || c.ssh.port !== 22) ? `${c.ssh.host}${c.ssh.port !== 22 ? `:${c.ssh.port}` : ''}` : '';
    $('editSshUser').value = (c.ssh && c.ssh.username) || '';
    $('editForget').checked = false;
    $('editForgetRow').hidden = !c.hasPassword;
    $('editBackdrop').hidden = false;
    $('editName').focus();
  }

  const hostOf = (address) => {
    const m = String(address).match(/^\[([^\]]+)\]/);
    if (m) return m[1];
    return String(address).replace(/:+\d+$/, '');
  };

  function closeEdit() {
    $('editBackdrop').hidden = true;
    S.editing = null;
  }

  async function saveEdit(e) {
    e.preventDefault();
    if (!S.editing) return;
    const address = $('editAddress').value.trim();
    if (!address) return $('editAddress').focus();
    const mac = $('editMac').value.trim();
    if (mac && !/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(mac)) {
      toast('That MAC address doesn\'t look right. It should be six pairs, like b8:27:eb:12:34:56.', 'err');
      return $('editMac').focus();
    }
    const ssh = $('editSsh').checked ? { host: $('editSshHost').value.trim() || hostOf(address), username: $('editSshUser').value.trim() } : null;
    if (ssh && !ssh.username) {
      toast('Type the SSH username.', 'err');
      return $('editSshUser').focus();
    }
    await api.call('connections:update', { id: S.editing.id, name: $('editName').value, address, username: $('editUser').value, mac, ssh, forgetPassword: $('editForget').checked });
    closeEdit();
    loadSaved();
  }

  async function importFiles() {
    try {
      const r = await api.call('import:vnc');
      if (!r) return;
      toast(r.added ? `Imported ${r.added} computer${r.added === 1 ? '' : 's'}${r.skipped ? ` (${r.skipped} already saved)` : ''}.` : 'No new computers found in those files.', r.added ? 'ok' : '');
      loadSaved();
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  // ---------------------------------------------------------------------------
  // Toolbar actions for the computer in front
  // ---------------------------------------------------------------------------
  function setScale(mode) {
    const s = S.active;
    if (!s) return;
    s.scale = mode;
    s.fit();
    syncToolbar();
    api.call('connections:update', { id: s.info.id, scale: mode }).catch(() => {});
  }

  function toggleViewOnly() {
    const s = S.active;
    if (!s) return;
    s.setViewOnly(!s.viewOnly);
    s.info.viewOnly = s.viewOnly;
    syncToolbar();
    api.call('connections:update', { id: s.info.id, viewOnly: s.viewOnly }).catch(() => {});
    toast(s.viewOnly ? 'View only: your mouse and keyboard aren\'t sent.' : 'You\'re in control again.');
  }

  function setQuality(preset) {
    const s = S.active;
    if (!s) return;
    s.info.quality = preset;
    api.call('session:quality', { sid: s.sid, preset });
  }

  function screensMenu(anchor) {
    const s = S.active;
    if (!s) return;
    if (s.isVideo) {
      // A ViewCraft PC sends one monitor at a time; pick which.
      const r = s.remoteScreens || { list: [], current: 0 };
      return showMenu(
        anchor,
        r.list.map((sc, i) => ({ label: `Monitor ${i + 1}${sc.primary ? ' (main)' : ''} · ${sc.w} × ${sc.h}`, checked: r.current === i, action: () => s.pickRemoteScreen(i) })),
      );
    }
    showMenu(anchor, [
      { label: 'All monitors', checked: s.screen === 'all', action: () => setScreen('all') },
      ...s.screens.map((sc, i) => ({ label: `Monitor ${i + 1} (${sc.w} × ${sc.h})`, checked: s.screen === i, action: () => setScreen(i) })),
    ]);
  }

  function setScreen(v) {
    const s = S.active;
    s.screen = v;
    s.fit();
    api.call('connections:update', { id: s.info.id, screen: String(v) }).catch(() => {});
  }

  function toggleFullscreen() {
    if (!S.active && !S.fullscreen) return;
    api.call('window:fullscreen', { on: !S.fullscreen });
  }

  function onFullscreen(on) {
    S.fullscreen = on;
    $('app').classList.toggle('fullscreen', on);
    $('fsBar').hidden = !on;
    $('fsBar').classList.remove('show');
    $('btnFullscreen').innerHTML = icon(on ? 'exitFullscreen' : 'fullscreen', 18);
    setTimeout(() => S.active && S.active.fit(), 50);
  }

  function onFsHover(e) {
    if (!S.fullscreen) return;
    const bar = $('fsBar');
    if (e.clientY <= 2) bar.classList.add('show');
    else if (!bar.contains(e.target) && !document.querySelector('.menu') && e.clientY > bar.offsetHeight + 30) bar.classList.remove('show');
  }

  async function screenshot() {
    const s = S.active;
    if (!s) return;
    const blob = await s.pngBlob();
    const file = await api.call('files:save', { kind: 'screenshot', name: s.title, ext: 'png', data: new Uint8Array(await blob.arrayBuffer()) });
    toast('Screenshot saved.', 'ok', { label: 'Show', run: () => api.call('files:show', { file }) });
  }

  async function toggleRecording() {
    const s = S.active;
    if (!s) return;
    if (s.recording) return stopRecording(s);
    s.startRecording();
    syncToolbar();
    toast('Recording. Click the stop button to finish.');
  }

  async function stopRecording(s) {
    const blob = await s.stopRecording();
    if (S.active === s) syncToolbar();
    if (!blob) return;
    const file = await api.call('files:save', { kind: 'recording', name: s.title, ext: 'webm', data: new Uint8Array(await blob.arrayBuffer()) });
    toast('Recording saved.', 'ok', { label: 'Show', run: () => api.call('files:show', { file }) });
  }

  // ---------------------------------------------------------------------------
  // Keys: built-in combinations plus your own
  // ---------------------------------------------------------------------------
  const K = {
    ctrl: 0xffe3, alt: 0xffe9, shift: 0xffe1, win: 0xffeb, del: 0xffff, esc: 0xff1b, tab: 0xff09, f4: 0xffc1,
    space: 0x20, print: 0xff61, d: 0x64, l: 0x6c, q: 0x71, r: 0x72, e: 0x65,
  };
  const BUILTIN = [
    { header: 'Windows and Linux' },
    { label: 'Ctrl+Alt+Del', keys: [K.ctrl, K.alt, K.del] },
    { label: 'Ctrl+Shift+Esc (Task Manager)', keys: [K.ctrl, K.shift, K.esc] },
    { label: 'Windows key', keys: [K.win] },
    { label: 'Win+D (desktop)', keys: [K.win, K.d] },
    { label: 'Win+L (lock)', keys: [K.win, K.l] },
    { label: 'Win+R (run)', keys: [K.win, K.r] },
    { label: 'Alt+Tab', keys: [K.alt, K.tab] },
    { label: 'Alt+F4', keys: [K.alt, K.f4] },
    { label: 'Print Screen', keys: [K.print] },
    { header: 'Mac' },
    { label: 'Cmd+Tab', keys: [K.win, K.tab] },
    { label: 'Cmd+Space (Spotlight)', keys: [K.win, K.space] },
    { label: 'Cmd+Q', keys: [K.win, K.q] },
    { label: 'Cmd+Option+Esc (Force Quit)', keys: [K.win, K.alt, K.esc] },
  ];

  function keysMenu(anchor) {
    const s = S.active;
    if (!s) return;
    const custom = S.settings.shortcuts || [];
    showMenu(anchor, [
      ...BUILTIN.map((b) => (b.header ? b : { label: b.label, icon: 'keyboard', action: () => s.sendCombo(b.keys) })),
      custom.length ? { header: 'Your shortcuts' } : null,
      ...custom.map((c, i) => ({ label: c.label, icon: 'star', action: () => s.sendCombo(c.keys), remove: () => removeShortcut(i) })),
      '-',
      { label: 'Add a shortcut…', icon: 'add', action: openShortcutDialog },
    ]);
  }

  function openShortcutDialog() {
    S.recording = { keys: [], names: [] };
    $('shortcutIcon').innerHTML = icon('keyboard', 18);
    $('shortcutKeys').textContent = 'Press keys…';
    $('shortcutName').value = '';
    $('shortcutBackdrop').hidden = false;
    $('shortcutKeys').focus();
  }

  function recordShortcutKey(e) {
    if (e.key === 'Tab' && !S.recording.keys.length) return; // let Tab move focus
    e.preventDefault();
    if (e.repeat) return;
    const sym = keysymFor(e);
    if (!sym || S.recording.keys.includes(sym)) return;
    if (S.recording.done) S.recording = { keys: [], names: [] };
    S.recording.keys.push(sym);
    S.recording.names.push(e.key === ' ' ? 'Space' : e.key === 'Meta' ? 'Win' : e.key === 'Control' ? 'Ctrl' : e.key.length === 1 ? e.key.toUpperCase() : e.key);
    $('shortcutKeys').textContent = S.recording.names.join('+');
    if (!$('shortcutName').dataset.touched) $('shortcutName').value = S.recording.names.join('+');
  }

  async function saveShortcut(e) {
    e.preventDefault();
    if (!S.recording || !S.recording.keys.length) return $('shortcutKeys').focus();
    const list = [...(S.settings.shortcuts || []), { label: $('shortcutName').value.trim() || S.recording.names.join('+'), keys: S.recording.keys }];
    S.settings = await api.call('settings:set', { shortcuts: list });
    $('shortcutBackdrop').hidden = true;
    S.recording = null;
    toast('Shortcut added to the keys menu.', 'ok');
  }

  async function removeShortcut(i) {
    const list = (S.settings.shortcuts || []).filter((_, k) => k !== i);
    S.settings = await api.call('settings:set', { shortcuts: list });
  }

  // ---------------------------------------------------------------------------
  // Files over SFTP (for computers set to connect through SSH)
  // ---------------------------------------------------------------------------
  // ViewCraft PCs: the same dialog, over the WebRTC connection (Windows paths, Up from "parent").
  async function openFiles(path) {
    const s = S.active;
    if (!s) return;
    S.filesFor = s;
    $('filesIcon').innerHTML = icon('folder', 18);
    $('filesTitle').textContent = `Files on ${s.title}`;
    $('filesBackdrop').hidden = false;
    try {
      const r = s.isVideo ? await s.remoteFiles.list(path) : await api.call('files:list', { sid: s.sid, path });
      const join = (name) => (s.isVideo ? `${r.path.replace(/[\\/]$/, '')}${r.sep || '\\'}${name}` : `${r.path.replace(/\/$/, '')}/${name}`);
      S.filesPath = r.path;
      S.filesParent = s.isVideo ? r.parent || '' : r.path.replace(/\/[^/]+\/?$/, '') || '/';
      $('filesPath').textContent = r.path;
      const rows = r.entries
        .map((f, i) => `<tr class="clickable" data-i="${i}"><td>${icon(f.dir ? 'folder' : 'file', 16)}</td><td>${esc(f.name)}</td><td class="num">${f.dir ? '' : fmtSize(f.size)}</td><td class="num">${new Date(f.mtime * 1000).toLocaleString()}</td></tr>`)
        .join('');
      $('filesList').innerHTML = `<table><thead><tr><th></th><th>Name</th><th class="num">Size</th><th class="num">Modified</th></tr></thead><tbody>${rows}</tbody></table>`;
      $('filesList').querySelectorAll('tr[data-i]').forEach((tr) =>
        tr.addEventListener('dblclick', async () => {
          const f = r.entries[Number(tr.dataset.i)];
          if (f.dir) return openFiles(join(f.name));
          try {
            if (s.isVideo) toast(`Downloading ${f.name}…`);
            const file = s.isVideo ? await s.remoteFiles.download(join(f.name)) : await api.call('files:download', { sid: s.sid, path: join(f.name) });
            if (file) toast(`Downloaded ${f.name}.`, 'ok', { label: 'Show', run: () => api.call('files:show', { file }) });
          } catch (err) {
            toast(err.message, 'err');
          }
        })
      );
    } catch (err) {
      $('filesList').innerHTML = `<p class="hint pad">${esc(err.message)}</p>`;
    }
  }

  const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(1)} GB`);

  async function uploadPaths(s, paths, dir) {
    if (!paths.length) return;
    toast(`Uploading ${paths.length} file${paths.length === 1 ? '' : 's'}…`);
    try {
      let where;
      if (s.isVideo) {
        let last = '';
        for (const p of paths) last = (await s.remoteFiles.upload(p, dir)) || last;
        where = last.replace(/[\\/][^\\/]+$/, '');
      } else {
        where = (await api.call('files:upload', { sid: s.sid, paths, dir })).dir;
      }
      toast(`Uploaded to ${where}.`, 'ok');
      if (!$('filesBackdrop').hidden && S.filesFor === s) openFiles(where);
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  // ---------------------------------------------------------------------------
  // Keyboard routing
  // ---------------------------------------------------------------------------
  function dialogOpen() {
    return ['loginBackdrop', 'confirmBackdrop', 'editBackdrop', 'shortcutBackdrop', 'filesBackdrop', 'serverBackdrop', 'unattendedBackdrop'].some((id) => !$(id).hidden) || !!document.querySelector('.menu');
  }

  function onKey(e) {
    if (!$('shortcutBackdrop').hidden && document.activeElement === $('shortcutKeys')) {
      if (e.type === 'keydown') recordShortcutKey(e);
      else S.recording.done = true;
      return;
    }
    const s = S.active;
    if (!s || dialogOpen()) return;
    e.preventDefault();
    const down = e.type === 'keydown';
    // ViewCraft's own shortcuts aren't sent on: Ctrl+Alt+Enter (full screen),
    // Ctrl+Alt+PageUp/PageDown (switch tabs).
    if (down && e.ctrlKey && e.altKey && ['Enter', 'PageUp', 'PageDown'].includes(e.key)) {
      s.releaseKeys();
      if (e.key === 'Enter') return toggleFullscreen();
      const all = [null, ...S.sessions];
      const i = all.indexOf(s);
      return activate(all[(i + (e.key === 'PageDown' ? 1 : all.length - 1)) % all.length]);
    }
    s.key(e);
  }

  // ---------------------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------------------
  async function init() {
    S.settings = await api.call('settings:get');
    const info = await api.call('app:info');
    applyTheme();
    if (info.updatedFrom) setTimeout(() => toast(`ViewCraft was updated to ${info.version}.`, 'ok', { label: "What's new", run: () => api.call('app:whats-new') }), 1200);
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

    $('brandMark').innerHTML = icon('monitor', 16);
    $('homeTile').innerHTML = icon('monitor', 34, '', true);
    $('thisPcIcon').innerHTML = icon('monitor', 20);
    $('version').textContent = `v${info.version}`;
    S.version = info.version;
    $('version').title = 'Check for updates';
    $('version').addEventListener('click', async () => {
      S.manualUpdate = true;
      $('version').textContent = 'Checking…';
      showUpdate(await api.call('update:check'));
    });
    api.onUpdateStatus(showUpdate);
    $('address').value = S.settings.lastHost || '';
    $('address').select();
    $('btnImport').innerHTML = `${icon('import', 14)}Import`;
    $('btnDisconnect').innerHTML = `${icon('close', 14)}Disconnect`;
    $('btnFullscreen').innerHTML = icon('fullscreen', 18);
    $('btnKeys').innerHTML = icon('keyboard', 18);
    $('btnShot').innerHTML = icon('camera', 18);
    $('btnScreens').innerHTML = icon('screens', 18);
    $('btnFiles').innerHTML = icon('folder', 18);
    $('fsExit').innerHTML = `${icon('exitFullscreen', 14)}Exit full screen`;
    $('filesClose').innerHTML = icon('close', 16);
    $('filesUp').innerHTML = icon('up', 16);
    $('filesUpload').innerHTML = `${icon('upload', 14)}Upload`;
    setBusy(false);
    renderTabs();
    loadSaved();

    $('btnTheme').addEventListener('click', toggleTheme);
    $('connectForm').addEventListener('submit', (e) => {
      e.preventDefault();
      openComputer($('address').value, S.connectKind);
    });
    for (const b of document.querySelectorAll('#kindSwitch button')) b.addEventListener('click', () => setConnectKind(b.dataset.kind));
    setConnectKind(S.settings.lastKind || 'vnc');
    $('shareToggle').addEventListener('change', async (e) => {
      e.target.disabled = true;
      try {
        showHost(await api.call('host:share', { on: e.target.checked }));
      } catch (err) {
        toast(err.message, 'err');
      }
      e.target.disabled = false;
    });
    $('hostDisconnect').addEventListener('click', async () => showHost(await api.call('host:disconnect')));
    $('btnServer').addEventListener('click', openServer);
    $('btnUnattended').addEventListener('click', openUnattended);
    $('unattendedForm').addEventListener('submit', saveUnattended);
    $('unattendedOff').addEventListener('click', unattendedOff);
    $('unattendedCancel').addEventListener('click', () => ($('unattendedBackdrop').hidden = true));
    $('unattendedBackdrop').addEventListener('keydown', (e) => e.key === 'Escape' && ($('unattendedBackdrop').hidden = true));
    $('serverForm').addEventListener('submit', saveServer);
    $('serverCancel').addEventListener('click', () => ($('serverBackdrop').hidden = true));
    $('serverBackdrop').addEventListener('keydown', (e) => e.key === 'Escape' && ($('serverBackdrop').hidden = true));
    api.onHostStatus(showHost);
    api.call('host:status').then(showHost).catch(() => {});
    api.onWaiting(({ sid, text }) => {
      if (!S.connecting.has(sid)) return;
      $('status').textContent = text;
      showResult('info', esc(text));
    });
    $('btnImport').addEventListener('click', importFiles);
    $('btnDisconnect').addEventListener('click', () => S.active && closeSession(S.active));
    $('fsDisconnect').addEventListener('click', () => S.active && closeSession(S.active));
    $('btnScale').addEventListener('click', () => S.active && setScale(S.active.scale === 'fit' ? 'actual' : 'fit'));
    $('btnViewOnly').addEventListener('click', toggleViewOnly);
    $('quality').addEventListener('change', (e) => setQuality(e.target.value));
    $('btnScreens').addEventListener('click', (e) => screensMenu(e.currentTarget));
    $('btnKeys').addEventListener('click', (e) => keysMenu(e.currentTarget));
    $('fsKeys').addEventListener('click', (e) => keysMenu(e.currentTarget));
    $('btnShot').addEventListener('click', screenshot);
    $('btnRecord').addEventListener('click', toggleRecording);
    $('btnFullscreen').addEventListener('click', toggleFullscreen);
    $('fsExit').addEventListener('click', toggleFullscreen);
    $('btnFiles').addEventListener('click', () => openFiles());
    $('filesClose').addEventListener('click', () => ($('filesBackdrop').hidden = true));
    $('filesUp').addEventListener('click', () => S.filesParent && openFiles(S.filesParent));
    $('btnSound').addEventListener('click', () => {
      const s = S.active;
      if (!s || !s.isVideo) return;
      s.setSound(!s.sound);
      if (!s.sound) toast(`Asking ${s.title} for its sound…`);
    });
    $('filesUpload').addEventListener('click', async () => {
      const paths = await api.call('files:pick');
      if (paths && S.filesFor) uploadPaths(S.filesFor, paths, S.filesPath);
    });
    $('filesBackdrop').addEventListener('keydown', (e) => e.key === 'Escape' && ($('filesBackdrop').hidden = true));
    window.addEventListener('pointermove', onFsHover);

    $('loginForm').addEventListener('submit', (e) => {
      e.preventDefault();
      answerLogin(false);
    });
    $('loginCancel').addEventListener('click', () => answerLogin(true));
    $('loginBackdrop').addEventListener('keydown', (e) => e.key === 'Escape' && answerLogin(true));
    $('confirmYes').addEventListener('click', () => answerConfirm(true));
    $('confirmNo').addEventListener('click', () => answerConfirm(false));
    $('confirmBackdrop').addEventListener('keydown', (e) => e.key === 'Escape' && answerConfirm(false));
    $('editForm').addEventListener('submit', saveEdit);
    $('editCancel').addEventListener('click', closeEdit);
    $('editRemove').addEventListener('click', () => {
      const c = S.editing;
      closeEdit();
      removeComputer(c);
    });
    $('editSsh').addEventListener('change', () => ($('sshFields').hidden = !$('editSsh').checked));
    $('editBackdrop').addEventListener('keydown', (e) => e.key === 'Escape' && closeEdit());
    $('shortcutForm').addEventListener('submit', saveShortcut);
    $('shortcutCancel').addEventListener('click', () => ($('shortcutBackdrop').hidden = true));
    $('shortcutName').addEventListener('input', () => ($('shortcutName').dataset.touched = '1'));

    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('blur', () => S.active && S.active.releaseKeys());
    window.addEventListener('resize', () => S.active && S.active.fit());

    // Files dropped on the remote screen are uploaded (ViewCraft PCs, and computers using SSH).
    const canDrop = (s) => s && s.info && (s.info.ssh || s.isVideo);
    $('viewers').addEventListener('dragover', (e) => canDrop(S.active) && e.preventDefault());
    $('viewers').addEventListener('drop', (e) => {
      e.preventDefault();
      const s = S.active;
      if (!canDrop(s)) return;
      const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
      uploadPaths(s, paths, S.filesFor === s ? S.filesPath : undefined);
    });

    // Sessions still connecting count too: the first picture can arrive before the connect call returns.
    const find = (sid) => S.sessions.find((s) => s.sid === sid) || S.connecting.get(sid);
    api.onUpdate(({ sid, ops }) => {
      const s = find(sid);
      if (s) s.applyOps(ops);
    });
    api.onCursor((c) => {
      const s = find(c.sid);
      if (s) s.setCursor(c);
    });
    api.onScreens(({ sid, screens }) => {
      const s = find(sid);
      if (!s) return;
      s.setScreens(screens);
      if (S.active === s) syncToolbar();
    });
    api.onStats(({ sid, kbps, rtt }) => {
      const s = find(sid);
      if (!s) return;
      s.kbps = kbps;
      s.rtt = rtt;
      showStats(s);
    });
    api.onClosed(onClosed);
    api.onClipOut(({ sid, text }) => {
      const s = find(sid);
      if (s) s.sendClip(text);
    });
    api.onRtc(({ sid, data }) => {
      const s = find(sid);
      if (s) s.onRtc(data);
    });
    api.onCredentials(queueLogin);
    api.onConfirm(openConfirm);
    api.onFullscreen(onFullscreen);
  }

  window.toast = toast;
  init().catch((err) => toast(err.message || String(err), 'err'));
})();
