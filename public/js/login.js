// Login page: Caps Lock warning, Remember me (username on this device), Secure Connection badge,
// and protection against submitting twice.
(function () {
  var form = document.getElementById('login-form');
  var id = document.getElementById('identifier');
  var pw = document.getElementById('password');
  var caps = document.getElementById('caps');
  var remember = document.getElementById('remember');
  var btn = form.querySelector('button[type="submit"]');
  var label = btn.querySelector('span');
  var KEY = 'ba-remember-user';

  function check(e) { if (e.getModifierState) caps.hidden = !e.getModifierState('CapsLock'); }
  pw.addEventListener('keydown', check);
  pw.addEventListener('keyup', check);
  pw.addEventListener('blur', function () { caps.hidden = true; });

  // Remember me: fill in the saved Gmail / username.
  try {
    var saved = localStorage.getItem(KEY);
    if (saved) {
      remember.checked = true;
      if (!id.value) { id.value = saved; pw.focus(); }
    }
  } catch (e) { /* storage blocked */ }

  // Only claim a secure connection when the page really is on HTTPS.
  if (location.protocol === 'https:') document.getElementById('secure-pill').hidden = false;

  form.addEventListener('submit', function () {
    try {
      if (remember.checked && id.value.trim()) localStorage.setItem(KEY, id.value.trim());
      else localStorage.removeItem(KEY);
    } catch (e) { /* ignore */ }
    btn.disabled = true;
    label.textContent = 'Logging in…';
  });
  // Coming back with the browser's Back button must not leave the button stuck.
  window.addEventListener('pageshow', function () { btn.disabled = false; label.textContent = 'Log in'; });
})();
