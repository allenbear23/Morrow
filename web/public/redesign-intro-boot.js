/*
 * Morrow redesign intro boot script: synchronous, in <head>, before first paint.
 *
 * Pre-arms the one-time intro overlay on <html data-intro="armed"> so the SSR
 * markup and CSS can paint it before hydration without flashing the app first.
 * Mirrors web/src/lib/redesignIntro.ts (keep the literals in sync).
 *
 *   ?intro=1 / ?intro=true    force the intro even if it was already seen
 *   ?intro=0 / ?intro=false   suppress it
 *   otherwise                 auto: show only while the "seen" key is not '1'
 *
 * If localStorage is blocked we fail closed in auto mode (so it does not
 * replay on every reload) but still honour an explicit force. If React never
 * hydrates/upgrades the phase, a ~9s failsafe clears the attribute and emits
 * the finished event so the SSR-armed overlay can never block the app forever.
 */
(function () {
  try {
    var FAILSAFE_MS = 9000;

    var mode = 'auto';
    try {
      var params = new URLSearchParams(window.location.search);
      var intro = params.get('intro');
      if (intro === '1' || intro === 'true') mode = 'force';
      else if (intro === '0' || intro === 'false') mode = 'suppress';
    } catch (e) {}

    var seen = false;
    var canStore = false;
    try {
      seen = window.localStorage.getItem('morrow_redesign_intro_v1') === '1';
      canStore = true;
    } catch (e) {}

    var path = '';
    try {
      path = window.location.pathname || '';
    } catch (e) {}
    var isKioskRoute = /^\/(?:music\/play|slides\/desk)(?:\/|$)/.test(path);

    var force = mode === 'force';
    var suppress = mode === 'suppress' || (isKioskRoute && !force);
    if (!suppress && (force || (canStore && !seen))) {
      var root = document.documentElement;
      root.dataset.intro = 'armed';

      setTimeout(function () {
        try {
          if (root.dataset.intro !== 'armed') return;
          delete root.dataset.intro;
          if (typeof window.dispatchEvent !== 'function') return;
          var EventCtor =
            typeof window.Event === 'function'
              ? window.Event
              : typeof Event === 'function'
                ? Event
                : null;
          if (!EventCtor) return;
          window.dispatchEvent(new EventCtor('morrow:intro-finished'));
        } catch (e) {}
      }, FAILSAFE_MS);
    }
  } catch (e) {}
})();
