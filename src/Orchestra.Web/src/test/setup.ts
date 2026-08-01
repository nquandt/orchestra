import '@testing-library/jest-dom/vitest';

/**
 * jsdom implements neither observer, and assistant-ui's viewport uses both to
 * decide when the thread is scrolled to the bottom. They are layout concerns
 * with no meaning in a DOM that never lays anything out, so a no-op is the
 * honest stub rather than a simulation of scrolling that is not happening.
 */
class NoopObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

globalThis.ResizeObserver ??= NoopObserver as unknown as typeof ResizeObserver;
globalThis.IntersectionObserver ??= NoopObserver as unknown as typeof IntersectionObserver;

// Radix primitives call these when opening an overlay; jsdom has no layout.
Element.prototype.scrollIntoView ??= function scrollIntoView() {};
// assistant-ui's auto-scroll calls this from a rAF callback, so an absent
// implementation surfaces as an unhandled exception rather than a test failure.
Element.prototype.scrollTo ??= function scrollTo() {};
HTMLElement.prototype.hasPointerCapture ??= () => false;
HTMLElement.prototype.releasePointerCapture ??= () => {};
