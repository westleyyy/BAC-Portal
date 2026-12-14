// Projects page: pick the AG No. from the first digit of the JO No. as you type (still changeable).
(function () {
  var jo = document.getElementById('jo_no'), ag = document.getElementById('ag_no');
  if (!jo || !ag) return;
  var touched = false;
  ag.addEventListener('change', function () { touched = true; });
  jo.addEventListener('input', function () {
    if (touched) return;
    var m = /(\d)/.exec(jo.value);
    var opt = m && ag.querySelector('option[value="' + m[1] + '"]');
    ag.value = opt ? m[1] : '';
  });
})();
