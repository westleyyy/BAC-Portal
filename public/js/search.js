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
