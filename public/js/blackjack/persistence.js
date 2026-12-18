// ==========================================
// persistence.js — localStorage wrapper (plan §3.2)
//
// Replaces the ad hoc `localStorage.getItem('junto_blackjack_bankroll')` /
// `setItem` calls scattered in the old monolith (blackjack.js:280-281,
// 488) with a single schema-versioned, JSON-encoded, try/catch-guarded
// accessor. All future persistence (settings, stats, mistake log, hand
// history) goes through this file — never touch `localStorage` directly
// from game-manager.js/render.js/ui-bindings.js.
// ==========================================

(function (root) {
    'use strict';

    var BJ = (typeof window !== 'undefined')
        ? (window.BJ = window.BJ || {})
        : (root.BJ = root.BJ || {});

    const KEY_PREFIX = 'junto_blackjack_';
    const SCHEMA_VERSION = 1;

    // Ring-buffer caps (plan §3.2 / §3.4).
    const MISTAKE_LOG_CAP = 200;
    const HAND_HISTORY_CAP = 200;
    // One entry per graded decision — the source for the accuracy-over-time
    // trend. Same ring-buffer discipline as the other two.
    const ACCURACY_HISTORY_CAP = 200;
    // One full rust window per mode (mastery.js reads RUST_WINDOW = 100 of
    // these). Sized to the window rather than above it: a longer buffer would
    // only dilute "current form" with results the player has already moved
    // past, which is the opposite of what the flag is for.
    const ROLLING_FORM_CAP = 100;

    function hasLocalStorage() {
        return typeof localStorage !== 'undefined' && localStorage !== null;
    }

    function defaultSettings() {
        return {
            casualMode: false,
            freeplay: false,
            hideTotals: false,
            disableBanner: false,
            soundEnabled: false,
            gameSpeed: 600,

            // --- Phase 2: training options ---
            // 'flash' = one graded decision per fabricated hand (the original
            // drill behaviour); 'full' = play the hand out to resolution,
            // grading every decision.
            drillStyle: 'flash',
            // Periodic count quiz during a graded Play session.
            // 'off' | 'running' (asks the running count) | 'true' (hides the
            // TC readout and asks for the true count, so decks must be
            // estimated).
            countPrompt: 'off',
            countPromptInterval: 3,   // hands shared between Play AND drill count checks
            // Phase 4b: opt-in running-count checks inside Hard/Soft/Pairs
            // practice (only fires under drillStyle:'full' — see
            // GameManager._isCountCheckEligibleMode). Always RUNNING count
            // only; True Count has its own dedicated practice instead.
            drillCountChecks: false,
            // Speed Count / True Count drill config (shared: both flash
            // cards at this size/rate).
            speedCountSize: 52,       // cards per run
            speedCountRate: 2,        // cards per second
            // Kept separate from speedCountSize on purpose: the manual
            // countdown is benchmarked in seconds-per-deck, so 52 is its
            // meaningful default, and sharing one setting would silently
            // move the timed drill's goalposts whenever the flash drill was
            // retuned for a different reason.
            manualCountSize: 52,      // cards per manual countdown run

            // Table Simulation (counting practice against an auto-played
            // table). `tableSimSpots` is the difficulty dial - more boxes is
            // more cards per round to tally - and `tableSimInterval` is the
            // "every so often" the player sets for the running-count check.
            tableSimSpots: 3,         // 1-7 boxes dealt
            tableSimSpeed: 450,       // ms between actions
            tableSimInterval: 5       // hands between running-count checks
        };
    }

    // Phase 4c: local gamification. XP/streak state — `currentStreak` is the
    // player's live run of consecutive correct graded decisions (ANY mode);
    // `bestStreak` is the all-time high, used by the "Hot Streak"/"Iron
    // Focus" achievements. Both live from `_recordDecision`, the same choke
    // point every other stat already flows through.
    function defaultProgression() {
        return {
            xp: 0, currentStreak: 0, bestStreak: 0,
            // Showing-up counters. `daysPracticed` is distinct days ever;
            // `dayStreak` is the current consecutive run and resets on a gap.
            // Defaults are merged over stored progression by getProgression,
            // so a save written before these existed reads as a clean zero
            // rather than NaN-ing every comparison that touches them.
            daysPracticed: 0, dayStreak: 0, bestDayStreak: 0, lastPracticeDay: null
        };
    }

    // Every mode that can record graded decisions. `_recordDecision` also
    // creates missing buckets on the fly, so this list is for a clean
    // default shape / stable ordering, not correctness.
    function defaultStatsBucket() {
        return {
            startedAt: null,
            decisionsTotal: 0,
            decisionsCorrect: 0,
            byMode: {
                testout: { total: 0, correct: 0 },
                hard: { total: 0, correct: 0 },
                pairs: { total: 0, correct: 0 },
                soft: { total: 0, correct: 0 },
                deviations: { total: 0, correct: 0 },
                surrender: { total: 0, correct: 0 },
                'count-running': { total: 0, correct: 0 },
                'count-true': { total: 0, correct: 0 },
                'count-speed': { total: 0, correct: 0 },
                certify: { total: 0, correct: 0 },
                estimation: { total: 0, correct: 0 },
                targeted: { total: 0, correct: 0 }
            }
        };
    }

    const Storage = {
        KEY_PREFIX,
        SCHEMA_VERSION,
        MISTAKE_LOG_CAP,
        HAND_HISTORY_CAP,
        ACCURACY_HISTORY_CAP,
        ROLLING_FORM_CAP,

        /**
         * The canonical empty stats shape. Exposed so callers that need to
         * RESET stats (stats-render.js's "Clear History") use this one
         * definition instead of hand-maintaining a duplicate copy — that
         * duplicate had already drifted out of sync once.
         */
        defaultStatsBucket,
        defaultSettings,
        defaultProgression,

        /**
         * Reads `KEY_PREFIX + key` from localStorage, JSON-parsed. Returns
         * `fallback` on any error (missing key, malformed JSON, storage
         * unavailable — e.g. private browsing, SSR/Node, quota errors).
         */
        get(key, fallback) {
            if (!hasLocalStorage()) return fallback;
            try {
                const raw = localStorage.getItem(KEY_PREFIX + key);
                if (raw === null || raw === undefined) return fallback;
                const parsed = JSON.parse(raw);
                return parsed === null || parsed === undefined ? fallback : parsed;
            } catch (err) {
                return fallback;
            }
        },

        /**
         * Writes `value` (JSON-encoded) to `KEY_PREFIX + key`. Swallows
         * errors (e.g. quota exceeded, storage unavailable) rather than
         * throwing — persistence is a nice-to-have, never a hard dependency.
         */
        set(key, value) {
            if (!hasLocalStorage()) return false;
            try {
                const raw = JSON.stringify(value);
                localStorage.setItem(KEY_PREFIX + key, raw);
                // iOS: copy to Preferences so a WebView storage eviction can't
                // wipe progress (see native.js). No-op everywhere else.
                if (BJ.Native) BJ.Native.mirror(KEY_PREFIX + key, raw);
                return true;
            } catch (err) {
                return false;
            }
        },

        // --- Convenience typed accessors for the documented key shapes ---

        getBankroll(fallback = 10000) {
            return this.get('bankroll', fallback);
        },
        setBankroll(amount) {
            return this.set('bankroll', amount);
        },

        getSettings() {
            return Object.assign(defaultSettings(), this.get('settings', {}));
        },
        setSettings(settings) {
            return this.set('settings', Object.assign(defaultSettings(), settings));
        },

        getSessionStats() {
            return this.get('stats_session', defaultStatsBucket());
        },
        setSessionStats(stats) {
            return this.set('stats_session', stats);
        },

        getLifetimeStats() {
            return this.get('stats_lifetime', defaultStatsBucket());
        },
        setLifetimeStats(stats) {
            return this.set('stats_lifetime', stats);
        },

        getMistakeLog() {
            return this.get('mistake_log', []);
        },
        /**
         * Pushes one entry onto the mistake log ring buffer, trimming to
         * MISTAKE_LOG_CAP from the front (oldest entries drop first).
         */
        pushMistake(entry) {
            const log = this.getMistakeLog();
            log.push(entry);
            while (log.length > MISTAKE_LOG_CAP) log.shift();
            this.set('mistake_log', log);
            return log;
        },

        getAccuracyHistory() {
            return this.get('accuracy_history', []);
        },
        /**
         * Pushes one graded decision — `{ t, correct, mode }` — onto the
         * accuracy ring buffer. Deliberately per-decision rather than a
         * pre-aggregated rollup: the trend chart derives a rolling average
         * from these, and keeping the raw points means the window size can
         * change later without a migration.
         */
        pushDecision(entry) {
            const log = this.getAccuracyHistory();
            log.push(entry);
            while (log.length > ACCURACY_HISTORY_CAP) log.shift();
            this.set('accuracy_history', log);
            return log;
        },

        /**
         * CURRENT FORM, per mode: `{ <mode>: '110111...' }`, newest last, each
         * capped at ROLLING_FORM_CAP.
         *
         * This is deliberately NOT derived from `accuracy_history`. That log
         * is one shared 200-entry ring across every mode, so a session spent
         * on hard totals evicts every soft-total result in it — the per-mode
         * window it could offer is whatever is left over, which is a different
         * (and much shorter) window for each mode depending on what you
         * happened to drill last. Rust detection needs a fixed, comparable
         * window per section, so each mode gets its own buffer.
         *
         * Stored as a string of '1'/'0' rather than an array of booleans
         * because it is rewritten on every single graded decision: one char
         * per result keeps a full window at ~100 bytes per mode, where a JSON
         * boolean array is 40x that and is parsed and re-serialised just as
         * often.
         */
        getRollingForm() {
            const raw = this.get('rolling_form', {});
            return (raw && typeof raw === 'object') ? raw : {};
        },
        pushRollingResult(mode, correct) {
            if (!mode) return null;
            const form = this.getRollingForm();
            const prev = typeof form[mode] === 'string' ? form[mode] : '';
            form[mode] = (prev + (correct ? '1' : '0')).slice(-ROLLING_FORM_CAP);
            this.set('rolling_form', form);
            return form;
        },

        // --- Phase 4c: gamification (progression / achievements / challenge) ---

        getProgression() {
            return Object.assign(defaultProgression(), this.get('progression', {}));
        },
        setProgression(progression) {
            return this.set('progression', progression);
        },

        getAchievements() {
            return this.get('achievements', []); // [{ id, unlockedAt }]
        },
        /**
         * Unlocks `id` if not already unlocked (idempotent — safe to call on
         * every check, not just the first time a threshold is crossed).
         * Returns the NEW entry if this call actually unlocked it, else null
         * — callers use that to know whether to show a toast.
         */
        unlockAchievement(id) {
            const list = this.getAchievements();
            if (list.some((a) => a.id === id)) return null;
            const entry = { id, unlockedAt: Date.now() };
            list.push(entry);
            this.set('achievements', list);
            return entry;
        },

        /**
         * Today's daily challenge, or null if none has been rolled yet (or
         * the stored one is from a previous day — gamification.js checks
         * `.date` against the current date string and rolls a fresh one
         * itself; this accessor is a plain passthrough, no date logic here).
         */
        /**
         * The Basic Strategy Certification record:
         *   { attempt, passedAt, bestAccuracy, attempts }
         * `attempt` is the current or most recent run and is what makes the
         * 500 hands RESUMABLE - it is written after every hand, so closing the
         * app mid-attempt costs at most the hand in progress rather than the
         * afternoon.
         */
        getCertification() {
            return Object.assign({ attempt: null, passedAt: null, bestAccuracy: null, attempts: 0 }, this.get('certification', {}));
        },
        setCertification(record) {
            return this.set('certification', record);
        },

        getChallenge() {
            return this.get('challenge', null);
        },
        setChallenge(challenge) {
            return this.set('challenge', challenge);
        },

        getHandHistory() {
            return this.get('hand_history', []);
        },
        /**
         * Pushes one entry onto the hand history ring buffer, trimming to
         * HAND_HISTORY_CAP from the front (oldest entries drop first).
         */
        pushHandHistory(entry) {
            const history = this.getHandHistory();
            history.push(entry);
            while (history.length > HAND_HISTORY_CAP) history.shift();
            this.set('hand_history', history);
            return history;
        },

        /**
         * No-op upgrade path stub. Reads `schema_version`; if absent or
         * lower than SCHEMA_VERSION, future migration steps go in the
         * `if (version < N)` ladder below, then the version is bumped and
         * saved. At SCHEMA_VERSION = 1 there is nothing to migrate yet —
         * this just seeds the key so future versions have something to
         * compare against.
         */
        migrate() {
            const version = this.get('schema_version', 0);

            if (version < 1) {
                // Placeholder for the 0 -> 1 migration (none needed yet;
                // v1 is the first shape). Future migrations append here,
                // e.g.:
                // if (version < 2) { ... transform old shape ... }
            }

            if (version !== SCHEMA_VERSION) {
                this.set('schema_version', SCHEMA_VERSION);
            }

            return SCHEMA_VERSION;
        }
    };

    BJ.Storage = Storage;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = Storage;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
