// "View details" (and any link or row that opens a request) shows the request in a popup
// instead of leaving the page. Ctrl/Cmd/middle-click still opens it in a new tab.
//
// Footer: the buttons are whatever actions the viewer has on this request (Approve, Return,
// Release budget, Submit amount, Confirm amount, ...). They are taken from the "Your action"
// section of the page, whose own buttons are then hidden. One Remarks box in the footer feeds
// whichever action is pressed. A form with [data-footer-fields] (Submit amount) also moves its
// amount and files (topsheet or proof) into the footer, beside its button. No actions: no footer.
(function () {
  var DETAIL = /^\/requests\/(\d+)\/?$/;
  var QUESTION = {
    approve: 'approve {ref}',
    'return': 'return {ref} to the requester',
    release: 'release the budget for {ref}',
    liquidation: 'submit {amount} as the amount spent for {ref}',
    amountok: 'approve the amount spent for {ref}',
    amountback: 'return the amount spent for {ref} to the requester',
    sendback: 'return the amount spent for {ref}',
    liquidate: 'confirm the amount spent for {ref}',
    topup: 'release the reimbursement for {ref}',
    receive: 'confirm that you received the reimbursement for {ref}',
    giveback: 'confirm that you returned the unspent money for {ref}',
    confirm: 'confirm that you received the returned money for {ref}',
  };
  var modal, frame, title, foot, remarks, fields, hint, btns, err, lastFocus, ref = '';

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
          '<div class="dm-fields" hidden></div>' +
          '<div class="dm-btns"></div>' +
          '<p class="dm-hint" aria-live="polite" hidden></p>' +
          '<p class="dm-err" role="alert" hidden></p>' +
        '</div>' +
      '</div>';
    document.body.appendChild(modal);
    frame = modal.querySelector('iframe');
    title = modal.querySelector('#dm-title');
    foot = modal.querySelector('.dm-foot');
    remarks = foot.querySelector('textarea');
    btns = foot.querySelector('.dm-btns');
    fields = foot.querySelector('.dm-fields');
    hint = foot.querySelector('.dm-hint');
    err = foot.querySelector('.dm-err');

    modal.addEventListener('click', function (e) { if (e.target.closest('[data-dm-close]')) close(); });
    remarks.addEventListener('input', function () { err.hidden = true; remarks.removeAttribute('aria-invalid'); });

    frame.addEventListener('load', function () {
      var loc, doc;
      try { loc = frame.contentWindow.location; doc = frame.contentDocument; } catch (e) { return; }
      if (!loc || loc.href === 'about:blank') return;
      // Signed out or sent elsewhere: continue in the main window.
      if (!/[?&]modal=1/.test(loc.search)) { window.location.href = loc.pathname + loc.search + loc.hash; return; }
      var t = (doc.title || '').replace(/\s*\|.*$/, '').trim(), main = doc.querySelector('[data-heading]');
      ref = main ? main.getAttribute('data-ref') : t;
      if (main || t) title.textContent = main ? main.getAttribute('data-heading') : t + ' Details';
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
    fields.innerHTML = ''; fields.hidden = true; hint.hidden = true;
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
      var moved = f.querySelector('[data-footer-fields]');
      if (moved) { moved.hidden = true; addFields(f, moved, doc); }
      // Nothing left to read or fill in: hide the whole form.
      var left = [].some.call(f.querySelectorAll('input:not([type="hidden"]), select, textarea, p, h3'), function (x) { return !x.hidden; });
      if (!left) f.hidden = true;
      actions.push({ form: f, box: box, moved: moved, label: submit.textContent.trim(), danger: submit.classList.contains('danger') });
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

    // Return-type buttons on the left, Approve / Submit / Confirm on the right.
    actions.sort(function (x, y) { return (y.danger ? 1 : 0) - (x.danger ? 1 : 0); });
    actions.forEach(function (a) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = a.danger ? 'dm-btn dm-danger' : 'dm-btn';
      b.textContent = a.label;
      b.addEventListener('click', function () { run(a, doc); });
      btns.appendChild(b);
    });
  }

  // Amount and files in the footer (Submit amount, proof of payment). Typing the amount updates the page's own
  // comparison with the released budget, which is shown under the footer.
  function addFields(f, moved, doc) {
    var amtSrc = moved.querySelector('[data-footer-amount]'), fileSrc = moved.querySelector('[data-footer-files]');
    var hintSrc = moved.querySelector('[data-footer-hint]');
    fields.hidden = false;
    if (amtSrc) {
      var lab = document.createElement('label');
      lab.className = 'dm-amount';
      lab.innerHTML = '<span class="sr">Amount spent</span><span aria-hidden="true">&#8369;</span><input inputmode="decimal" autocomplete="off" placeholder="Amount spent">';
      var amt = lab.querySelector('input');
      amt.value = amtSrc.value;
      amt.addEventListener('input', function () {
        err.hidden = true;
        amtSrc.value = amt.value;
        amtSrc.dispatchEvent(new doc.defaultView.Event('input'));
        if (hintSrc) { hint.textContent = hintSrc.textContent; hint.hidden = false; }
      });
      fields.appendChild(lab);
      f._amt = amt;
    }
    if (fileSrc) {
      var kept = Number(fileSrc.getAttribute('data-kept')) || 0;
      var pick = document.createElement('label');
      pick.className = 'dm-file';
      pick.title = kept ? kept + ' file(s) already attached are kept. Add more if needed.' : 'JPG, PNG, WEBP, PDF or Excel, up to 5 MB each';
      pick.innerHTML = '<input type="file" multiple><svg class="dm-plus" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg><span></span>';
      var file = pick.querySelector('input'), text = pick.querySelector('span');
      file.name = fileSrc.name;
      file.accept = fileSrc.accept;
      var word = fileSrc.getAttribute('data-pick-label') || 'Attach topsheet';
      var base = kept ? 'Add topsheet (' + kept + ' attached)' : word;
      text.textContent = base;
      file.addEventListener('change', function () {
        err.hidden = true;
        var n = file.files.length;
        text.textContent = n ? n + ' file' + (n === 1 ? '' : 's') + ' chosen' : base;
      });
      fields.appendChild(pick);
      f._file = file; f._fileRequired = fileSrc.required; f._fileMissing = fileSrc.getAttribute('data-missing') || 'Attach the liquidation topsheet first.';
    }
    if (hintSrc && amtSrc && amtSrc.value) { hint.textContent = hintSrc.textContent; hint.hidden = false; }
  }

  // "Are you sure you want to ...?" for the pressed button. Resolves true when confirmed.
  function ask(a, amount) {
    var key = (a.form.getAttribute('action') || '').split('/').pop();
    var what = (QUESTION[key] || a.label.toLowerCase() + ' {ref}').replace('{ref}', ref || 'this request').replace('{amount}', amount ? '\u20B1' + amount : 'this amount');
    return window.BA.confirm({ title: a.label, message: 'Are you sure you want to ' + what + '?', ok: a.label, danger: a.danger });
  }

  // Submit amount / proof: the files were picked in the footer, so post a form from this page
  // with the same fields the page's form would send.
  function submitMoved(a, doc) {
    var f = a.form, amt = f._amt, file = f._file;
    var value = amt ? amt.value.trim().replace(/,/g, '') : '';
    if (amt && !/^\d{1,7}(\.\d{1,2})?$/.test(value)) { showError('Enter the amount spent, for example 1,250.50.'); amt.focus(); return; }
    if (file && f._fileRequired && !file.files.length) { showError(f._fileMissing); return; }
    ask(a, amt ? amt.value.trim() : '').then(function (ok) { if (ok) postMoved(f, amt, file); });
  }

  function postMoved(f, amt, file) {
    var out = document.createElement('form');
    out.method = 'post';
    out.action = f.getAttribute('action');
    out.enctype = 'multipart/form-data';
    out.hidden = true;
    f.querySelectorAll('input[type="hidden"]').forEach(function (h) {
      out.appendChild(Object.assign(document.createElement('input'), { type: 'hidden', name: h.name, value: h.name === 'from' ? 'popup' : h.value }));
    });
    out.appendChild(Object.assign(document.createElement('input'), { type: 'hidden', name: 'page', value: location.pathname + location.search }));
    if (amt) out.appendChild(Object.assign(document.createElement('input'), { type: 'hidden', name: f.querySelector('[data-footer-amount]').name, value: amt.value.trim() }));
    if (file) out.appendChild(file);                        // the chosen files go with the form
    document.body.appendChild(out);
    btns.querySelectorAll('button').forEach(function (x) { x.disabled = true; });
    out.submit();
  }

  function run(a, doc) {
    err.hidden = true;
    if (a.link) { window.location.href = a.link; return; }
    if (a.moved) { submitMoved(a, doc); return; }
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
    // After the action, come back to the page the popup was opened from.
    var from = f.querySelector('input[name="from"]');
    if (from) from.value = 'popup';
    var page = f.querySelector('input[name="page"]') || f.appendChild(Object.assign(doc.createElement('input'), { type: 'hidden', name: 'page' }));
    page.value = location.pathname + location.search;
    // Other fields (amount, files) are checked inside the page, which scrolls to them.
    if (!f.checkValidity()) {
      f.hidden = false;
      f.closest('section').hidden = false;
      f.reportValidity();
      showError('Fill in the highlighted field above first.');
      return;
    }
    ask(a).then(function (ok) {
      if (!ok) return;
      f.dataset.confirmed = '1';                              // the page's own "Are you sure?" is not asked again
      btns.querySelectorAll('button').forEach(function (x) { x.disabled = true; });         // stop a double click
      setTimeout(function () { btns.querySelectorAll('button').forEach(function (x) { x.disabled = false; }); }, 4000);
      if (f.requestSubmit) f.requestSubmit(); else f.submit();
    });
  }

  function open(path, hash) {
    if (!modal) build();
    lastFocus = document.activeElement;
    title.textContent = 'Request details';
    ref = '';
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
