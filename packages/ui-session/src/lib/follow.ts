// From spikes/web-stack/shared/follow.ts (no change).
// "At the bottom" follow mode, with no framework code.
// While the view is at the bottom, a growth of the content keeps the view at the bottom.
// When the person scrolls up, follow mode stops. When the person scrolls to the bottom again, it starts again.
export function attachFollow(scroller: HTMLElement, content: HTMLElement) {
  const state = { following: true };
  const atBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 4;
  const pin = () => { if (state.following) scroller.scrollTop = scroller.scrollHeight; };
  let lastTop = scroller.scrollTop;
  const onScroll = () => {
    const top = scroller.scrollTop;
    if (atBottom()) state.following = true;
    else if (top < lastTop - 1 && !pinning) state.following = false;
    lastTop = top;
  };
  let pinning = false;
  const ro = new ResizeObserver(() => { pinning = true; pin(); lastTop = scroller.scrollTop; requestAnimationFrame(() => (pinning = false)); });
  ro.observe(content);
  scroller.addEventListener("scroll", onScroll, { passive: true });
  return {
    state,
    pin,
    dispose() { ro.disconnect(); scroller.removeEventListener("scroll", onScroll); },
  };
}

/** How far from the bottom, in px, the view must be before the Latest button shows. */
export const LATEST_THRESHOLD = 40;

/**
 * Whether the Latest button shows: only when the view really scrolls and is scrolled up from the bottom by more than
 * the threshold. A transcript that fits (nothing scrolls) or a hidden one (no height) never shows it.
 */
export function showLatest(box: { scrollHeight: number; scrollTop: number; clientHeight: number }, threshold = LATEST_THRESHOLD): boolean {
  if (box.clientHeight <= 0) return false;
  if (box.scrollHeight - box.clientHeight <= threshold) return false;
  return box.scrollHeight - box.scrollTop - box.clientHeight > threshold;
}
