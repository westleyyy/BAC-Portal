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
