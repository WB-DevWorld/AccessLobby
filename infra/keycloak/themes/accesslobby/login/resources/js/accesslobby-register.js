// REG-002. The engine compares two password fields. With this script the person
// types it once and can show it; without it, both fields stay as they were.
(function () {
  var password = document.getElementById('password'), again = document.getElementById('password-confirm');
  var holder = document.getElementById('al-password-confirm'), rule = document.getElementById('al-password-rule');
  if (!password) return;
  if (again && holder) {
    holder.hidden = true;
    var copy = function () { again.value = password.value; };
    password.addEventListener('input', copy);
    if (password.form) password.form.addEventListener('submit', copy, true);
  }
  if (rule) {
    var before = rule.textContent, minimum = Number(rule.getAttribute('data-minimum')), enough = false;
    password.addEventListener('input', function () {
      var now = password.value.length >= minimum;
      if (now === enough) return;
      enough = now;
      rule.textContent = now ? rule.getAttribute('data-enough') : before;
    });
  }
})();
