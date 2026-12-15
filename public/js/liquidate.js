// Amount spent forms (requester submits, Account Manager approves): compares the amount with the released budget while typing.
(function () {
  var form = document.getElementById('liq-form');
  if (!form) return;
  var input = document.getElementById('liq-amount'), out = document.getElementById('liq-balance');
  var total = Math.round(parseFloat(form.dataset.total) * 100);
  function peso(c) { return '₱' + (c / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function show() {
    var v = input.value.trim().replace(/,/g, '');
    if (!/^\d{1,7}(\.\d{1,2})?$/.test(v)) { out.textContent = v ? 'Enter a plain amount, for example 1,250.50.' : 'Enter the amount to compare it with the released budget.'; return; }
    var parts = v.split('.'), cents = Number(parts[0]) * 100 + Number(((parts[1] || '') + '00').slice(0, 2)), bal = total - cents;
    out.textContent = bal === 0 ? 'Equal to the released ' + peso(total) + '. Once Finance confirms, it is Liquidated.'
      : bal < 0 ? 'Over by ' + peso(-bal) + ': after Finance confirms, the Admin releases a reimbursement and the requester confirms receiving it.'
      : 'Under by ' + peso(bal) + ': after Finance confirms, the requester returns the unspent money to the Admin, who confirms receiving it.';
  }
  input.addEventListener('input', show);
  show();
})();
