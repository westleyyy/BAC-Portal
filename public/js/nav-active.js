// Marks the current page in the left-side menu.
(function () {
  var path = location.pathname;
  document.querySelectorAll('.side-nav a').forEach(function (a) {
    var h = a.getAttribute('href');
    if (path === h || (h !== '/dashboard' && path.indexOf(h + '/') === 0) || (h === '/dashboard' && path.indexOf('/dashboard/') === 0)) a.setAttribute('aria-current', 'page');
  });
})();
