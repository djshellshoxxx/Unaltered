import { mountArchiveTools, type ArchiveToolsView } from './ui/archive-tools';
// Wires the UI to core. No business logic here (SPEC 5.1).
import { clear, el, setLiveRegion } from './ui/dom';
import { installOfflineFavicon } from './ui/favicon';
import { VIEWS, parseHash } from './ui/router';
import { detectLang, networkCapabilityText, setLang, t } from './ui/strings';
import { mountAbout } from './ui/views/about';
import { mountSettings } from './ui/views/settings';
import { mountStamp, type StampView } from './ui/views/stamp';
import { mountVerify, type VerifyView } from './ui/views/verify';

function frameBust(): boolean {
  // A meta CSP cannot set frame-ancestors (SR-1), so refuse to run inside someone else's page.
  if (window.top !== window.self) {
    // The rest of the static page is never translated here and leads nowhere useful inside a frame.
    for (const n of document.querySelectorAll('#skip, header, footer, #site-intro, #site-guide')) n.remove();
    const main = document.getElementById('app');
    if (main) {
      clear(main);
      main.appendChild(el('p', { class: 'error', role: 'alert' }, t('common.framed')));
    }
    return true;
  }
  return false;
}

function start(): void {
  // Language first: the frame refusal below must be readable too.
  setLang(detectLang(navigator.languages ?? [navigator.language]));
  document.documentElement.lang = t('lang.code');
  if (frameBust()) return;
  installOfflineFavicon();
  const indicator = document.getElementById('network-capability');
  const refreshNetwork = (): void => {
    if (indicator) indicator.textContent = networkCapabilityText(navigator.onLine);
  };
  window.addEventListener('online', refreshNetwork);
  window.addEventListener('offline', refreshNetwork);
  const live = document.getElementById('live');
  if (live) setLiveRegion(live);

  const introduction = document.querySelector<HTMLElement>('.site-intro');
  const homeLink = document.querySelector<HTMLAnchorElement>('header .brand');
  const sections = {
    stamp: document.getElementById('stamp')!,
    verify: document.getElementById('verify')!,
    about: document.getElementById('about')!,
    settings: document.getElementById('settings')!,
  };
  document.getElementById('skip')?.addEventListener('click', (event) => {
    event.preventDefault();
    document.getElementById('app')?.focus();
  });
  let stampView: StampView | null = null;
  let verifyView: VerifyView | null = null;
  let archiveTools: ArchiveToolsView | null = null;
  let pendingPrefill: string | null = null;
  let seenBadLink: string | null = null;

  function renderChrome(): void {
    document.documentElement.lang = t('lang.code');
    const set = (id: string, key: Parameters<typeof t>[0]): void => {
      const n = document.getElementById(id);
      if (n) n.textContent = t(key);
    };
    document.getElementById('main-nav')?.setAttribute('aria-label', t('landmark.navigation'));
    document.getElementById('site-intro')?.setAttribute('aria-label', t('landmark.intro'));
    document.getElementById('site-guide')?.setAttribute('aria-label', t('landmark.guide'));
    refreshNetwork();
    set('nav-stamp', 'nav.stamp');
    set('nav-verify', 'nav.verify');
    set('nav-about', 'nav.about');
    set('nav-settings', 'nav.settings');
    for (const v of ['stamp', 'verify', 'about', 'settings'] as const) {
      document.getElementById(`nav-${v}`)?.setAttribute('title', t(`nav.hint.${v}`));
    }
    set('skip', 'nav.skip');
    set('footer-cdl', 'footer.cdl');
    set('footer-version-label', 'footer.version');
    set('footer-build-label', 'footer.build');
    set('footer-note', 'footer.note');
    document.getElementById('nojs')?.remove();
  }

  function mountAll(): void {
    renderChrome();
    stampView = mountStamp(sections.stamp);
    verifyView = mountVerify(sections.verify);
    archiveTools?.dispose();
    archiveTools = mountArchiveTools(sections.verify);
    if (pendingPrefill) verifyView.setPrefill(pendingPrefill);
    mountAbout(sections.about);
    mountSettings(sections.settings, onLang);
  }

  // Language is presentation state: views that hold the user's files and results re-render in place,
  // keeping their inputs, results and any running work (docs/proposals/LANGUAGE_SWITCH.md).
  function onLang(): void {
    renderChrome();
    stampView?.relabel();
    verifyView?.relabel();
    archiveTools?.relabel();
    mountAbout(sections.about);
    mountSettings(sections.settings, onLang);
    route(false);
    sections.settings.querySelector<HTMLElement>('#lang input:checked')?.focus();
  }

  function route(focus = true): void {
    const { view, h, badLink } = parseHash(location.hash);
    const home = !location.hash;
    if (introduction) introduction.hidden = !home;
    // Every hashchange routes here. Back/Forward (or a language switch) to the same #h= is not a new link: applying
    // it again would replace a file the user chose since, clear its result and abort a running check.
    if (h && h !== pendingPrefill) {
      pendingPrefill = h;
      seenBadLink = null;
      verifyView?.setPrefill(h);
    } else if (badLink && location.hash !== seenBadLink) {
      // An invalid or conflicting share link is reported, and must not leave a previous link's fingerprint available
      // for Check. Ordinary tab navigation has no h= parameter and keeps the user's current verification state.
      seenBadLink = location.hash;
      pendingPrefill = null;
      verifyView?.setPrefill(null, true);
    }
    for (const v of VIEWS) {
      sections[v].hidden = v !== view;
      document.getElementById(`nav-${v}`)?.toggleAttribute('aria-current', v === view);
      if (v === view) document.getElementById(`nav-${v}`)?.setAttribute('aria-current', 'page');
      else document.getElementById(`nav-${v}`)?.removeAttribute('aria-current');
    }
    if (view === 'settings' && focus) mountSettings(sections.settings, onLang);
    if (view === 'stamp') stampView?.refreshSaveRows();
    document.title = home ? t('home.title') : `${t(`nav.${view}`)} · Unaltered`;
    if (focus) (home ? homeLink : sections[view].querySelector<HTMLElement>('h2'))?.focus();
  }

  mountAll();
  route(false);
  window.addEventListener('hashchange', () => route(true));
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
