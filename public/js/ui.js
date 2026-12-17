// Stacked tables on phones, clickable rows, and Save buttons that light up after a change.
document.querySelectorAll('.tw table').forEach(function (t) {
  var heads = [].map.call(t.querySelectorAll('thead th'), function (th) { return th.querySelector('.sr') ? '' : th.textContent.trim(); });
  t.querySelectorAll('tbody tr').forEach(function (tr) {
    [].forEach.call(tr.cells, function (td, i) { if (heads[i]) td.setAttribute('data-label', heads[i]); });
  });
  t.classList.add('stack');
});
document.addEventListener('click', function (e) {
  var tr = e.target.closest('tr[data-href]');
  if (tr && !e.target.closest('a,button,input,select') && !String(window.getSelection())) location.href = tr.dataset.href;
});
document.querySelectorAll('button[data-save]').forEach(function (b) {
  var fields = [].filter.call(b.form.elements, function (f) { return f.name && f.type !== 'hidden'; });
  function check() {
    var changed = fields.some(function (f) {
      return f.tagName === 'SELECT' ? !f.options[f.selectedIndex].defaultSelected : f.value !== f.defaultValue;
    });
    b.disabled = !changed;
    b.classList.toggle('outline', !changed);
  }
  fields.forEach(function (f) { f.addEventListener('input', check); f.addEventListener('change', check); });
  check();
});

// Excel export shared by tables: saves the given rows of a table as a CSV file that opens in Excel.
// Columns with no heading (or a screen-reader-only heading) and names in `skip` are left out.
// A cell with a second line (a <small> under the main text) is written as "main / second".
window.BA = window.BA || {};
window.BA.exportTable = function (table, rows, name, skip) {
  skip = skip || [];
  var heads = [].slice.call(table.tHead.rows[0].cells);
  var cols = heads.map(function (th, i) { return { i: i, label: th.textContent.trim(), sr: !!th.querySelector('.sr') }; })
    .filter(function (c) { return c.label && !c.sr && skip.indexOf(c.label) === -1; });
  function text(td) {
    if (!td) return '';
    return [].map.call(td.childNodes, function (n) { return n.textContent.replace(/\s+/g, ' ').trim(); })
      .filter(Boolean).join(' / ');
  }
  function q(s) { return '"' + String(s).replace(/"/g, '""') + '"'; }
  var lines = [cols.map(function (c) { return q(c.label); }).join(',')];
  rows.forEach(function (tr) { lines.push(cols.map(function (c) { return q(text(tr.cells[c.i])); }).join(',')); });
  var blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = String(name || 'export').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') + '.csv';
  document.body.appendChild(a);
  a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
};

// "Are you sure?" box in the portal's style (replaces the browser's confirm()).
// BA.confirm({ title, message, ok, danger }) resolves to true (confirmed) or false (cancelled).
window.BA.confirm = function (opts) {
  opts = typeof opts === 'string' ? { message: opts } : (opts || {});
  return new Promise(function (resolve) {
    var last = document.activeElement;
    var wrap = document.createElement('div');
    wrap.className = 'ba-confirm';
    wrap.innerHTML =
      '<div class="ba-confirm-backdrop"></div>' +
      '<div class="ba-confirm-box" role="alertdialog" aria-modal="true" aria-labelledby="ba-confirm-t" aria-describedby="ba-confirm-m">' +
        '<h2 id="ba-confirm-t"></h2><p id="ba-confirm-m"></p>' +
        '<div class="ba-confirm-btns"><button type="button" class="btn small outline" data-no>Cancel</button>' +
        '<button type="button" class="btn small" data-yes></button></div>' +
      '</div>';
    wrap.querySelector('h2').textContent = opts.title || 'Please confirm';
    wrap.querySelector('p').textContent = opts.message || 'Are you sure?';
    var yes = wrap.querySelector('[data-yes]'), no = wrap.querySelector('[data-no]');
    yes.textContent = opts.ok || 'Yes, continue';
    if (opts.danger) yes.classList.add('danger');
    function done(ok) {
      document.removeEventListener('keydown', key, true);
      wrap.remove();
      if (last && last.focus) last.focus();
      resolve(ok);
    }
    function key(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
      else if (e.key === 'Tab') { e.preventDefault(); (document.activeElement === yes ? no : yes).focus(); }   // keep focus on the two buttons
    }
    yes.addEventListener('click', function () { done(true); });
    no.addEventListener('click', function () { done(false); });
    wrap.querySelector('.ba-confirm-backdrop').addEventListener('click', function () { done(false); });
    document.addEventListener('keydown', key, true);
    document.body.appendChild(wrap);
    (opts.danger ? no : yes).focus();             // a Return defaults to Cancel, so Enter never returns by accident
  });
};
