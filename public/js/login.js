// Caps Lock warning and protection against submitting twice.
(function () {
  var form = document.getElementById('login-form');
  var pw = document.getElementById('password');
  var caps = document.getElementById('caps');
  var btn = form.querySelector('button[type="submit"]');
  function check(e) { if (e.getModifierState) caps.hidden = !e.getModifierState('CapsLock'); }
  pw.addEventListener('keydown', check);
  pw.addEventListener('keyup', check);
  pw.addEventListener('blur', function () { caps.hidden = true; });
  form.addEventListener('submit', function () { btn.disabled = true; btn.textContent = 'Logging in…'; });
  // Coming back with the browser's Back button must not leave the button stuck.
  window.addEventListener('pageshow', function () { btn.disabled = false; btn.textContent = 'Log in'; });
})();
