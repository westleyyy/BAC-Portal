// "View details" (and any link or row that opens a request) shows the request in a popup
// instead of leaving the page. Ctrl/Cmd/middle-click still opens it in a new tab.
//
// Footer: the buttons are whatever actions the viewer has on this request (Approve, Return,
// Release budget, Submit amount, Confirm amount, ...). They are taken from the "Your action"
// section of the page, whose own buttons are then hidden. One Remarks box in the footer feeds
// whichever action is pressed. No actions: no footer.
(function () {
  var DETAIL = /^\/requests\/(\d+)\/?$/;
  var modal, frame, title, foot, remarks, btns, err, lastFocus;

  function build() {
    modal = document.createElement('div');
    modal.className = 'dm';
    modal.hidden = true;
    modal.innerHTML =
      '<div class="dm-backdrop" data-dm-close></div>' +
      '<div class="dm-box" role="dialog" aria-modal="true" aria-labelledby="dm-title">' +
        '<header class="dm-head"><h2 id="dm-title">Request details</h2>' +
          '<button type="button" class="dm-x" data-dm-close aria-label="Close">&times;</button></header>' +
        '<div class="dm-body"><iframe class="dm-frame" title="Request details"></iframe></div>' +
        '<div class="dm-foot" hidden>' +
          '<label class="dm-remarks" hidden><span class="sr">Remarks</span>' +
            '<textarea rows="1" maxlength="500" placeholder="Remarks"></textarea></label>' +
          '<div class="dm-btns"></div>' +
          '<p class="dm-err" role="alert" hidden></p>' +
        '</div>' +
      '</div>';
    document.body.appendChild(modal);
    frame = modal.querySelector('iframe');
    title = modal.querySelector('#dm-title');
    foot = modal.querySelector('.dm-foot');
    remarks = foot.querySelector('textarea');
    btns = foot.querySelector('.dm-btns');
    err = foot.querySelector('.dm-err');

    modal.addEventListener('click', function (e) { if (e.target.closest('[data-dm-close]')) close(); });
    remarks.addEventListener('input', function () { err.hidden = true; remarks.removeAttribute('aria-invalid'); });

    frame.addEventListener('load', function () {
      var loc, doc;
      try { loc = frame.contentWindow.location; doc = frame.contentDocument; } catch (e) { return; }
      if (!loc || loc.href === 'about:blank') return;
      // Signed out or sent elsewhere: continue in the main window.
      if (!/[?&]modal=1/.test(loc.search)) { window.location.href = loc.pathname + loc.search + loc.hash; return; }
      var t = (doc.title || '').replace(/\s*\|.*$/, '').trim();
      if (t) title.textContent = t + ' Details';
      setFooter(doc);
      modal.classList.remove('loading');
    });
  }

  function showError(msg, focusRemarks) {
    err.textContent = msg;
    err.hidden = false;
    if (focusRemarks) { remarks.setAttribute('aria-invalid', 'true'); remarks.focus(); }
  }

  // Build the footer from the page's action forms.
  function setFooter(doc) {
    btns.innerHTML = '';
    err.hidden = true;
    var section = doc.getElementById('return');           // "Your action"
    if (!section) { foot.hidden = true; return; }
    var actions = [], needsRemarks = false, anyRemarks = false;

    section.querySelectorAll('form').forEach(function (f) {
      var submit = f.querySelector('button[type="submit"]');
      if (!submit) return;
      var box = f.querySelector('textarea[name="remarks"]');
      if (box) {
        anyRemarks = true;
        if (box.required) needsRemarks = true;
        // Remarks are typed in the footer instead.
        box.hidden = true;
        var lab = box.id && f.querySelector('label[for="' + box.id + '"]');
        if (lab) lab.hidden = true;
      }
      if (/\/approve$/.test(f.getAttribute('action'))) anyRemarks = true;   // approve takes optional remarks too
      submit.hidden = true;
      // Nothing left to read or fill in: hide the whole form.
      var left = [].some.call(f.querySelectorAll('input:not([type="hidden"]), select, textarea, p, h3'), function (x) { return !x.hidden; });
      if (!left) f.hidden = true;
      actions.push({ form: f, box: box, label: submit.textContent.trim(), danger: submit.classList.contains('danger') });
    });
    section.querySelectorAll('a.btn[href]').forEach(function (a) {     // e.g. Edit and resubmit
      a.hidden = true;
      actions.push({ link: a.getAttribute('href'), label: a.textContent.trim() });
    });
    // Hide the "Your action" card if nothing in it is still visible.
    var visible = [].some.call(section.querySelectorAll('form'), function (f) { return !f.hidden; });
    if (!visible) section.hidden = true;

    foot.hidden = !actions.length;
    if (!actions.length) return;
    remarks.parentNode.hidden = !anyRemarks;
    remarks.placeholder = needsRemarks ? 'Remarks (required to return)' : 'Remarks (optional)';

    actions.forEach(function (a) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = a.danger ? 'dm-btn dm-danger' : 'dm-btn';
      b.textContent = a.label;
      b.addEventListener('click', function () { run(a, doc); });
      btns.appendChild(b);
    });
  }

  function run(a, doc) {
    err.hidden = true;
    if (a.link) { window.location.href = a.link; return; }
    var f = a.form, text = remarks.value.trim();
    if (a.box) {
      a.box.value = text;
      if (a.box.required && text.length < (Number(a.box.getAttribute('minlength')) || 1)) {
        showError('Write the reason in Remarks (at least ' + (a.box.getAttribute('minlength') || 1) + ' characters).', true);
        return;
      }
    } else if (text && /\/approve$/.test(f.getAttribute('action'))) {
      var extra = doc.createElement('input');
      extra.type = 'hidden'; extra.name = 'remarks'; extra.value = text;
      f.appendChild(extra);
    }
    if (a.danger && !f.getAttribute('data-confirm') && !window.confirm(a.label + '?')) return;
    // After the action, come back to the page the popup was opened from.
    var from = f.querySelector('input[name="from"]');
    if (from) from.value = 'popup';
    var page = f.querySelector('input[name="page"]') || f.appendChild(Object.assign(doc.createElement('input'), { type: 'hidden', name: 'page' }));
    page.value = location.pathname + location.search;
    // Other fields (amount, receipts) are checked inside the page, which scrolls to them.
    if (!f.checkValidity()) {
      f.hidden = false;
      f.closest('section').hidden = false;
      f.reportValidity();
      showError('Fill in the highlighted field above first.');
      return;
    }
    btns.querySelectorAll('button').forEach(function (x) { x.disabled = true; });         // stop a double click
    setTimeout(function () { btns.querySelectorAll('button').forEach(function (x) { x.disabled = false; }); }, 4000);
    if (f.requestSubmit) f.requestSubmit(); else f.submit();
  }

  function open(path, hash) {
    if (!modal) build();
    lastFocus = document.activeElement;
    title.textContent = 'Request details';
    foot.hidden = true;
    btns.innerHTML = '';
    remarks.value = '';
    err.hidden = true;
    modal.classList.add('loading');
    frame.src = path + '?modal=1' + (hash || '');
    modal.hidden = false;
    document.documentElement.classList.add('dm-open');
    modal.querySelector('.dm-x').focus();
  }
  function close() {
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    frame.src = 'about:blank';
    document.documentElement.classList.remove('dm-open');
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  function target(el) {
    var a = el.closest('a[href]');
    if (a && !a.target && a.origin === location.origin && DETAIL.test(a.pathname)) return { path: a.pathname.replace(/\/$/, ''), hash: a.hash };
    var tr = !a && !el.closest('button,input,select,textarea,label') && el.closest('tr[data-href]');
    if (tr) {
      var u = new URL(tr.dataset.href, location.href);
      if (DETAIL.test(u.pathname)) return { path: u.pathname.replace(/\/$/, ''), hash: u.hash };
    }
    return null;
  }

  // Capture phase so this runs before the row-click handler in ui.js.
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    if (String(window.getSelection())) return;
    var t = target(e.target);
    if (!t) return;
    e.preventDefault();
    e.stopPropagation();
    open(t.path, t.hash);
  }, true);

  document.addEventListener('keydown', function (e) {
    if (!modal || modal.hidden) return;
    if (e.key === 'Escape') { close(); return; }
    if (e.key === 'Tab') {                                     // keep focus inside the popup
      var f = [].filter.call(modal.querySelectorAll('.dm-box button, .dm-box textarea, .dm-box iframe'), function (x) { return !x.closest('[hidden]') && !x.hidden && !x.disabled; });
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });
  // Escape pressed while focus is inside the popup's page.
  window.addEventListener('message', function (e) { if (e.origin === location.origin && e.data === 'dm-close') close(); });
})();
