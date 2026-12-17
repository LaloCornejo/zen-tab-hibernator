# Zen Tab Hibernator

A Sine/Cosine mod for Zen Browser. It unloads tabs that stay unused for 3
minutes in every space. Unloaded tabs keep their place and reload when you
select them again.

## Features

- Unloads loaded tabs after 3 minutes without selection in every space.
- Works across spaces and browser windows.
- Uses each tab's saved `lastAccessed` time after restart. Tabs that were
  already idle for over 3 minutes can unload on the first sweep.
- Sweeps every 15 seconds. The first sweep runs 5 seconds after startup.
- Unloads pinned tabs inside spaces by default. Essentials stay loaded.
- Protects the active tab, split-view tabs, glance previews, empty tabs, tabs
  in Picture-in-Picture, tabs playing audio, tabs sharing camera, microphone,
  or screen, and tabs with dialogs or `beforeunload` handlers.
- Uses non-forced `gBrowser.discardBrowser`, so Zen guards stay active.

## Install

### Sine / Cosine

1. Install [Sine](https://github.com/CosmoCreeper/Sine).
2. In Zen settings, open Sine and enable installing JS from unofficial sources.
3. Use **Install from GitHub** and paste:

   ```text
   https://github.com/LaloCornejo/zen-tab-hibernator
   ```

4. Install and restart Zen.

### Manual

1. Open `about:support` and click **Profile Folder**.
2. Copy `zen-tab-hibernator.uc.js`, `theme.json`, and `preferences.json` into
   `chrome/sine-mods/zen-tab-hibernator/`.
3. Register the mod in `chrome/sine-mods/mods.json`:

   ```json
   "zen-tab-hibernator": {
     "id": "zen-tab-hibernator",
     "name": "Zen Tab Hibernator",
     "description": "Unloads tabs that stay unused for 3 minutes in every Zen space to free RAM.",
     "author": "Lalo",
     "version": "1.0.0",
     "scripts": {
       "zen-tab-hibernator.uc.js": {
         "include": ["chrome://browser/content/browser.xhtml"]
       }
     },
     "preferences": "preferences.json",
     "no-updates": true,
     "enabled": true
   }
   ```

4. Enable JS from unofficial sources in Sine.
5. Restart Zen.

## Settings

Find the settings in Zen Settings -> Sine/Cosine Mods -> Zen Tab Hibernator.

- `extensions.zen-tab-hibernator.enabled` (default `true`): unload idle tabs.
- `extensions.zen-tab-hibernator.timeout-minutes` (default `3`, minimum `0.5`,
  maximum `1440`): idle minutes before a tab unloads.
- `extensions.zen-tab-hibernator.unload-pinned` (default `true`): also unload
  pinned tabs inside spaces. Essentials are always skipped.
- `extensions.zen-tab-hibernator.skip-media` (default `true`): keep tabs that
  play audio, use Picture-in-Picture, or share camera, microphone, or screen.
- `extensions.zen-tab-hibernator.debug` (default `false`): log skipped tabs to
  the Browser Console.

## How it works

The mod runs in each browser window and tracks when each tab was last selected.
The active tab is marked as used on every sweep. So the selected tab stays
loaded even if you do not touch it for a long time.

When another tab passes the idle limit, the mod checks the safety rules. It
then flushes tab state with `gBrowser.prepareDiscardBrowser` and checks the
rules again. If the tab is still eligible, it calls `gBrowser.discardBrowser`
without force. A failed check retries on the next sweep.

At startup, non-selected tabs use their saved `lastAccessed` time. The first
sweep can reclaim old restored tabs immediately. An active tab always gets the
full timeout from startup.

## Diagnostics

Open the Browser Console and filter for `Zen Tab Hibernator`. The mod logs
unload counts when tabs unload. Enable the debug setting to log skipped tabs.

In the Browser Console, run:

```js
ZenTabHibernator.status()
ZenTabHibernator.sweep()
```

`status()` shows the current settings, unload count, and last unload.
`sweep()` runs one scan now.

## Development

Run the mocked browser tests with Node.js:

```sh
node tests/zen-tab-hibernator.test.cjs
```

The test uses only Node built-ins. It covers idle timeout, active-tab
protection, split view, Essentials, pinned tabs, media protection, pause,
selection resets, and a selection race during state flush.

For live tests, copy the root mod files into the Zen profile folder
`chrome/sine-mods/zen-tab-hibernator/` and restart Zen.

## Compatibility

- Zen Browser 1.26b
- Sine 2.3c (Cosine branch)

The mod needs Zen workspace and tab APIs: `gZenWorkspaces.allStoredTabs`,
`gBrowser.prepareDiscardBrowser`, and `gBrowser.discardBrowser`.

## License

MIT. See [LICENSE](LICENSE).
