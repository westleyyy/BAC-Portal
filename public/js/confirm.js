// Any form with data-confirm="..." asks "Are you sure?" before it is submitted (styled box from ui.js;
// the browser's own box if that is not available). A form already confirmed (data-confirmed) goes straight through.
document.addEventListener('submit', function (e) {
  var f = e.target, msg = f.getAttribute && f.getAttribute('data-confirm');
  if (!msg) return;
  if (f.dataset.confirmed === '1') { delete f.dataset.confirmed; return; }
  e.preventDefault();
  var btn = e.submitter, danger = !!(btn && btn.classList.contains('danger'));
  var ask = window.BA && window.BA.confirm ? window.BA.confirm({ message: msg, ok: btn ? btn.textContent.trim() : 'Yes, continue', danger: danger })
    : Promise.resolve(window.confirm(msg));
  ask.then(function (ok) {
    if (!ok) return;
    f.dataset.confirmed = '1';
    if (f.requestSubmit) f.requestSubmit(btn && btn.form === f ? btn : undefined); else f.submit();
  });
});
