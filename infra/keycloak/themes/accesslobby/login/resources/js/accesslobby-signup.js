// ADR 033: hide Keycloak's "Register" link when new accounts are closed for
// this app or for AccessLobby. The client ID comes from the validated
// Keycloak client the page was rendered for, never from the URL. The answer
// comes from the sign-in gateway (same origin). Without this script, or when
// the check fails, the link stays and leads to the "closed" page as before.
(function () {
  var script = document.currentScript;
  var client = script && script.getAttribute('data-client');
  var note = script && script.getAttribute('data-closed-text');
  if (!client || !/^[a-z0-9_-]{1,80}$/.test(client) || !window.fetch) return;
  fetch('/accesslobby/sign-up?client_id=' + encodeURIComponent(client), { credentials: 'omit', cache: 'no-store', redirect: 'error' })
    .then(function (response) {
      if (response.status !== 403) return;
      var hide = function () {
        var container = document.getElementById('kc-registration-container');
        if (!container) return;
        var link = container.querySelector('a');
        if (link) link.remove();
        var holder = container.querySelector('span') || container;
        holder.textContent = note || 'New accounts are not open right now.';
        holder.setAttribute('role', 'status');
      };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', hide);
      else hide();
    })
    .catch(function () { /* Keep the link; the gateway still refuses a closed sign-up. */ });
})();
