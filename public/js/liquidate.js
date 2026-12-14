// Finance liquidation form: shows the balance (released budget - liquidated amount) while typing.
(function () {
  var form = document.getElementById('liq-form');
  if (!form) return;
  var input = document.getElementById('liq-amount'), out = document.getElementById('liq-balance');
  var total = Math.round(parseFloat(form.dataset.total) * 100);
  function peso(c) { return '\u20B1' + (c / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function show() {
    var v = input.value.trim().replace(/,/g, '');
    if (!/^\d{1,7}(\.\d{1,2})?$/.test(v)) { out.textContent = v ? 'Enter a plain amount, for example 1,250.50.' : 'Enter the amount to see the balance.'; return; }
    var parts = v.split('.'), cents = Number(parts[0]) * 100 + Number(((parts[1] || '') + '00').slice(0, 2)), bal = total - cents;
    out.textContent = bal === 0 ? 'Balance: ' + peso(0) + '. It will be marked Liquidated.'
      : bal < 0 ? 'Overspent by ' + peso(-bal) + ': the Admin releases the additional amount, then the requester confirms receiving it.'
      : 'Unspent ' + peso(bal) + ': the requester returns it to Finance, then Finance confirms receiving it.';
  }
  input.addEventListener('input', show);
  show();
})();
