(function () {
  var list = document.getElementById('items'), tpl = document.getElementById('item-tpl');
  var tot = document.getElementById('tot'), add = document.getElementById('add-item');
  var MAX = Number(list.dataset.max) || 20;

  function money(n) { return '\u20B1' + n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

  function total() {
    var t = 0;
    list.querySelectorAll('[data-item]').forEach(function (el) {
      t += (parseFloat(el.querySelector('[name=qty]').value) || 0) * (parseFloat(el.querySelector('[name=unit_cost]').value) || 0);
    });
    tot.textContent = 'Estimated total: ' + money(t);
  }

  // Keep ids, labels and the photo field name in step with the item's position (the server pairs photo_N with item N).
  function renumber() {
    var items = list.querySelectorAll('[data-item]');
    items.forEach(function (el, i) {
      el.querySelector('[data-num]').textContent = i + 1;
      el.querySelectorAll('[data-id]').forEach(function (f) { f.id = f.dataset.id + '_' + i; });
      el.querySelectorAll('label[data-for]').forEach(function (l) { l.htmlFor = l.dataset.for + '_' + i; });
      el.querySelector('[data-photo]').name = 'photo_' + i;
      el.querySelector('[data-remove]').hidden = items.length === 1;
    });
    add.disabled = items.length >= MAX;
    total();
  }

  add.addEventListener('click', function () {
    list.appendChild(tpl.content.cloneNode(true));
    renumber();
    list.lastElementChild.querySelector('select').focus();
  });
  list.addEventListener('click', function (e) {
    var b = e.target.closest('[data-remove]');
    if (!b) return;
    b.closest('[data-item]').remove();
    renumber();
  });
  list.addEventListener('input', total);
  list.addEventListener('change', function (e) {
    if (!e.target.matches('[data-photo]')) return;
    var f = e.target.files[0];
    e.target.setCustomValidity(f && f.size > 5 * 1024 * 1024 ? 'Photo must be 5 MB or smaller.' : '');
    e.target.reportValidity();
  });
  renumber();
})();

// ---- Tabs (Details / Attachments / Expense details) and the attachment picker ----
(function () {
  var form = document.getElementById('req-form');
  var tabs = Array.prototype.slice.call(form.querySelectorAll('[role=tab]'));
  var panels = tabs.map(function (t) { return document.getElementById(t.getAttribute('aria-controls')); });

  function show(id) {
    tabs.forEach(function (t, i) {
      var on = panels[i].id === id;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      panels[i].hidden = !on;
    });
  }
  tabs.forEach(function (t, i) {
    t.addEventListener('click', function () { show(panels[i].id); });
    t.addEventListener('keydown', function (e) {                       // arrow keys move between tabs
      var j = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : -1;
      if (j < 0 || j >= tabs.length) return;
      e.preventDefault();
      show(panels[j].id);
      tabs[j].focus();
    });
  });
  // A required field in a hidden tab would block the submit silently: open its tab first.
  form.addEventListener('invalid', function (e) {
    var p = e.target.closest && e.target.closest('[role=tabpanel]');
    if (p && p.hidden) show(p.id);
  }, true);
  show('panel-details');

  var MAX = 5, MAXB = 5 * 1024 * 1024, OK = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
  var input = document.getElementById('attachments'), picked = document.getElementById('att-picked'), badge = document.getElementById('att-count');

  function kept() {
    var all = form.querySelectorAll('[data-existing]'), n = all.length;
    all.forEach(function (c) { if (c.checked) n--; });
    return n;
  }
  function size(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
  function refresh() {
    var files = Array.prototype.slice.call(input.files), msg = '';
    picked.innerHTML = '';
    files.forEach(function (f) {
      var li = document.createElement('li');
      li.textContent = f.name + ' (' + size(f.size) + ')';           // textContent: file names are never read as HTML
      picked.appendChild(li);
      if (OK.indexOf(f.type) < 0) msg = '"' + f.name + '" must be a JPG, PNG, WEBP or PDF.';
      else if (f.size > MAXB) msg = '"' + f.name + '" is larger than 5 MB.';
    });
    if (!msg && kept() + files.length > MAX) msg = 'You can attach up to ' + MAX + ' files in total.';
    input.setCustomValidity(msg);
    if (msg) input.reportValidity();
    var total = kept() + files.length;
    badge.textContent = total ? String(total) : '';
  }
  input.addEventListener('change', refresh);
  form.querySelectorAll('[data-existing]').forEach(function (c) { c.addEventListener('change', refresh); });
  refresh();
})();
