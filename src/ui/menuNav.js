const SCREENS = [
  'guideScreen', 'resultsScreen', 'splitResults', 'garageScreen', 'dealerScreen',
  'mapScreen', 'pauseScreen', 'menuScreen',
];

function visibleScreens() {
  const out = [];
  for (const id of SCREENS) {
    const el = document.getElementById(id);
    if (el && !el.classList.contains('hidden')) out.push(el);
  }
  return out;
}

function focusables(el) {
  // offsetParent is null for anything inside a position:fixed ancestor, which
  // every .screen is — so a pad player used to get an empty list and could not
  // confirm out of the results card. Client rects are the real visibility test.
  const list = Array.from(el.querySelectorAll('button, .btn, .card, [data-close]'))
    .filter((n) => !n.disabled && n.getClientRects().length > 0);
  const closeAtEnd = (n) => (n.hasAttribute('data-close') ? 1 : 0);
  return list.sort((a, b) => closeAtEnd(a) - closeAtEnd(b));
}

export class MenuNav {
  constructor() {
    this.index = -1;
    this.screen = null;
  }

  clear() {
    for (const el of document.querySelectorAll('.pad-focus')) el.classList.remove('pad-focus');
    this.index = -1;
    this.screen = null;
  }

  highlight(items) {
    for (const el of document.querySelectorAll('.pad-focus')) el.classList.remove('pad-focus');
    const it = items[this.index];
    if (it) it.classList.add('pad-focus');
  }

  step(items, delta) {
    if (!items.length) return;
    this.index = (this.index + delta + items.length * 4) % items.length;
    this.highlight(items);
  }

  update(input) {
    if (!input.padConnected) { if (this.screen) this.clear(); return; }
    const stack = visibleScreens();
    const el = stack[stack.length - 1];
    if (!el) { this.clear(); return; }
    if (el !== this.screen) {
      this.screen = el;
      this.index = 0;
      this._pendingPrimary = true;
    }
    const items = focusables(el);
    if (!items.length) return;
    if (this._pendingPrimary) {
      // Land the pad on the way forward, not on RETRY: after a finish the first
      // thing a controller driver wants to do is leave the event.
      this._pendingPrimary = false;
      const primary = items.findIndex((n) => n.classList.contains('btn-primary'));
      if (primary >= 0) this.index = primary;
    }
    if (this.index >= items.length) this.index = 0;
    this.highlight(items);

    if (input.pressed('ArrowDown') || input.pressed('KeyS')) this.step(items, 1);
    if (input.pressed('ArrowUp') || input.pressed('KeyW')) this.step(items, -1);
    if (input.pressed('ArrowLeft') || input.pressed('KeyA')) this.step(items, -1);
    if (input.pressed('ArrowRight') || input.pressed('KeyD')) this.step(items, 1);
    if (input.padConfirm) {
      const it = items[this.index];
      if (it) it.click();
    }
    if (input.padBack) {
      const close = el.querySelector('[data-close]');
      if (close) close.click();
    }
  }
}
