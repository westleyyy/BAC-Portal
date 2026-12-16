// Runs in <head> before the page paints, so the saved theme shows without a flash.
(function () {
  if (window.self !== window.top) document.documentElement.classList.add('in-frame');   // inside the View details popup
  try {
    var t = localStorage.getItem('ba-theme');
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
    if (localStorage.getItem('ba-side') === 'collapsed') document.documentElement.classList.add('side-collapsed');
  } catch (e) { /* storage blocked: follow the system theme */ }
})();
