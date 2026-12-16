// Filters a list as you type (Requests: JO No., project name, reference; Projects: JO No., project name). Enter or Search also asks the server.
(function () {
  var box = document.getElementById('q');
  var rows = Array.prototype.slice.call(document.querySelectorAll('#results tr[data-search]'));
  var none = document.getElementById('no-match'), count = document.getElementById('shown-count');
  if (!box || !rows.length) return;
  function run() {
    var words = box.value.toLowerCase().trim().split(/\s+/).filter(Boolean), shown = 0;
    rows.forEach(function (tr) {
      var text = tr.getAttribute('data-search');
      var ok = words.every(function (w) { return text.indexOf(w) >= 0; });
      tr.hidden = !ok;
      if (ok) shown++;
    });
    none.hidden = shown > 0;
    var noun = count.getAttribute('data-noun');
    count.textContent = noun ? shown + ' ' + noun : shown + ' request' + (shown === 1 ? '' : 's') + ' shown.';
  }
  box.addEventListener('input', run);
})();

// Requests page: the Advanced filter button opens and closes the filter panel.
(function () {
  var btn = document.querySelector('[data-adv-toggle]');
  var panel = btn && document.getElementById(btn.getAttribute('aria-controls'));
  if (!panel) return;
  btn.addEventListener('click', function () {
    var open = panel.hidden;
    panel.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    if (open) { var first = panel.querySelector('input,select'); if (first) first.focus(); }
  });
})();
