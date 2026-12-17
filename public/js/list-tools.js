// Requests page toolbar: Quick Filter (as you type), year and month pickers, Advanced Filters panel,
// the ⋮ menu (Clear all filters) and Show 10 / 50 / 100 / All entries with page buttons.
(function () {
  var form = document.getElementById('list-tools');
  if (!form) return;
  var table = document.querySelector('#results table');
  var rows = table ? [].slice.call(table.tBodies[0].rows) : [];
  var quick = document.getElementById('q');
  var none = document.getElementById('no-match');
  var info = document.querySelector('[data-page-info]');
  var pagesNav = document.querySelector('[data-pages]');
  var sizeSel = document.querySelector('[data-page-size]');
  var KEY = 'ba-page-size';
  var page = 1;

  // ---- Show N entries (remembered on this device; default 10) ----
  try { var saved = localStorage.getItem(KEY); if (saved && sizeSel.querySelector('option[value="' + saved + '"]')) sizeSel.value = saved; } catch (e) { /* storage blocked */ }
  function pageSize() { return sizeSel.value === 'all' ? Infinity : Number(sizeSel.value); }

  // ---- Rows that pass the Quick Filter ----
  function matching() {
    var words = quick.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    return rows.filter(function (tr) {
      var text = tr.getAttribute('data-search') || '';
      return words.every(function (w) { return text.indexOf(w) >= 0; });
    });
  }

  function button(label, target, opts) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'lt-page' + (opts && opts.current ? ' is-current' : '');
    b.textContent = label;
    if (opts && opts.aria) b.setAttribute('aria-label', opts.aria);
    if (opts && opts.current) b.setAttribute('aria-current', 'page');
    if (target === null) b.disabled = true;
    else b.addEventListener('click', function () { page = target; render(); if (table.scrollIntoView) table.scrollIntoView({ block: "nearest" }); });
    return b;
  }

  function render() {
    if (!table) return;
    var hits = matching(), size = pageSize();
    var pages = Math.max(1, Math.ceil(hits.length / size));
    if (page > pages) page = pages;
    var from = (page - 1) * size, to = Math.min(from + size, hits.length);
    var shown = new Set(hits.slice(from, to));
    rows.forEach(function (tr) { tr.hidden = !shown.has(tr); });
    none.hidden = hits.length > 0;
    if (info) {
      info.textContent = hits.length
        ? 'Showing ' + (from + 1) + ' to ' + to + ' of ' + hits.length + ' entries' + (hits.length < rows.length ? ' (filtered from ' + rows.length + ')' : '')
        : 'Showing 0 entries';
    }
    if (!pagesNav) return;
    pagesNav.innerHTML = '';
    if (pages < 2) return;
    pagesNav.appendChild(button('Previous', page > 1 ? page - 1 : null));
    // Page numbers: first, last, and two either side of the current page, with … for gaps.
    var last = 0;
    for (var p = 1; p <= pages; p++) {
      if (p === 1 || p === pages || Math.abs(p - page) <= 2) {
        if (last && p - last > 1) { var gap = document.createElement('span'); gap.className = 'lt-gap'; gap.textContent = '…'; pagesNav.appendChild(gap); }
        pagesNav.appendChild(button(String(p), p, { current: p === page, aria: 'Page ' + p }));
        last = p;
      }
    }
    pagesNav.appendChild(button('Next', page < pages ? page + 1 : null));
  }

  sizeSel.addEventListener('change', function () {
    try { localStorage.setItem(KEY, sizeSel.value); } catch (e) { /* ignore */ }
    page = 1; render();
  });
  quick.addEventListener('input', function () { page = 1; render(); });   // Enter also asks the server

  // ---- Year and month: reload the list for the chosen period (a new year starts from All months) ----
  var month = form.querySelector('#lt-month');
  form.querySelectorAll('[data-autosubmit]').forEach(function (sel) {
    sel.addEventListener('change', function () {
      if (sel.id === 'lt-year' && month) month.value = '';
      form.submit();
    });
  });

  // ---- Advanced Filters panel ----
  var adv = form.querySelector('[data-adv-toggle]');
  var panel = adv && document.getElementById(adv.getAttribute('aria-controls'));
  if (panel) adv.addEventListener('click', function () {
    var open = panel.hidden;
    panel.hidden = !open;
    adv.setAttribute('aria-expanded', String(open));
    if (open) { var first = panel.querySelector('input,select'); if (first) first.focus(); }
  });

  // ---- ⋮ menu ----
  var menuBtn = form.querySelector('[data-menu-toggle]');
  var menu = menuBtn && document.getElementById(menuBtn.getAttribute('aria-controls'));
  function setMenu(open) { menu.hidden = !open; menuBtn.setAttribute('aria-expanded', String(open)); }
  if (menu) {
    menuBtn.addEventListener('click', function () { setMenu(menu.hidden); if (!menu.hidden) menu.querySelector('[role="menuitem"]').focus(); });
    document.addEventListener('click', function (e) { if (!menu.hidden && !e.target.closest('.lt-more')) setMenu(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !menu.hidden) { setMenu(false); menuBtn.focus(); } });
  }

  render();
})();
