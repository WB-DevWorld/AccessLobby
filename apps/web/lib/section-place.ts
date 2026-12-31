/** How long a page may take to bring the section a link names. */
const PATIENCE_MS = 15_000;
/** Parts above the section can still arrive and push it down. */
const SETTLE_MS = 1_500;

/** Waits for the section, keeps it in place while the rest arrives, and lets go when the person moves the page. Returns a stop. */
export function placeSection(id: string): () => void {
  let settle = 0;
  const place = () => {
    const section = document.getElementById(id);
    if (!section?.getClientRects().length) return;
    section.scrollIntoView({ behavior: 'instant', block: 'start' });
    settle ||= window.setTimeout(stop, SETTLE_MS);
  };
  const observer = new MutationObserver(place), resized = new ResizeObserver(place);
  const moved = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;
  function stop() {
    observer.disconnect(); resized.disconnect();
    window.clearTimeout(settle); window.clearTimeout(patience);
    for (const name of moved) window.removeEventListener(name, stop);
  }
  const patience = window.setTimeout(stop, PATIENCE_MS);
  for (const name of moved) window.addEventListener(name, stop, { passive: true });
  observer.observe(document.body, { childList: true, subtree: true });
  resized.observe(document.body);
  place();
  return stop;
}
