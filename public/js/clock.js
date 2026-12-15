// Live Philippine date and time in the left menu, updated every second (Asia/Manila, whatever the device's time zone).
(function () {
  var box = document.querySelector('[data-clock]');
  if (!box) return;
  var time = box.querySelector('[data-clock-time]'), date = box.querySelector('[data-clock-date]');
  var tf = new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true });
  var df = new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
  function tick() {
    var now = new Date();
    time.textContent = tf.format(now);
    date.textContent = df.format(now);
  }
  tick();
  setInterval(tick, 1000);
})();
