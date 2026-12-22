/* Copy buttons and the "Other addresses" section on Settings → AccessLobby. The page works without this file. */
(() => {
  'use strict';
  const status = document.getElementById('accesslobby-copy-status');
  document.querySelectorAll('[data-accesslobby-copy]').forEach((button) => {
    const field = document.getElementById(button.dataset.accesslobbyCopy);
    if (!field) return;
    button.hidden = false;
    button.addEventListener('click', async () => {
      field.select();
      let message = button.dataset.failed;
      try { await navigator.clipboard.writeText(field.value); message = button.dataset.done; } catch { /* The field stays selected for a manual copy. */ }
      if (status) { status.textContent = ''; window.setTimeout(() => { status.textContent = message; }, 50); }
      const label = button.firstChild;
      if (!label || button.dataset.busy) return;
      const original = label.textContent;
      button.dataset.busy = '1'; label.textContent = message;
      window.setTimeout(() => { label.textContent = original; delete button.dataset.busy; }, 3000);
    });
  });
  const service = document.getElementById('alwp_service');
  const custom = document.querySelector('.accesslobby-custom');
  if (service && custom) service.addEventListener('change', () => { custom.open = service.value === 'custom'; });
})();
