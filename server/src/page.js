'use strict';
// The health page at "/": ZipCraft's look (same colours as ViewCraft), light/dark following the system.

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function duration(sec) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m ${sec % 60}s`;
}

function healthPage(h) {
  const row = (label, value, state) =>
    `<div class="row"><span class="label">${esc(label)}</span><span class="value">${state ? `<i class="dot ${state}"></i>` : ''}${value}</span></div>`;
  const turnState = !h.turn.configured ? 'warn' : h.turn.answering === true ? 'ok' : h.turn.answering === false ? 'bad' : 'warn';
  const turnText = !h.turn.configured
    ? 'Not set up (TURN_URLS and TURN_SECRET). PCs can still connect directly.'
    : h.turn.answering === true
      ? `Answering at ${esc(h.turn.probe)}`
      : h.turn.answering === false
        ? `Not answering at ${esc(h.turn.probe)}`
        : 'Set up';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><meta http-equiv="refresh" content="30">
<title>${esc(h.name)}</title>
<style>
:root{--bg:#f6f6f7;--surface:#fff;--border:#e3e4e8;--text:#1d1e21;--muted:#6a6e76;--accent:#2f6fec;--accent-soft:#e5edfd;--ok:#1f9d55;--warn:#c98a00;--danger:#d4403a;
--font:'Segoe UI Variable Text','Segoe UI',system-ui,-apple-system,sans-serif;--mono:'Cascadia Mono',Consolas,ui-monospace,monospace}
@media (prefers-color-scheme:dark){:root{--bg:#1a1c20;--surface:#212328;--border:#33363d;--text:#e7e8ea;--muted:#989ca5;--accent:#5a8dfa;--accent-soft:#24324f;--ok:#3cc47a;--warn:#e3a72f;--danger:#f0605a}}
*{box-sizing:border-box}body{margin:0;font-family:var(--font);font-size:14px;color:var(--text);background:var(--bg);-webkit-font-smoothing:antialiased}
main{max-width:560px;margin:48px auto;padding:0 16px}
header{display:flex;align-items:center;gap:12px;margin-bottom:18px}
.logo{width:36px;height:36px;border-radius:9px;background:var(--accent);display:grid;place-items:center;color:#fff}
h1{font-size:20px;font-weight:600;margin:0}.sub{color:var(--muted);font-size:13px;margin-top:2px}
.card{background:var(--surface);border:1px solid var(--border);border-radius:10px;overflow:hidden}
.row{display:flex;justify-content:space-between;gap:16px;padding:11px 16px;border-top:1px solid var(--border)}.row:first-child{border-top:0}
.label{color:var(--muted)}.value{text-align:right;display:flex;align-items:center;gap:8px}
.dot{width:8px;height:8px;border-radius:50%;flex:none}.dot.ok{background:var(--ok)}.dot.warn{background:var(--warn)}.dot.bad{background:var(--danger)}
.banner{margin-bottom:14px;padding:10px 14px;border-radius:10px;background:var(--accent-soft);color:var(--text)}
footer{color:var(--muted);font-size:12px;margin-top:14px}code{font-family:var(--mono);font-size:12.5px}
</style></head><body><main>
<header><div class="logo"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg></div>
<div><h1>${esc(h.name)}</h1><div class="sub">Finds ViewCraft PCs by ID and introduces them. Video never passes through here.</div></div></header>
${h.ok ? '' : '<div class="banner">Something needs attention below.</div>'}
<div class="card">
${row('Status', h.ok ? 'Running' : 'Needs attention', h.ok ? 'ok' : 'warn')}
${row('Up for', duration(h.uptime))}
${row('PCs online', String(h.online))}
${row('PCs registered', String(h.registered))}
${row('New PCs', h.enrollment ? 'Allowed with the enrollment code' : 'Closed', h.enrollment ? 'ok' : 'warn')}
${row('TURN relay', turnText, turnState)}
${h.turn.address ? row('Relay address for PCs', esc(h.turn.address)) : ''}
${h.tunnel ? row('Cloudflare Tunnel', esc(h.tunnel.text), h.tunnel.state) : ''}
${row('Refused since start', String(h.refusedSinceStart))}
</div>
<footer>Version ${esc(h.version)} · protocol ${h.protocol} · JSON at <code>/health</code></footer>
</main></body></html>`;
}

module.exports = { healthPage };
