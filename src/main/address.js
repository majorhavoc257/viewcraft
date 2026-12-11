'use strict';
// Parses what people type in the address box into a host and TCP port.
// Accepts "host", "host:port", "host::port", "[ipv6]:port", bare IPv6 with 3+ colons and VNC display numbers
// ("host:1" means port 5901), the same rules most VNC viewers follow.

const BASE_PORT = 5900;

function parseAddress(input) {
  const text = String(input || '').trim();
  if (!text) throw new Error('Type a computer name or IP address.');

  let host = text;
  let port = BASE_PORT;

  const v6 = text.match(/^\[([^\]]+)\](?::(\d+))?$/);
  const colons = (text.match(/:/g) || []).length;
  const bareV6 = colons > 2 && /^[0-9a-f:.]+$/i.test(text);
  const dbl = text.match(/^([^:]+)::(\d+)$/);
  const single = text.match(/^([^:]+):(\d+)$/);
  if (v6) {
    host = v6[1];
    if (v6[2] !== undefined) port = displayOrPort(Number(v6[2]));
  } else if (dbl) {
    host = dbl[1];
    port = Number(dbl[2]);
  } else if (single) {
    host = single[1];
    port = displayOrPort(Number(single[2]));
  } else if (bareV6) {
    host = text; // bare IPv6 address (use brackets to add a port)
  } else if (text.includes(':')) {
    throw new Error(`"${text}" isn't a valid address. Use host, host:display or host::port.`);
  }

  if (!host) throw new Error('Type a computer name or IP address.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Port ${port} is out of range.`);
  return { host, port };
}

// Numbers under 100 are display numbers (":1" is port 5901); larger numbers are real ports.
function displayOrPort(n) {
  return n < 100 ? BASE_PORT + n : n;
}

module.exports = { parseAddress, BASE_PORT };
