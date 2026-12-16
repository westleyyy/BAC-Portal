// Side menu: collapse to an icon rail on wide screens, slide-in drawer on phones.
// The collapsed choice is remembered; theme-init.js applies it before the page paints.
(function () {
  var root = document.documentElement;
  var toggle = document.querySelector('[data-side-toggle]');
  var opener = document.querySelector('[data-side-open]');
  var backdrop = document.querySelector('[data-side-close]');
  if (!toggle) return;
  var phone = window.matchMedia('(max-width: 860px)');

  function label() {
    var text;
    if (phone.matches) text = 'Close menu';
    else text = root.classList.contains('side-collapsed') ? 'Expand menu' : 'Collapse menu';
    toggle.setAttribute('aria-label', text);
    toggle.title = text;
    toggle.setAttribute('aria-expanded', String(phone.matches ? root.classList.contains('side-open') : !root.classList.contains('side-collapsed')));
  }
  function setOpen(open) {
    root.classList.toggle('side-open', open);
    if (backdrop) backdrop.hidden = !open;
    if (opener) opener.setAttribute('aria-expanded', String(open));
    label();
  }

  toggle.addEventListener('click', function () {
    if (phone.matches) { setOpen(false); return; }
    var collapsed = root.classList.toggle('side-collapsed');
    try { localStorage.setItem('ba-side', collapsed ? 'collapsed' : 'expanded'); } catch (e) { /* ignore */ }
    label();
  });
  if (opener) opener.addEventListener('click', function () { setOpen(true); });
  if (backdrop) backdrop.addEventListener('click', function () { setOpen(false); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && root.classList.contains('side-open')) { setOpen(false); if (opener) opener.focus(); }
  });
  (phone.addEventListener ? phone.addEventListener.bind(phone, 'change') : phone.addListener.bind(phone))(function () { setOpen(false); });

  label();
  // Turn on animations only after the first paint so the saved state doesn't animate in.
  requestAnimationFrame(function () { root.classList.add('side-ready'); });
})();
