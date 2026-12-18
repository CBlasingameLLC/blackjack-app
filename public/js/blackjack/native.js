// ==========================================
// native.js — the one place the shared app talks to Capacitor.
//
// On the web and in the Electron build `window.Capacitor` is absent (or not
// native) and everything here is a no-op or a browser fallback, so callers
// never branch on platform themselves.
//
// STORAGE: localStorage stays the live, synchronous store on every platform
// (persistence.js and desktop-sync.js both depend on that). On iOS, WebKit
// may evict WebView storage under disk pressure, so every write is also
// mirrored into @capacitor/preferences (UserDefaults), which iOS does not
// evict. At launch, if localStorage holds none of our keys but Preferences
// does, the store was evicted: the keys are copied back and the page reloads
// once, before the player can do anything. Mirroring stays OFF until that
// check finishes, so the defaults boot.js writes into an evicted store can
// never overwrite the real copy in Preferences.
//
// Must load BEFORE persistence.js.
// ==========================================

(function (root) {
    'use strict';

    var BJ = (typeof window !== 'undefined')
        ? (window.BJ = window.BJ || {})
        : (root.BJ = root.BJ || {});

    var PREFIX = 'junto_blackjack_';

    function cap() {
        return (typeof window !== 'undefined' && window.Capacitor) ? window.Capacitor : null;
    }

    function isNative() {
        var c = cap();
        return !!(c && typeof c.isNativePlatform === 'function' && c.isNativePlatform());
    }

    var plugins = {};
    function plugin(name) {
        if (plugins[name]) return plugins[name];
        var c = cap();
        if (!c || !isNative()) return null;
        if (c.Plugins && c.Plugins[name]) plugins[name] = c.Plugins[name];
        else if (typeof c.registerPlugin === 'function') plugins[name] = c.registerPlugin(name);
        return plugins[name] || null;
    }

    function ourKeys() {
        var keys = [];
        if (typeof localStorage === 'undefined') return keys;
        for (var i = 0; i < localStorage.length; i++) {
            var k = localStorage.key(i);
            if (k && k.indexOf(PREFIX) === 0) keys.push(k);
        }
        return keys;
    }

    // ---------------- Preferences mirror ----------------

    var mirrorOn = false;
    var pending = {};        // key -> latest raw string; newest write wins
    var flushing = false;

    function flush() {
        var prefs = plugin('Preferences');
        if (!prefs || flushing) return;
        flushing = true;
        (function next() {
            var keys = Object.keys(pending);
            if (!keys.length) { flushing = false; return; }
            var key = keys[0];
            var value = pending[key];
            delete pending[key];
            // One write at a time, so two writes to the same key can never
            // land out of order on the native side.
            prefs.set({ key: key, value: value }).then(next, next);
        })();
    }

    function mirror(fullKey, raw) {
        if (!mirrorOn) return;
        pending[fullKey] = raw;
        flush();
    }

    /** Re-copy every key; cheap insurance against any write that bypassed set(). */
    function mirrorAll() {
        if (!mirrorOn || typeof localStorage === 'undefined') return;
        ourKeys().forEach(function (k) { pending[k] = localStorage.getItem(k); });
        flush();
    }

    function startStorage() {
        var prefs = plugin('Preferences');
        if (!prefs) return;

        if (ourKeys().length) {
            mirrorOn = true;
            mirrorAll();
            return;
        }

        // localStorage is empty: a fresh install, or an evicted store.
        prefs.keys().then(function (res) {
            var saved = (res && res.keys || []).filter(function (k) { return k.indexOf(PREFIX) === 0; });
            if (!saved.length) {           // genuinely fresh — start mirroring
                mirrorOn = true;
                mirrorAll();
                return;
            }
            return Promise.all(saved.map(function (k) {
                return prefs.get({ key: k }).then(function (r) { return [k, r && r.value]; });
            })).then(function (pairs) {
                ourKeys().forEach(function (k) { localStorage.removeItem(k); });
                pairs.forEach(function (p) { if (p[1] !== null && p[1] !== undefined) localStorage.setItem(p[0], p[1]); });
                window.location.reload();
            });
        }).catch(function () {
            mirrorOn = true;               // Preferences unreadable: don't block play
        });
    }

    // ---------------- Dialog ----------------

    /** Resolves true/false. Native alert on iOS, window.confirm elsewhere. */
    function confirmDialog(message, opts) {
        opts = opts || {};
        var dialog = plugin('Dialog');
        if (dialog) {
            return dialog.confirm({
                title: opts.title || '',
                message: message,
                okButtonTitle: opts.okTitle || 'OK',
                cancelButtonTitle: opts.cancelTitle || 'Cancel'
            }).then(function (r) { return !!(r && r.value); }, function () { return false; });
        }
        var ok = (typeof window !== 'undefined' && typeof window.confirm === 'function')
            ? window.confirm(message) : false;
        return Promise.resolve(ok);
    }

    var Native = {
        isNative: isNative,
        mirror: mirror,
        mirrorAll: mirrorAll,
        confirm: confirmDialog
    };

    BJ.Native = Native;

    if (isNative()) {
        startStorage();
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', function () {
                if (document.visibilityState === 'hidden') mirrorAll();
            });
        }
    }

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = Native;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
