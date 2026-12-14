'use strict';
// Hidden window used while this PC is shared: captures the screen and sends it over WebRTC.
// "input" data channel: mouse, keys, clipboard, monitor and sound choices from the viewer (and clipboard,
// monitor list back). "files" data channel (opened by the viewer): browse, download and upload files.
(function () {
  const PRESETS = {
    best: { maxBitrate: 16_000_000, maxFramerate: 60, hint: 'detail', degradation: 'maintain-resolution' },
    balanced: { maxBitrate: 8_000_000, maxFramerate: 30, hint: 'detail', degradation: 'maintain-resolution' },
    fast: { maxBitrate: 2_500_000, maxFramerate: 30, hint: 'motion', degradation: 'balanced' },
  };
  let pc = null;
  let sender = null;
  let track = null;
  let input = null;
  let preset = 'balanced';
  let screens = { list: [], current: 0 };
  let audioSender = null;
  let negotiating = false;

  const signal = (data) => helper.send('host:signal', data);
  const toViewer = (msg) => input && input.readyState === 'open' && input.send(JSON.stringify(msg));

  async function applyQuality(name) {
    preset = PRESETS[name] ? name : 'balanced';
    const p = PRESETS[preset];
    if (track) track.contentHint = p.hint;
    if (!sender) return;
    const params = sender.getParameters();
    if (!params.encodings || !params.encodings.length) params.encodings = [{}];
    params.encodings[0].maxBitrate = p.maxBitrate;
    params.encodings[0].maxFramerate = p.maxFramerate;
    params.degradationPreference = p.degradation;
    await sender.setParameters(params).catch(() => {});
  }

  // H.264 first (hardware encoders on most PCs), then VP9, then whatever else the browser has.
  function preferCodecs(transceiver) {
    const caps = RTCRtpSender.getCapabilities('video');
    if (!caps || !transceiver.setCodecPreferences) return;
    const rank = (c) => (/h264/i.test(c.mimeType) ? 0 : /vp9/i.test(c.mimeType) ? 1 : /av1/i.test(c.mimeType) ? 2 : 3);
    const codecs = [...caps.codecs].sort((a, b) => rank(a) - rank(b));
    try {
      transceiver.setCodecPreferences(codecs);
    } catch {}
  }

  function capture(sourceId, width, height) {
    return navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: sourceId, maxWidth: width, maxHeight: height, maxFrameRate: 60 } },
    });
  }

  async function offer() {
    negotiating = true;
    try {
      await pc.setLocalDescription(await pc.createOffer());
      signal({ desc: pc.localDescription.toJSON() });
    } finally {
      negotiating = false;
    }
  }

  helper.on('host:start', async ({ sourceId, width, height, quality, iceServers, relayOnly, screens: list, current }) => {
    try {
      screens = { list: list || [], current: current || 0 };
      const stream = await capture(sourceId, width, height);
      track = stream.getVideoTracks()[0];
      pc = new RTCPeerConnection({ iceServers: iceServers || [], iceTransportPolicy: relayOnly ? 'relay' : 'all' });
      const transceiver = pc.addTransceiver(track, { direction: 'sendonly', streams: [stream] });
      sender = transceiver.sender;
      preferCodecs(transceiver);
      await applyQuality(quality);

      input = pc.createDataChannel('input', { ordered: true });
      input.onopen = () => toViewer({ t: 'screens', ...screens });
      input.onmessage = (e) => {
        let m;
        try {
          m = JSON.parse(e.data);
        } catch {
          return;
        }
        if (m.t === 'audio') return setAudio(!!m.on);
        helper.send('host:input', m);
      };
      input.onclose = () => helper.send('host:input', { t: 'release' });
      pc.ondatachannel = (e) => e.channel.label === 'files' && serveFiles(e.channel);

      pc.onicecandidate = (e) => e.candidate && signal({ cand: e.candidate.toJSON() });
      pc.onconnectionstatechange = () => helper.send('host:state', pc.connectionState);
      await offer();
      // Later changes (sound on or off) need a new offer.
      pc.onnegotiationneeded = () => !negotiating && offer().catch((err) => helper.send('host:error', `Connection setup failed: ${err.message}`));
    } catch (e) {
      helper.send('host:error', `Could not share the screen: ${e.message || e.name}`);
    }
  });

  helper.on('host:signal', async (data) => {
    if (!pc) return;
    try {
      if (data.desc) await pc.setRemoteDescription(data.desc);
      else if (data.cand) await pc.addIceCandidate(data.cand);
    } catch (e) {
      helper.send('host:error', `Connection setup failed: ${e.message}`);
    }
  });

  helper.on('host:quality', (name) => applyQuality(name));
  helper.on('host:send', (msg) => toViewer(msg));
  helper.on('host:audio', (on) => setAudio(!!on));

  // Another monitor: swap the track without renegotiating.
  helper.on('host:switch', async ({ sourceId, width, height, current }) => {
    try {
      const stream = await capture(sourceId, width, height);
      const next = stream.getVideoTracks()[0];
      await sender.replaceTrack(next);
      if (track) track.stop();
      track = next;
      await applyQuality(preset);
      screens.current = current;
      toViewer({ t: 'screens', ...screens });
    } catch (e) {
      toViewer({ t: 'notice', text: `Could not switch monitors: ${e.message}` });
    }
  });

  // The PC's sound. Windows can capture what's playing ("loopback"); Chromium wants video in the same request.
  async function setAudio(on) {
    if (!pc) return;
    if (!on) {
      if (audioSender) {
        if (audioSender.track) audioSender.track.stop();
        pc.removeTrack(audioSender);
        audioSender = null;
      }
      return toViewer({ t: 'audio', on: false });
    }
    if (audioSender) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'desktop' } }, video: { mandatory: { chromeMediaSource: 'desktop' } } });
      stream.getVideoTracks().forEach((t) => t.stop());
      const a = stream.getAudioTracks()[0];
      if (!a) throw new Error('This PC has no sound to share.');
      audioSender = pc.addTrack(a, new MediaStream([a]));
      toViewer({ t: 'audio', on: true });
    } catch (e) {
      toViewer({ t: 'audio', on: false, error: `Could not share sound: ${e.message || e.name}` });
    }
  }

  // ---- Files ----
  function serveFiles(ch) {
    ch.binaryType = 'arraybuffer';
    let upload = null; // { handle, path, chain }
    const reply = (m) => ch.readyState === 'open' && ch.send(JSON.stringify(m));
    const drain = () =>
      ch.bufferedAmount < 1 << 20
        ? Promise.resolve()
        : new Promise((r) => {
            ch.bufferedAmountLowThreshold = 256 * 1024;
            ch.onbufferedamountlow = () => r();
          });
    ch.onclose = () => upload && helper.fs({ op: 'close', handle: upload.handle, keep: false });
    ch.onmessage = async (e) => {
      if (typeof e.data !== 'string') {
        if (!upload) return;
        const data = new Uint8Array(e.data);
        const u = upload;
        u.chain = u.chain.then(() => helper.fs({ op: 'write', handle: u.handle, data })).catch((err) => (u.error = err.message));
        return;
      }
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      try {
        if (m.op === 'list') {
          reply({ op: 'list', ok: true, ...(await helper.fs({ op: 'list', path: m.path })) });
        } else if (m.op === 'get') {
          const st = await helper.fs({ op: 'stat', path: m.path });
          reply({ op: 'get', ok: true, name: st.name, size: st.size });
          for (let off = 0; off < st.size; ) {
            const chunk = await helper.fs({ op: 'read', path: st.path, offset: off, length: 64 * 1024 });
            if (!chunk.length) break;
            await drain();
            if (ch.readyState !== 'open') return;
            ch.send(chunk);
            off += chunk.length;
          }
          reply({ op: 'get-done', ok: true });
        } else if (m.op === 'put') {
          const w = await helper.fs({ op: 'open', dir: m.dir, name: m.name });
          upload = { handle: w.handle, path: w.path, chain: Promise.resolve() };
          reply({ op: 'put', ok: true, path: w.path });
        } else if (m.op === 'put-done' || m.op === 'put-cancel') {
          const u = upload;
          upload = null;
          if (!u) return reply({ op: m.op, ok: false, error: 'No upload in progress.' });
          await u.chain;
          const keep = m.op === 'put-done' && !u.error;
          const p = await helper.fs({ op: 'close', handle: u.handle, keep });
          reply({ op: m.op, ok: keep, path: p, error: u.error });
        }
      } catch (err) {
        reply({ op: m.op, ok: false, error: err.message || String(err) });
      }
    };
  }

  helper.send('host:ready');
})();
