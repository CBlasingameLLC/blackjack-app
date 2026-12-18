# Blackjack Pro

A 6-deck S17 blackjack trainer: Hi-Lo counting, basic strategy grading,
Illustrious 18 deviations, certification, and an edge/EV calculator.

One web app in `public/` + `index.html` (plain deferred scripts, no bundler
step for the game code) is shipped three ways. A change to the engine lands on
all of them at once.

| Target | Shell | Built from |
|---|---|---|
| Web / PWA | Vercel | `dist/` |
| iOS | Capacitor 9 (`ios/`) | `dist/` → `ios/App/App/public` |
| Windows | Electron (`desktop/`) | `../dist` — see `desktop/README.md` |

## Requirements

- **Node 24+** (the Capacitor 9 CLI refuses to run on older Node)
- iOS: macOS with Xcode 26+, an Apple Developer team selected under
  Signing & Capabilities

## Commands

```bash
npm install
npm run dev         # Vite dev server
npm run verify      # strategy, count, table-sim, certification, mastery, EV checks
npm run build       # → dist/
npm run ios         # verify → build → cap sync ios → open Xcode
npm run ios:sync    # same, without opening Xcode
```

## iOS notes

- `ios/` is committed source (Info.plist, privacy manifest, icons, signing).
  `ios/App/App/public` and the generated `capacitor.config.json` copy are
  ignored; `cap sync` regenerates them.
- Native plugins are reached only through `public/js/blackjack/native.js`,
  which is a no-op on web and desktop.
- Progress lives in `localStorage` on every platform. On iOS, each write is
  also mirrored to `@capacitor/preferences` (UserDefaults) and restored at
  launch if WebKit has evicted the WebView's storage.
- iPhone only, portrait only.
