'use strict';
// One open connection: its canvas, drawing, input, stats and reconnect overlay.
// app.js owns the list of sessions and the toolbar; this file owns everything inside one tab.
(function () {
  let sidSeq = 0;

  class Session {
    constructor(address, hooks, kind = 'vnc') {
      this.sid = `s${++sidSeq}`;
      this.address = address;
      this.kind = kind; // 'vnc' (picture drawn from main-process updates) or 'remote' (WebRTC video)
      this.rtcEarly = [];
      this.hooks = hooks; // { onStats(session), isFullscreen(), onCancelReconnect(session), onDropped(session, reason) }
      this.info = null;
      this.scale = 'fit';
      this.viewOnly = false;
      this.screen = 'all'; // 'all' or a monitor index
      this.screens = [];
      this.buttons = 0;
      this.keysDown = new Map(); // event.code -> keysym that was sent
      this.wheelX = 0;
      this.wheelY = 0;
      this.queue = Promise.resolve();
      this.frames = 0;
      this.fps = 0;
      this.kbps = 0;
      this.rtt = null;
      this.reconnecting = null;
      this.touches = new Map();

      this.el = document.createElement('div');
      this.el.className = 'viewer';
      this.el.hidden = true;
      this.el.innerHTML = `<div class="frame"><canvas tabindex="0"></canvas></div>
        <div class="lost" hidden><div class="lost-card"><span class="spin"></span>
        <div><b>Connection lost</b><div class="hint lost-text"></div></div>
        <button class="btn small lost-cancel">Cancel</button></div></div>`;
      this.frame = this.el.querySelector('.frame');
      this.canvas = this.el.querySelector('canvas');
      this.ctx = null;
      this.bindInput();
      this.fpsTimer = setInterval(() => {
        this.fps = this.frames;
        this.frames = 0;
      }, 1000);
    }

    // ---------------------------------------------------------------------
    // Lifecycle
    // ---------------------------------------------------------------------
    async connect(authError) {
      this.stopVideo();
      const info = await api.call('session:connect', { sid: this.sid, address: this.address, kind: this.kind, authError, reconnect: !!this.reconnecting });
      this.start(info);
      return info;
    }

    start(info) {
      this.info = info;
      this.scale = info.scale || 'fit';
      this.viewOnly = !!info.viewOnly;
      this.screen = info.screen === undefined || info.screen === 'all' ? 'all' : Number(info.screen);
      const c = this.canvas;
      if (info.view === 'video' && !info.width) {
        // Until the first video frame says otherwise.
        info.width = c.width > 300 ? c.width : 1280;
        info.height = c.width > 300 ? c.height : 720;
      }
      c.width = info.width;
      c.height = info.height;
      this.ctx = c.getContext('2d', { alpha: false });
      this.ctx.fillStyle = '#000';
      this.ctx.fillRect(0, 0, c.width, c.height);
      c.style.cursor = 'default';
      this.fit();
      for (const ops of (this.early || []).splice(0)) this.applyOps(ops);
      if (info.view === 'video') this.startVideo();
    }

    // ---------------------------------------------------------------------
    // WebRTC (ViewCraft PCs): the video plays in a hidden <video> and every frame is painted on the
    // canvas, so fit, screenshots, recording, thumbnails and input work the same as for VNC.
    // ---------------------------------------------------------------------
    get isVideo() {
      return !!(this.info && this.info.view === 'video');
    }

    startVideo() {
      const pc = new RTCPeerConnection({ iceServers: this.info.iceServers || [], iceTransportPolicy: this.info.iceTransportPolicy || 'all' });
      this.pc = pc;
      this.rtcChain = Promise.resolve();
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      this.video = video;
      pc.ontrack = (e) => {
        video.srcObject = e.streams[0] || new MediaStream([e.track]);
        video.play().catch(() => {});
        this.paintLoop();
      };
      pc.ondatachannel = (e) => {
        if (e.channel.label === 'input') this.dc = e.channel;
      };
      pc.onicecandidate = (e) => e.candidate && api.rtc(this.sid, { cand: e.candidate.toJSON() });
      pc.onconnectionstatechange = () => {
        if (this.pc !== pc) return;
        if (pc.connectionState === 'failed') this.hooks.onDropped(this, 'The video connection failed.');
      };
      this.rtcStats = setInterval(() => this.videoStats(), 1000);
      for (const d of this.rtcEarly.splice(0)) this.onRtc(d);
    }

    onRtc(data) {
      if (!this.pc) return this.rtcEarly.push(data);
      const pc = this.pc;
      this.rtcChain = this.rtcChain
        .then(async () => {
          if (data.desc) {
            await pc.setRemoteDescription(data.desc);
            if (data.desc.type === 'offer') {
              await pc.setLocalDescription(await pc.createAnswer());
              api.rtc(this.sid, { desc: pc.localDescription.toJSON() });
            }
          } else if (data.cand) {
            await pc.addIceCandidate(data.cand);
          }
        })
        .catch((e) => console.error('WebRTC setup', e));
    }

    paintLoop() {
      const v = this.video;
      if (!v || !v.requestVideoFrameCallback) return;
      const draw = () => {
        if (this.video !== v) return;
        if (v.videoWidth && (v.videoWidth !== this.canvas.width || v.videoHeight !== this.canvas.height)) {
          this.canvas.width = this.info.width = v.videoWidth;
          this.canvas.height = this.info.height = v.videoHeight;
          this.fit();
          this.hooks.onStats(this);
        }
        if (v.videoWidth) {
          this.ctx.drawImage(v, 0, 0);
          this.frames++;
        }
        v.requestVideoFrameCallback(draw);
      };
      v.requestVideoFrameCallback(draw);
    }

    async videoStats() {
      const pc = this.pc;
      if (!pc) return;
      const report = await pc.getStats().catch(() => null);
      if (!report || this.pc !== pc) return;
      let bytes = 0;
      let pair = null;
      report.forEach((r) => {
        if (r.type === 'inbound-rtp' && r.kind === 'video') bytes += r.bytesReceived || 0;
        if (r.type === 'transport' && r.selectedCandidatePairId) pair = report.get(r.selectedCandidatePairId);
      });
      if (!pair) report.forEach((r) => r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded' && (pair = r));
      const now = Date.now();
      if (this.lastVideo) this.kbps = Math.max(0, Math.round(((bytes - this.lastVideo.bytes) * 8) / (now - this.lastVideo.t)));
      this.lastVideo = { bytes, t: now };
      this.rtt = pair && pair.currentRoundTripTime !== undefined ? Math.round(pair.currentRoundTripTime * 1000) : null;
      const local = pair && report.get(pair.localCandidateId);
      const remote = pair && report.get(pair.remoteCandidateId);
      this.path = local || remote ? (local.candidateType === 'relay' || (remote && remote.candidateType === 'relay') ? 'Relayed' : 'Direct') : null;
      this.hooks.onStats(this);
    }

    stopVideo() {
      clearInterval(this.rtcStats);
      if (this.pc) this.pc.close();
      if (this.video) this.video.srcObject = null;
      this.pc = null;
      this.video = null;
      this.dc = null;
      this.lastVideo = null;
      this.rtcEarly = [];
    }

    // Input goes to the main process for VNC, straight over the data channel for WebRTC.
    sendPointer(mask, x, y) {
      if (!this.isVideo) return api.pointer(this.sid, mask, x, y);
      if (this.dc && this.dc.readyState === 'open') this.dc.send(JSON.stringify({ t: 'p', m: mask, x: x / this.canvas.width, y: y / this.canvas.height }));
    }

    sendKey(down, keysym) {
      if (!this.isVideo) return api.key(this.sid, down, keysym);
      if (this.dc && this.dc.readyState === 'open') this.dc.send(JSON.stringify({ t: 'k', d: down ? 1 : 0, s: keysym }));
    }

    get title() {
      return (this.info && this.info.title) || this.address;
    }

    destroy() {
      this.stopVideo();
      clearInterval(this.fpsTimer);
      clearInterval(this.thumbTimer);
      this.reconnecting = null;
      this.releaseKeys();
      this.el.remove();
    }

    // ---------------------------------------------------------------------
    // Drawing. Updates apply strictly in order; JPEG rectangles decode asynchronously.
    // ---------------------------------------------------------------------
    applyOps(ops) {
      if (!this.ctx) return (this.early = this.early || []).push(ops); // before start(): keep for later
      this.queue = this.queue.then(() => this.drawOps(ops)).catch((e) => console.error(e));
    }

    async drawOps(ops) {
      const ctx = this.ctx;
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
          ctx.drawImage(this.canvas, op.sx, op.sy, op.w, op.h, op.x, op.y, op.w, op.h);
        } else if (op.t === 'resize') {
          this.canvas.width = op.w;
          this.canvas.height = op.h;
          this.info.width = op.w;
          this.info.height = op.h;
          this.fit();
          this.hooks.onStats(this);
        }
      }
      this.frames++;
    }

    setCursor(cur) {
      if (!cur.w || !cur.h) {
        this.cursorCss = 'default';
      } else {
        const tmp = document.createElement('canvas');
        tmp.width = cur.w;
        tmp.height = cur.h;
        const data = new Uint8ClampedArray(cur.data.buffer, cur.data.byteOffset, cur.data.byteLength);
        tmp.getContext('2d').putImageData(new ImageData(data, cur.w, cur.h), 0, 0);
        this.cursorCss = `url(${tmp.toDataURL()}) ${cur.hotX} ${cur.hotY}, default`;
      }
      this.canvas.style.cursor = this.viewOnly ? 'default' : this.cursorCss;
    }

    setViewOnly(on) {
      this.viewOnly = on;
      if (on) {
        this.releaseKeys();
        if (this.buttons) this.sendPointer(0, 0, 0);
        this.buttons = 0;
      }
      this.canvas.style.cursor = on ? 'default' : this.cursorCss || 'default';
    }

    // The part of the remote desktop on show: everything, or one monitor.
    region() {
      const s = this.screen !== 'all' && this.screens[this.screen];
      if (s) return { x: s.x, y: s.y, w: s.w, h: s.h };
      return { x: 0, y: 0, w: this.canvas.width, h: this.canvas.height };
    }

    setScreens(screens) {
      this.screens = screens || [];
      if (this.screen !== 'all' && !this.screens[this.screen]) this.screen = 'all';
      this.fit();
    }

    // "fit" scales to the window (down always, up only in full screen); "actual" is pixel for pixel.
    fit() {
      if (!this.info || this.el.hidden) return;
      const box = this.el;
      const r = this.region();
      const actual = this.scale === 'actual';
      const fs = this.hooks.isFullscreen();
      const pad = fs ? 0 : 16;
      box.classList.toggle('actual', actual);
      const scale = actual ? 1 : Math.max(0.05, Math.min(fs ? Infinity : 1, (box.clientWidth - pad) / r.w, (box.clientHeight - pad) / r.h));
      this.frame.style.width = `${Math.floor(r.w * scale)}px`;
      this.frame.style.height = `${Math.floor(r.h * scale)}px`;
      this.canvas.style.width = `${Math.floor(this.canvas.width * scale)}px`;
      this.canvas.style.height = `${Math.floor(this.canvas.height * scale)}px`;
      this.canvas.style.left = `${-Math.round(r.x * scale)}px`;
      this.canvas.style.top = `${-Math.round(r.y * scale)}px`;
    }

    show(on) {
      this.el.hidden = !on;
      if (on) {
        this.fit();
        this.canvas.focus();
      } else {
        this.releaseKeys();
      }
    }

    // ---------------------------------------------------------------------
    // Mouse, pen, touch and keyboard
    // ---------------------------------------------------------------------
    canSend() {
      return this.info && !this.viewOnly && !this.reconnecting;
    }

    remotePos(e) {
      const c = this.canvas;
      const r = c.getBoundingClientRect();
      return { x: ((e.clientX - r.left) * c.width) / r.width, y: ((e.clientY - r.top) * c.height) / r.height };
    }

    pointer(mask, p) {
      this.buttons = mask;
      this.sendPointer(mask, p.x, p.y);
    }

    bindInput() {
      const c = this.canvas;
      // Browser buttons: 1 left, 2 right, 4 middle. VNC: 1 left, 2 middle, 4 right.
      const vncMask = (b) => (b & 1) | ((b & 4) >> 1) | ((b & 2) << 1);
      const onPointer = (e) => {
        if (e.pointerType === 'touch') return this.onTouch(e);
        if (!this.canSend()) return;
        e.preventDefault();
        if (e.type === 'pointerdown') {
          c.focus();
          c.setPointerCapture(e.pointerId);
        }
        this.pointer(vncMask(e.buttons), this.remotePos(e));
      };
      for (const t of ['pointerdown', 'pointerup', 'pointermove', 'pointercancel']) c.addEventListener(t, onPointer);
      c.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
      c.addEventListener('contextmenu', (e) => e.preventDefault());
      this.el.querySelector('.lost-cancel').addEventListener('click', () => this.hooks.onCancelReconnect(this));
    }

    onWheel(e) {
      if (!this.canSend()) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 1 : 50;
      this.wheelY += e.deltaY / unit;
      this.wheelX += e.deltaX / unit;
      this.scrollSteps(this.remotePos(e));
    }

    // Each wheel notch is a press and release of buttons 4/5 (up/down) or 6/7 (left/right).
    scrollSteps(p) {
      const click = (bit) => {
        this.sendPointer(this.buttons | bit, p.x, p.y);
        this.sendPointer(this.buttons, p.x, p.y);
      };
      while (Math.abs(this.wheelY) >= 1) {
        click(this.wheelY < 0 ? 8 : 16);
        this.wheelY -= Math.sign(this.wheelY);
      }
      while (Math.abs(this.wheelX) >= 1) {
        click(this.wheelX < 0 ? 32 : 64);
        this.wheelX -= Math.sign(this.wheelX);
      }
    }

    // Touch: one finger moves and clicks, a long press right-clicks, two fingers scroll,
    // and a two-finger tap right-clicks.
    onTouch(e) {
      e.preventDefault();
      if (!this.canSend()) return;
      const p = this.remotePos(e);
      const T = this.touches;
      if (e.type === 'pointerdown') {
        this.canvas.setPointerCapture(e.pointerId);
        T.set(e.pointerId, { x: e.clientX, y: e.clientY, t: Date.now(), moved: false });
        if (T.size === 1) {
          this.touchMode = 'one';
          this.pointer(0, p);
          clearTimeout(this.longPress);
          this.longPress = setTimeout(() => {
            if (this.touchMode !== 'one' || T.size !== 1) return;
            this.touchMode = 'done';
            this.pointer(4, p);
            this.pointer(0, p);
          }, 600);
          this.touchDownAt = p;
        } else if (T.size === 2) {
          clearTimeout(this.longPress);
          if (this.touchMode === 'one-drag') this.pointer(0, p);
          this.touchMode = 'two';
          this.twoStart = Date.now();
          this.twoMoved = false;
        }
      } else if (e.type === 'pointermove') {
        const t = T.get(e.pointerId);
        if (!t) return;
        const dx = e.clientX - t.x;
        const dy = e.clientY - t.y;
        if (Math.hypot(dx, dy) > 8) t.moved = true;
        if (this.touchMode === 'one' && t.moved) {
          clearTimeout(this.longPress);
          this.touchMode = 'one-drag';
          this.pointer(1, this.touchDownAt);
        }
        if (this.touchMode === 'one-drag') this.pointer(1, p);
        if (this.touchMode === 'two') {
          this.twoMoved = this.twoMoved || t.moved;
          this.wheelY -= (e.clientY - (t.lastY ?? t.y)) / 30;
          this.wheelX -= (e.clientX - (t.lastX ?? t.x)) / 30;
          t.lastY = e.clientY;
          t.lastX = e.clientX;
          this.scrollSteps(p);
        }
      } else {
        const t = T.get(e.pointerId);
        T.delete(e.pointerId);
        clearTimeout(this.longPress);
        if (this.touchMode === 'one' && t && !t.moved) {
          this.pointer(1, p); // tap = click
          this.pointer(0, p);
        } else if (this.touchMode === 'one-drag') {
          this.pointer(0, p);
        } else if (this.touchMode === 'two' && T.size === 0 && !this.twoMoved && Date.now() - this.twoStart < 400) {
          this.pointer(4, p);
          this.pointer(0, p);
        }
        if (T.size === 0) this.touchMode = null;
      }
    }

    key(e) {
      if (!this.canSend()) return;
      const down = e.type === 'keydown';
      if (down) {
        const sym = keysymFor(e);
        if (!sym) return;
        this.keysDown.set(e.code || e.key, sym);
        this.sendKey(true, sym);
      } else {
        const id = e.code || e.key;
        const sym = this.keysDown.get(id) || keysymFor(e);
        this.keysDown.delete(id);
        if (sym) this.sendKey(false, sym);
      }
    }

    // Keys held when the window loses focus would otherwise stay down on the remote computer.
    releaseKeys() {
      for (const sym of this.keysDown.values()) this.sendKey(false, sym);
      this.keysDown.clear();
    }

    sendCombo(keysyms) {
      if (!this.info || this.viewOnly) return;
      keysyms.forEach((k) => this.sendKey(true, k));
      [...keysyms].reverse().forEach((k) => this.sendKey(false, k));
      this.canvas.focus();
    }

    // ---------------------------------------------------------------------
    // Pictures
    // ---------------------------------------------------------------------
    pngBlob() {
      return new Promise((resolve) => this.canvas.toBlob(resolve, 'image/png'));
    }

    thumbnail() {
      if (!this.info) return null;
      const t = document.createElement('canvas');
      const w = 320;
      t.width = w;
      t.height = Math.max(1, Math.round((this.canvas.height / this.canvas.width) * w));
      t.getContext('2d').drawImage(this.canvas, 0, 0, t.width, t.height);
      return t.toDataURL('image/jpeg', 0.7);
    }

    startRecording() {
      const stream = this.canvas.captureStream(30);
      const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
      const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 6_000_000 });
      const chunks = [];
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.start(1000);
      this.recording = { rec, chunks, started: Date.now() };
    }

    stopRecording() {
      const r = this.recording;
      this.recording = null;
      if (!r) return Promise.resolve(null);
      return new Promise((resolve) => {
        r.rec.onstop = () => resolve(new Blob(r.chunks, { type: 'video/webm' }));
        r.rec.stop();
      });
    }

    // ---------------------------------------------------------------------
    // Reconnect overlay
    // ---------------------------------------------------------------------
    showLost(text) {
      this.el.querySelector('.lost').hidden = !text;
      if (text) this.el.querySelector('.lost-text').textContent = text;
    }
  }

  window.Session = Session;
})();
