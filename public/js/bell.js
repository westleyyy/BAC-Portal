// Keeps the bell in the side menu up to date without refreshing the page.
(function () {
  var link = document.querySelector('[data-bell]');
  if (!link) return;
  var badge = link.querySelector('[data-bell-count]');
  var base = document.title.replace(/^\(\d+\+?\)\s*/, '');
  var last = badge.hidden ? 0 : parseInt(badge.textContent, 10) || 0;

  function paint(n) {
    badge.textContent = n > 99 ? '99+' : String(n);
    badge.hidden = n < 1;
    badge.setAttribute('aria-label', n + ' need your attention');
    document.title = n ? '(' + (n > 99 ? '99+' : n) + ') ' + base : base;       // also shows in the browser tab
  }
  function poll() {
    fetch('/notifications/count', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
      .then(function (r) { if (r.status === 401) { window.location.href = '/login'; throw new Error('signed out'); } return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || typeof d.count !== 'number') return;
        paint(d.count);
        if (d.count > last && window.location.pathname === '/notifications') window.location.reload();   // new item while reading the list
        last = d.count;
      })
      .catch(function () { /* offline or signed out: try again next time */ });
  }
  paint(last);
  setInterval(function () { if (!document.hidden) poll(); }, 15000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });
})();
