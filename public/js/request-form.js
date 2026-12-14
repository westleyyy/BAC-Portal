// ---- Expense items, JO No. autofill ----
(function () {
  var list = document.getElementById('items'), tpl = document.getElementById('item-tpl');
  var tot = document.getElementById('tot'), add = document.getElementById('add-item');
  var jo = document.getElementById('project_id'), pname = document.getElementById('project_name');
  var MAX = Number(list.dataset.max) || 20;

  function money(n) { return '\u20B1' + n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function chosen() { return jo.options[jo.selectedIndex] || null; }

  function total() {
    var t = 0;
    list.querySelectorAll('[data-item]').forEach(function (el) {
      t += (parseFloat(el.querySelector('[name=qty]').value) || 0) * (parseFloat(el.querySelector('[name=unit_cost]').value) || 0);
    });
    tot.textContent = 'Estimated total: ' + money(t);
  }

  // Project name and every item's account no. come from the chosen JO No.
  function fillFromJo() {
    var o = chosen();
    pname.value = o ? o.getAttribute('data-name') : '';
    var no = o ? o.getAttribute('data-jo') : '';
    list.querySelectorAll('[data-accno]').forEach(function (f) { f.value = no; });
  }

  function renumber() {
    var items = list.querySelectorAll('[data-item]');
    items.forEach(function (el, i) {
      el.querySelector('[data-num]').textContent = i + 1;
      el.querySelectorAll('[data-id]').forEach(function (f) { f.id = f.dataset.id + '_' + i; });
      el.querySelectorAll('label[data-for]').forEach(function (l) { l.htmlFor = l.dataset.for + '_' + i; });
      el.querySelector('[data-remove]').hidden = items.length === 1;
    });
    add.disabled = items.length >= MAX;
    fillFromJo();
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
  jo.addEventListener('change', fillFromJo);
  renumber();
})();

// ---- Tabs (Details / Expense details) and the attachment picker ----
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

  var input = document.getElementById('attachments'), picked = document.getElementById('att-picked'), badge = document.getElementById('att-count');
  var type = document.getElementById('request_type'), note = document.getElementById('att-required');
  var MAX = Number(input.dataset.max) || 5, MAXB = 5 * 1024 * 1024, OK = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

  function kept() {
    var all = form.querySelectorAll('[data-existing]'), n = all.length;
    all.forEach(function (c) { if (c.checked) n--; });
    return n;
  }
  function size(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
  function refresh(report) {
    var files = Array.prototype.slice.call(input.files), msg = '';
    var payment = type.value === 'Payment Request';
    picked.innerHTML = '';
    files.forEach(function (f) {
      var li = document.createElement('li');
      li.textContent = f.name + ' (' + size(f.size) + ')';           // textContent: file names are never read as HTML
      picked.appendChild(li);
      if (OK.indexOf(f.type) < 0) msg = '"' + f.name + '" must be a JPG, PNG, WEBP or PDF.';
      else if (f.size > MAXB) msg = '"' + f.name + '" is larger than 5 MB.';
    });
    var count = kept() + files.length;
    if (!msg && count > MAX) msg = 'You can attach up to ' + MAX + ' files in total.';
    if (!msg && payment && count === 0) msg = 'A Payment Request needs at least one attachment.';
    note.hidden = !payment;
    input.setCustomValidity(msg);
    if (msg && report) input.reportValidity();
    badge.textContent = count ? String(count) : '';
  }
  input.addEventListener('change', function () { refresh(true); });
  type.addEventListener('change', function () { refresh(false); });
  form.querySelectorAll('[data-existing]').forEach(function (c) { c.addEventListener('change', function () { refresh(true); }); });
  refresh(false);
})();
