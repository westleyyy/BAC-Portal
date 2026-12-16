(function () {
  var forms = document.querySelectorAll('[data-password-change-form]');
  forms.forEach(function (form) {
    var dialog = form.querySelector('[data-password-dialog]');
    var cancel = form.querySelector('[data-dialog-cancel]');
    var confirm = form.querySelector('[data-dialog-confirm]');
    if (!dialog || !cancel || !confirm) return;

    form.addEventListener('submit', function (event) {
      if (form.dataset.confirmed === 'true' || event.submitter === confirm) {
        form.dataset.confirmed = 'false';
        return;
      }
      event.preventDefault();
      if (dialog.open) return;
      if (!form.reportValidity()) return;

      dialog.showModal();
    });

    confirm.addEventListener('click', function (event) {
      if (!form.reportValidity()) {
        event.preventDefault();
        return;
      }
      form.dataset.confirmed = 'true';
    });

    cancel.addEventListener('click', function () {
      dialog.close();
    });
  });
})();
