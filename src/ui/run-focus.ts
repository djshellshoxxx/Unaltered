// Keyboard focus across a run (WCAG 2.4.3). The pressed button is rebuilt as disabled, which drops focus to the page.
// It must not move to Cancel: a held Enter would then run and cancel in turn.

/** How to move the focus of a user who is on one of `controls`, which are about to change; null for any other user. */
export function focusOn(...controls: Node[]): FocusOptions | null {
  const active = document.activeElement;
  if (!active || !controls.some((node) => node.contains(active))) return null;
  // Someone using a pointer may scroll on during the run, and must not be pulled back.
  return { preventScroll: !active.matches(':focus-visible') };
}

/** For a user who was on the actions when a run started: wait at the result area instead. */
export function waitAt(area: HTMLElement, how: FocusOptions): void {
  area.setAttribute('tabindex', '-1');
  area.focus(how);
}

/**
 * Focuses `target` for a user who still waits at one of `places`, or whose control is gone. A user on a control inside a
 * place, such as the download of a finished row, has moved on.
 */
export function settleFocus(target: HTMLElement | null, how: FocusOptions | null, ...places: Element[]): void {
  const active = document.activeElement;
  const waiting = !active?.isConnected || active === document.body || places.includes(active);
  if (!target || !how || !waiting) return;
  if (target.tagName !== 'BUTTON') target.setAttribute('tabindex', '-1');
  target.focus(how);
}

/** For a start button: a held Enter must not start again once focus comes back to it. Other held keys keep working. */
export function ignoreRepeat(event: Event): void {
  const { key, repeat } = event as KeyboardEvent;
  if (repeat && key === 'Enter') event.preventDefault();
}
