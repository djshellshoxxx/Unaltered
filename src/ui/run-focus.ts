// Keyboard focus across a run (WCAG 2.4.3). The pressed button is rebuilt as disabled, which drops focus to the page.
// It must not move to Cancel: a held Enter would then run and cancel in turn.

/** For a user who was on the actions when a run started: wait at the result area instead. */
export function waitAt(area: HTMLElement): void {
  area.setAttribute('tabindex', '-1');
  area.focus();
}

/** Focuses `target`, unless the user has moved outside `areas` in the meantime. */
export function settleFocus(target: HTMLElement | null, ...areas: Node[]): void {
  const active = document.activeElement;
  if (!target || (active?.isConnected && active !== document.body && !areas.some((area) => area.contains(active)))) return;
  if (target.tagName !== 'BUTTON') target.setAttribute('tabindex', '-1');
  target.focus();
}

/** For a start button: a held Enter must not start again once focus comes back to it. */
export function ignoreRepeat(event: Event): void {
  if ((event as KeyboardEvent).repeat) event.preventDefault();
}
