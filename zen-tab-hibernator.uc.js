// Zen Tab Hibernator - a Cosine (Sine) mod for Zen Browser.
// Unloads tabs that stay unused for the configured idle time in every space.
(() => {
  "use strict";

  const VERSION = "1.0.0";
  const LOG = "[Zen Tab Hibernator]";
  const DEFAULT_TIMEOUT_MINUTES = 3;
  const SWEEP_INTERVAL_MS = 15_000;
  const FIRST_SWEEP_DELAY_MS = 5_000;
  const MIN_TIMEOUT_MS = 30_000;
  const MAX_TIMEOUT_MS = 24 * 60 * 60_000;

  const PREF = Object.freeze({
    enabled: "extensions.zen-tab-hibernator.enabled",
    timeoutMinutes: "extensions.zen-tab-hibernator.timeout-minutes",
    unloadPinned: "extensions.zen-tab-hibernator.unload-pinned",
    skipMedia: "extensions.zen-tab-hibernator.skip-media",
    debug: "extensions.zen-tab-hibernator.debug",
  });

  // Last time a tab was selected or part of the visible selection.
  const lastUsed = new WeakMap();
  let lastActiveTabs = new Set();
  let sweepInterval = null;
  let firstSweepTimer = null;
  let sweeping = false;
  let destroyed = false;
  let lastSweepAt = 0;
  let unloadedCount = 0;
  let lastUnload = null;

  // ---------- Preferences ----------

  function prefBool(name, fallback) {
    try {
      return Services.prefs.getBoolPref(name, fallback);
    } catch {
      return fallback;
    }
  }

  function prefNumber(name, fallback) {
    let raw;
    try {
      raw = Services.prefs.getStringPref(name, String(fallback));
    } catch {
      try {
        raw = String(Services.prefs.getIntPref(name, fallback));
      } catch {
        return fallback;
      }
    }
    const value = Number.parseFloat(raw);
    return Number.isFinite(value) ? value : fallback;
  }

  function readConfig() {
    const minutes = prefNumber(PREF.timeoutMinutes, DEFAULT_TIMEOUT_MINUTES);
    return {
      enabled: prefBool(PREF.enabled, true),
      timeoutMs: Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(minutes * 60_000))),
      unloadPinned: prefBool(PREF.unloadPinned, true),
      skipMedia: prefBool(PREF.skipMedia, true),
      debug: prefBool(PREF.debug, false),
    };
  }

  // ---------- Logging ----------

  function log(cfg, ...args) {
    if (cfg?.debug) {
      console.info(LOG, ...args);
    }
  }

  function info(...args) {
    console.info(LOG, ...args);
  }

  function warn(...args) {
    console.warn(LOG, ...args);
  }

  // ---------- Tab discovery ----------

  function allTabs(win = window) {
    try {
      const stored = win.gZenWorkspaces?.allStoredTabs;
      if (stored?.length) {
        return [...stored];
      }
    } catch (error) {
      warn("allStoredTabs failed; using gBrowser.tabs", error);
    }
    return [...(win.gBrowser?.tabs ?? [])];
  }

  function activeTabs(win, tabs) {
    const gBrowser = win.gBrowser;
    const active = new Set();
    try {
      for (const tab of gBrowser?.selectedTabs ?? []) {
        active.add(tab);
      }
    } catch {
      // selectedTabs is optional on non-Zen builds
    }
    if (gBrowser?.selectedTab) {
      active.add(gBrowser.selectedTab);
    }
    for (const tab of tabs) {
      try {
        if (tab.selected || tab.multiselected || tab.splitview?.hasActiveTab) {
          active.add(tab);
        }
      } catch {
        // Ignore a tab that is being removed.
      }
    }
    return active;
  }

  function isInUseNow(win, tab) {
    try {
      if (tab.selected || tab.multiselected || tab.splitview?.hasActiveTab) {
        return true;
      }
      if (win.gBrowser?.selectedTab === tab) {
        return true;
      }
      return (win.gBrowser?.selectedTabs ?? []).includes(tab);
    } catch {
      return true;
    }
  }

  // ---------- Idle tracking ----------

  function touch(tab, when = Date.now()) {
    if (tab) {
      lastUsed.set(tab, when);
    }
  }

  function lastUsedAt(tab, now) {
    let when = lastUsed.get(tab);
    if (when === undefined) {
      const stored = Number(tab.lastAccessed);
      // Restored tabs keep their old lastAccessed. Clamp bad or future values.
      when = Number.isFinite(stored) && stored > 0 && stored <= now ? stored : now;
      lastUsed.set(tab, when);
    }
    return when;
  }

  function isLoaded(tab) {
    try {
      const browser = tab?.linkedBrowser;
      return Boolean(
        tab?.isConnected &&
          !tab.closing &&
          browser?.isConnected &&
          browser.isRemoteBrowser &&
          !tab.hasAttribute("pending")
      );
    } catch {
      return false;
    }
  }

  function spaceNameFor(win, workspaceId) {
    if (!workspaceId) {
      return "unknown space";
    }
    try {
      const spaces = win.gZenWorkspaces?.getWorkspaces?.() ?? [];
      return spaces.find(space => space.uuid === workspaceId)?.name || workspaceId;
    } catch {
      return workspaceId;
    }
  }

  // Returns an empty string when the tab may be unloaded, or a reason to keep it.
  function blockReason(tab, cfg, active) {
    try {
      if (!tab?.isConnected || tab.closing) {
        return "closed";
      }
      if (active.has(tab) || tab.selected || tab.multiselected) {
        return "active";
      }
      if (tab.splitview?.hasActiveTab) {
        return "active split view";
      }
      if (tab.linkedBrowser?.zenModeActive) {
        return "glance preview";
      }
      if (tab.hasAttribute("zen-empty-tab")) {
        return "empty tab";
      }
      if (tab.hasAttribute("zen-essential")) {
        return "essential";
      }
      if (tab.undiscardable) {
        return "undiscardable";
      }
      if (tab.pinned && !cfg.unloadPinned) {
        return "pinned";
      }
      if (!isLoaded(tab)) {
        return "not loaded";
      }
      if (tab.pictureinpicture || tab.hasAttribute("pictureinpicture")) {
        return "picture-in-picture";
      }
      if (cfg.skipMedia) {
        if (tab.soundPlaying || tab.hasAttribute("soundplaying")) {
          return "playing audio";
        }
        if (tab.hasAttribute("sharing")) {
          return "sharing camera, microphone, or screen";
        }
      }
      const spec = tab.linkedBrowser?.currentURI?.spec || "";
      if (!spec || spec === "about:blank") {
        return "blank page";
      }
      return "";
    } catch {
      return "unreadable tab state";
    }
  }

  // ---------- Unloading ----------

  async function discardTab(tab, cfg, idleMs) {
    const gBrowser = window.gBrowser;
    const title = tab.label || tab.linkedBrowser?.currentURI?.spec || "tab";
    const workspaceId = tab.getAttribute("zen-workspace-id") || "";
    const spaceName = spaceNameFor(window, workspaceId);

    try {
      if (typeof gBrowser.prepareDiscardBrowser === "function") {
        await gBrowser.prepareDiscardBrowser(tab);
      }
      // State can change during the async state flush. Check again before discarding.
      if (destroyed || !isLoaded(tab) || isInUseNow(window, tab)) {
        return false;
      }
      const active = activeTabs(window, allTabs(window));
      if (blockReason(tab, cfg, active)) {
        return false;
      }
      // Non-forced discard respects beforeunload handlers and open tab dialogs.
      const discarded = gBrowser.discardBrowser(tab);
      if (!discarded) {
        log(cfg, `browser kept "${title}" loaded (dialog, beforeunload, or unsupported tab)`);
        return false;
      }
      lastUnload = {
        title,
        space: spaceName,
        idleMinutes: Math.round((idleMs / 60_000) * 10) / 10,
        at: Date.now(),
      };
      log(cfg, `unloaded "${title}" in ${spaceName} after ${lastUnload.idleMinutes} min idle`);
      return true;
    } catch (error) {
      warn(`could not unload "${title}"`, error);
      return false;
    }
  }

  async function sweep() {
    if (destroyed || sweeping) {
      return { skipped: true, unloaded: 0 };
    }
    const cfg = readConfig();
    if (!cfg.enabled) {
      lastSweepAt = Date.now();
      return { disabled: true, unloaded: 0 };
    }

    sweeping = true;
    const now = Date.now();
    let considered = 0;
    let unloaded = 0;
    try {
      const tabs = allTabs(window);
      const active = activeTabs(window, tabs);
      for (const tab of active) {
        touch(tab, now);
      }
      lastActiveTabs = new Set(active);

      for (const tab of tabs) {
        if (destroyed || !tab?.isConnected) {
          continue;
        }
        if (active.has(tab) || tab.selected || tab.multiselected) {
          touch(tab, now);
          continue;
        }
        const idleMs = now - lastUsedAt(tab, now);
        if (idleMs < cfg.timeoutMs) {
          continue;
        }
        const reason = blockReason(tab, cfg, active);
        if (reason) {
          log(cfg, `keeping ${tab.label || "tab"} (${reason})`);
          continue;
        }
        considered++;
        if (await discardTab(tab, cfg, idleMs)) {
          unloaded++;
        }
      }
    } catch (error) {
      warn("sweep failed", error);
    } finally {
      sweeping = false;
      lastSweepAt = Date.now();
    }

    if (unloaded > 0) {
      unloadedCount += unloaded;
      info(`unloaded ${unloaded} idle tab(s); ${unloadedCount} total in this window`);
    }
    return { unloaded, considered };
  }

  // ---------- Events ----------

  function stampCurrentSelection(now = Date.now()) {
    for (const tab of lastActiveTabs) {
      touch(tab, now);
    }
    const next = activeTabs(window, allTabs(window));
    for (const tab of next) {
      touch(tab, now);
    }
    lastActiveTabs = next;
  }

  function onTabSelect() {
    // Tabs in lastActiveTabs were in use until this selection change.
    stampCurrentSelection();
  }

  function onTabActivity(event) {
    touch(event.target, Date.now());
  }

  function onTabClose(event) {
    lastActiveTabs.delete(event.target);
  }

  function destroy() {
    destroyed = true;
    if (sweepInterval !== null) {
      window.clearInterval(sweepInterval);
      sweepInterval = null;
    }
    if (firstSweepTimer !== null) {
      window.clearTimeout(firstSweepTimer);
      firstSweepTimer = null;
    }
    const container = window.gBrowser?.tabContainer;
    if (container) {
      container.removeEventListener("TabSelect", onTabSelect, true);
      container.removeEventListener("TabOpen", onTabActivity, true);
      container.removeEventListener("TabPinned", onTabActivity, true);
      container.removeEventListener("TabUnpinned", onTabActivity, true);
      container.removeEventListener("TabClose", onTabClose, true);
    }
    window.removeEventListener("unload", destroy);
  }

  // ---------- Init ----------

  function init() {
    if (destroyed) {
      return;
    }
    const container = window.gBrowser?.tabContainer;
    if (!container) {
      window.setTimeout(init, 1_000);
      return;
    }

    container.addEventListener("TabSelect", onTabSelect, true);
    container.addEventListener("TabOpen", onTabActivity, true);
    container.addEventListener("TabPinned", onTabActivity, true);
    container.addEventListener("TabUnpinned", onTabActivity, true);
    container.addEventListener("TabClose", onTabClose, true);
    window.addEventListener("unload", destroy, { once: true });

    const cfg = readConfig();
    stampCurrentSelection();
    firstSweepTimer = window.setTimeout(() => {
      firstSweepTimer = null;
      void sweep();
    }, FIRST_SWEEP_DELAY_MS);
    sweepInterval = window.setInterval(() => void sweep(), SWEEP_INTERVAL_MS);

    info(
      `v${VERSION} ready: idle limit ${cfg.timeoutMs / 60_000} min, ` +
        `${cfg.enabled ? "enabled" : "paused"}`
    );
  }

  window.ZenTabHibernator = {
    version: VERSION,
    sweep,
    status() {
      const cfg = readConfig();
      return {
        version: VERSION,
        enabled: cfg.enabled,
        timeoutMinutes: cfg.timeoutMs / 60_000,
        unloadPinned: cfg.unloadPinned,
        skipMedia: cfg.skipMedia,
        debug: cfg.debug,
        sweeping,
        lastSweepAt,
        unloadedCount,
        lastUnload,
      };
    },
  };

  init();
})();
