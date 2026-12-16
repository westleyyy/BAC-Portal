// Tables marked data-grid="Name" get an Excel button, a search box and click-to-sort column headers.
// Inside the View details popup, Escape closes the popup.
if (document.body.classList.contains("in-modal") && window.parent !== window) {
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") window.parent.postMessage("dm-close", location.origin); });
}
(function () {
  function cellText(td) { return td ? td.textContent.replace(/\s+/g, ' ').trim() : ''; }
  function asNumber(s) {
    var t = s.replace(/[₱,\s]|PHP/g, '');
    return /^-?\d+(\.\d+)?$/.test(t) ? parseFloat(t) : null;
  }

  document.querySelectorAll('table[data-grid]').forEach(function (table) {
    var name = table.getAttribute('data-grid') || 'Table';
    var tbody = table.tBodies[0];
    if (!tbody) return;
    var rows = [].slice.call(tbody.rows);
    var heads = [].slice.call(table.tHead.rows[0].cells);
    var wrap = table.closest('.tw') || table;

    // Toolbar: Excel on the left, search on the right (as in Manage Staff).
    var bar = document.createElement('div');
    bar.className = 'grid-bar';
    bar.innerHTML =
      '<button type="button" class="grid-excel">Excel</button>' +
      '<label class="grid-search"><span class="sr">Search ' + name.replace(/[<>&"]/g, '') + '</span>' +
      '<input type="search" placeholder="Search ..." autocomplete="off"></label>';
    wrap.parentNode.insertBefore(bar, wrap);
    var none = document.createElement('p');
    none.className = 'empty';
    none.hidden = true;
    none.textContent = 'No matching rows.';
    wrap.parentNode.insertBefore(none, wrap.nextSibling);

    // Search
    var input = bar.querySelector('input');
    input.addEventListener('input', function () {
      var q = input.value.trim().toLowerCase(), shown = 0;
      rows.forEach(function (tr) {
        var hit = !q || tr.textContent.toLowerCase().indexOf(q) !== -1;
        tr.hidden = !hit;
        if (hit) shown++;
      });
      none.hidden = shown > 0;
    });

    // Sort
    heads.forEach(function (th, i) {
      if (th.querySelector('.sr')) return;
      th.classList.add('sortable');
      th.setAttribute('tabindex', '0');
      th.setAttribute('aria-sort', 'none');
      th.insertAdjacentHTML('beforeend', '<span class="sort-ico" aria-hidden="true"></span>');
      function go() {
        var dir = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending';
        heads.forEach(function (h) { if (h.classList.contains('sortable')) h.setAttribute('aria-sort', 'none'); });
        th.setAttribute('aria-sort', dir);
        var sign = dir === 'ascending' ? 1 : -1;
        rows.slice().sort(function (a, b) {
          var x = cellText(a.cells[i]), y = cellText(b.cells[i]);
          var nx = asNumber(x), ny = asNumber(y);
          if (nx !== null && ny !== null) return (nx - ny) * sign;
          return x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' }) * sign;
        }).forEach(function (tr) { tbody.appendChild(tr); });
      }
      th.addEventListener('click', go);
      th.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    });

    // Excel: a CSV file that opens in Excel (only the rows currently shown, in the current order).
    bar.querySelector('.grid-excel').addEventListener('click', function () {
      var cols = heads.map(function (th, i) { return { i: i, label: th.textContent.trim() }; })
        .filter(function (c) { return c.label && !heads[c.i].querySelector('.sr') && c.label !== 'Photo'; });
      function q(s) { return '"' + String(s).replace(/"/g, '""') + '"'; }
      var lines = [cols.map(function (c) { return q(c.label); }).join(',')];
      [].forEach.call(tbody.rows, function (tr) {
        if (tr.hidden) return;
        lines.push(cols.map(function (c) { return q(cellText(tr.cells[c.i])); }).join(','));
      });
      var blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') + '.csv';
      a.target = '_self';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    });
  });
})();
