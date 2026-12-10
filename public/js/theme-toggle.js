// Light / dark switch. Without a saved choice the page follows the device setting.
(function () {
  var root = document.documentElement;
  var SUN = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  var MOON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';

  function current() {
    var t = root.getAttribute('data-theme');
    if (t) return t;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function paint(btn) {
    var dark = current() === 'dark', next = dark ? 'light' : 'dark';
    btn.innerHTML = dark ? SUN : MOON;                       // the icon shows what you will switch to
    btn.setAttribute('aria-label', 'Switch to ' + next + ' mode');
    btn.title = 'Switch to ' + next + ' mode';
  }

  var buttons = Array.prototype.slice.call(document.querySelectorAll('[data-theme-toggle]'));
  if (!buttons.length) {                                     // pages without the top bar (log in, register...)
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'theme-toggle floating';
    b.setAttribute('data-theme-toggle', '');
    document.body.appendChild(b);
    buttons = [b];
  }
  buttons.forEach(function (btn) {
    paint(btn);
    btn.addEventListener('click', function () {
      var next = current() === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      try { localStorage.setItem('ba-theme', next); } catch (e) { /* ignore */ }
      buttons.forEach(paint);
    });
  });
})();
