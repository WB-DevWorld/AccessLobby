/** Fixture-only categorical DOM evidence; never retain form values or URLs. */
export function acknowledgementDomState(key) {
  if (!['ack_unlinked', 'ack_privileged', 'ack_invalidate'].includes(key)) throw new Error('invalid_acknowledgement_key');
  const controls = document.querySelectorAll('input[name="accesslobby_sso[' + key + ']"]');
  const input = controls.length === 1 && controls[0] instanceof HTMLInputElement && controls[0].type === 'checkbox' ? controls[0] : null;
  const rect = input?.getBoundingClientRect(), style = input ? getComputedStyle(input) : null;
  const visible = Boolean(input && rect.width > 0 && rect.height > 0 && input.getClientRects().length &&
    style.display !== 'none' && !['hidden', 'collapse'].includes(style.visibility));
  const inViewport = Boolean(rect && rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.left >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth);
  const hit = inViewport ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) : null;
  const label = input?.closest('label');
  const ready = document.readyState;
  return { count: Math.min(controls.length, 2), visible, enabled: Boolean(input && !input.matches(':disabled')),
    checked: Boolean(input?.checked), documentReadyState: ['loading', 'interactive', 'complete'].includes(ready) ? ready : 'unknown',
    pageCategory: location.pathname.endsWith('/wp-admin/options-general.php') ? 'settings' : location.pathname.endsWith('/wp-login.php') ? 'login' : 'other',
    inViewport, hitOwnControlOrLabel: Boolean(input && hit && (hit === input || (label && (hit === label || label.contains(hit))))) };
}

/** Best effort evidence has its own short bound and cannot replace/fail an action. */
export async function captureAcknowledgementState(page, key, budgetMs = 100) {
  if (!['ack_unlinked', 'ack_privileged', 'ack_invalidate'].includes(key) || !Number.isSafeInteger(budgetMs) || budgetMs < 1 || budgetMs > 1000) {
    throw new Error('invalid_acknowledgement_diagnostic_input');
  }
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(() => page.evaluate(acknowledgementDomState, key)).catch(() => null),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), budgetMs); }),
    ]);
  } finally { clearTimeout(timer); }
}
