// Runs in <head> before the page paints, so the saved theme shows without a flash.
(function () {
  try {
    var t = localStorage.getItem('ba-theme');
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
  } catch (e) { /* storage blocked: follow the system theme */ }
})();
