'use strict';
// The prompt at the shared PC ("Office laptop wants to connect") and, once allowed, the small
// always-on-top bar that shows someone is connected, with a Disconnect button.
(function () {
  const $ = (id) => document.getElementById(id);
  let timer = null;

  helper.on('consent:show', ({ mode, name, fingerprint, address, dark, seconds }) => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    $('ask').hidden = mode !== 'ask';
    $('active').hidden = mode !== 'active';
    clearInterval(timer);
    if (mode === 'ask') {
      $('mark').innerHTML = icon('monitor', 20);
      $('askTitle').textContent = `${name} wants to connect`;
      $('askText').innerHTML = '';
      const who = document.createElement('b');
      who.textContent = name;
      $('askText').append(who, ` (${address}) will see this screen and can use the mouse and keyboard. Only allow people you trust.`);
      $('askFp').textContent = fingerprint;
      let left = seconds || 60;
      const tick = () => ($('btnDeny').textContent = `Deny (${left})`);
      tick();
      timer = setInterval(() => {
        left -= 1;
        if (left <= 0) {
          clearInterval(timer);
          helper.send('consent:answer', false);
        } else tick();
      }, 1000);
      $('btnAllow').focus();
    } else {
      $('activeText').textContent = `${name} is connected to this PC`;
    }
  });

  $('btnAllow').addEventListener('click', () => helper.send('consent:answer', true));
  $('btnDeny').addEventListener('click', () => helper.send('consent:answer', false));
  $('btnStop').addEventListener('click', () => helper.send('host:disconnect-request'));
  helper.send('consent:ready');
})();
