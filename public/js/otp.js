(function () {
  var root = document.getElementById('otp-root');
  var remaining = Number(root.dataset.remaining), wait = Number(root.dataset.wait);
  var t0 = Date.now();
  var cd = document.getElementById('countdown'), vb = document.getElementById('verify-btn'),
      rb = document.getElementById('resend-btn'), otp = document.getElementById('otp');
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function tick() {
    var el = Math.floor((Date.now() - t0) / 1000);
    var left = Math.max(0, remaining - el), w = Math.max(0, wait - el);
    if (left > 0) { cd.textContent = pad(Math.floor(left / 60)) + ':' + pad(left % 60); vb.disabled = false; }
    else { cd.textContent = 'expired'; vb.disabled = true; }
    rb.disabled = w > 0;
    rb.textContent = w > 0 ? 'Resend OTP (' + w + 's)' : 'Resend OTP';
  }
  otp.addEventListener('input', function () { otp.value = otp.value.replace(/\D/g, '').slice(0, 6); });
  tick();
  setInterval(tick, 1000);
})();
