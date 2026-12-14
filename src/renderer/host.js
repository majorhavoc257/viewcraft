'use strict';
// Hidden window used while this PC is shared: captures the screen and sends it over WebRTC.
// Input arrives on the "input" data channel and goes to the main process, which plays it back.
(function () {
  const PRESETS = {
    best: { maxBitrate: 16_000_000, maxFramerate: 60, hint: 'detail', degradation: 'maintain-resolution' },
    balanced: { maxBitrate: 8_000_000, maxFramerate: 30, hint: 'detail', degradation: 'maintain-resolution' },
    fast: { maxBitrate: 2_500_000, maxFramerate: 30, hint: 'motion', degradation: 'balanced' },
  };
  let pc = null;
  let sender = null;
  let track = null;
  let preset = 'balanced';

  const signal = (data) => helper.send('host:signal', data);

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

  helper.on('host:start', async ({ sourceId, width, height, quality, iceServers, relayOnly }) => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          mandatory: {
            chromeMediaSource: 'desktop',
            chromeMediaSourceId: sourceId,
            maxWidth: width,
            maxHeight: height,
            maxFrameRate: 60,
          },
        },
      });
      track = stream.getVideoTracks()[0];
      pc = new RTCPeerConnection({ iceServers: iceServers || [], iceTransportPolicy: relayOnly ? 'relay' : 'all' });
      const transceiver = pc.addTransceiver(track, { direction: 'sendonly', streams: [stream] });
      sender = transceiver.sender;
      preferCodecs(transceiver);
      await applyQuality(quality);

      const input = pc.createDataChannel('input', { ordered: true });
      input.onmessage = (e) => {
        try {
          helper.send('host:input', JSON.parse(e.data));
        } catch {}
      };
      input.onclose = () => helper.send('host:input', { t: 'release' });

      pc.onicecandidate = (e) => e.candidate && signal({ cand: e.candidate.toJSON() });
      pc.onconnectionstatechange = () => helper.send('host:state', pc.connectionState);
      await pc.setLocalDescription(await pc.createOffer());
      signal({ desc: pc.localDescription.toJSON() });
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
  helper.send('host:ready');
})();
