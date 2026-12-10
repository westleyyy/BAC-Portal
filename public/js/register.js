(function () {
  var p = document.getElementById('password'), c = document.getElementById('confirm_password'), m = document.getElementById('match');
  function check() { m.textContent = c.value ? (p.value === c.value ? 'Passwords match' : 'Passwords do not match') : ''; }
  p.addEventListener('input', check);
  c.addEventListener('input', check);
})();
