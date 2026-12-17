const fs = require("fs");
const vm = require("vm");
const assert = require("assert");

const path = require("path");
const scriptPath = path.join(__dirname, "..", "zen-tab-hibernator.uc.js");
const code = fs.readFileSync(scriptPath, "utf8");

let now = 1_800_000_000_000;
const RealDate = Date;
class FakeDate extends RealDate {
  static now() { return now; }
}

const prefMap = new Map();
const listeners = new Map();
const logs = [];
let discardCalls = [];

function makeTab(opts = {}) {
  const attrs = new Map(Object.entries(opts.attrs || {}));
  const tab = {
    label: opts.label || "tab",
    isConnected: opts.isConnected !== false,
    closing: false,
    selected: !!opts.selected,
    multiselected: false,
    splitview: opts.splitview || null,
    pinned: !!opts.pinned,
    undiscardable: !!opts.undiscardable,
    pictureinpicture: !!opts.pictureinpicture,
    soundPlaying: !!opts.soundPlaying,
    lastAccessed: opts.lastAccessed ?? now,
    linkedBrowser: {
      isConnected: opts.loaded !== false,
      isRemoteBrowser: opts.loaded !== false,
      currentURI: { spec: opts.url ?? "https://example.com/" },
      zenModeActive: !!opts.zenModeActive,
    },
    hasAttribute(name) { return attrs.has(name); },
    getAttribute(name) { return attrs.get(name) ?? null; },
    setAttribute(name, value) { attrs.set(name, String(value)); },
    removeAttribute(name) { attrs.delete(name); },
    toggleAttribute(name, force) { if (force) attrs.set(name, ""); else attrs.delete(name); return true; },
    _attrs: attrs,
  };
  return tab;
}

const workspaceA = "{space-a}";
const workspaceB = "{space-b}";

const activeTab = makeTab({ label: "Active", selected: true, lastAccessed: now - 999_000, attrs: { "zen-workspace-id": workspaceA } });
const oldTab = makeTab({ label: "Old", lastAccessed: now - 200_000, attrs: { "zen-workspace-id": workspaceA } });
const freshTab = makeTab({ label: "Fresh", lastAccessed: now - 60_000, attrs: { "zen-workspace-id": workspaceA } });
const pinnedTab = makeTab({ label: "Pinned", pinned: true, lastAccessed: now - 300_000, attrs: { "zen-workspace-id": workspaceB } });
const essentialTab = makeTab({ label: "Essential", pinned: true, lastAccessed: now - 400_000, attrs: { "zen-workspace-id": workspaceA, "zen-essential": "true" } });
const pinnedFresh = makeTab({ label: "Pinned Fresh", pinned: true, lastAccessed: now - 30_000, attrs: { "zen-workspace-id": workspaceB } });
const audioTab = makeTab({ label: "Audio", soundPlaying: true, lastAccessed: now - 400_000, attrs: { "zen-workspace-id": workspaceA } });
const sharingTab = makeTab({ label: "Sharing", lastAccessed: now - 400_000, attrs: { "zen-workspace-id": workspaceA, sharing: "true" } });
const pipTab = makeTab({ label: "PiP", pictureinpicture: true, lastAccessed: now - 400_000 });
const splitView = { hasActiveTab: true, tabs: [] };
const splitTab = makeTab({ label: "Split", lastAccessed: now - 400_000, splitview: splitView });
const inactiveSplitView = { hasActiveTab: false, tabs: [] };
const inactiveSplitTab = makeTab({ label: "Old split hidden", lastAccessed: now - 400_000, splitview: inactiveSplitView });
const glanceTab = makeTab({ label: "Glance", zenModeActive: true, lastAccessed: now - 400_000 });
const emptyTab = makeTab({ label: "Empty", lastAccessed: now - 400_000, attrs: { "zen-empty-tab": "true" } });
const blankTab = makeTab({ label: "Blank", lastAccessed: now - 400_000, url: "about:blank" });
const pendingTab = makeTab({ label: "Pending", lastAccessed: now - 400_000, loaded: false, attrs: { pending: "true" } });
const dialogTab = makeTab({ label: "Dialog", lastAccessed: now - 400_000 });
const undiscardableTab = makeTab({ label: "Undiscardable", lastAccessed: now - 400_000, undiscardable: true });
const backgroundTab = makeTab({ label: "Background Old", lastAccessed: now - 500_000, attrs: { "zen-workspace-id": workspaceB } });
const raceTab = makeTab({ label: "Race", lastAccessed: now - 500_000 });

const all = [
  activeTab, oldTab, freshTab, pinnedTab, essentialTab, pinnedFresh,
  audioTab, sharingTab, pipTab, splitTab, inactiveSplitTab, glanceTab,
  emptyTab, blankTab, pendingTab, dialogTab, undiscardableTab,
  backgroundTab, raceTab,
];
splitView.tabs = [splitTab];

const gBrowser = {
  tabs: all,
  selectedTab: activeTab,
  selectedTabs: [activeTab, splitTab],
  tabContainer: {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
  },
  async prepareDiscardBrowser(tab) {
    if (tab === raceTab) {
      // Simulate the user selecting this tab while its state is being flushed.
      await Promise.resolve();
      tab.selected = true;
      gBrowser.selectedTab = tab;
      gBrowser.selectedTabs = [tab];
    }
  },
  discardBrowser(tab) {
    discardCalls.push(tab.label);
    if (tab.selected || tab === dialogTab) return false;
    if (tab.hasAttribute("pending") || !tab.linkedBrowser.isRemoteBrowser) return false;
    tab.setAttribute("pending", "true");
    tab.linkedBrowser.isRemoteBrowser = false;
    return true;
  },
};

const sandbox = {
  console: {
    info: (...args) => logs.push(["info", ...args]),
    warn: (...args) => logs.push(["warn", ...args]),
  },
  Services: {
    prefs: {
      getBoolPref(name, fallback = false) {
        const p = prefMap.get(name);
        if (p && p.type === "bool") return p.value;
        return fallback;
      },
      getStringPref(name, fallback = "") {
        const p = prefMap.get(name);
        if (p && p.type === "string") return p.value;
        if (p) throw new Error("not string");
        return fallback;
      },
      getIntPref(name, fallback = 0) {
        const p = prefMap.get(name);
        if (p && p.type === "int") return p.value;
        if (p) throw new Error("not int");
        return fallback;
      },
    },
  },
  Date: FakeDate,
  setTimeout() { return 1; },
  clearTimeout() {},
  setInterval() { return 2; },
  clearInterval() {},
  addEventListener() {},
  removeEventListener() {},
  gBrowser,
  gZenWorkspaces: {
    allStoredTabs: all,
    getWorkspaces: () => [{ uuid: workspaceA, name: "Owo" }, { uuid: workspaceB, name: "YT" }],
  },
};
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: scriptPath });

function fire(type, target) {
  for (const fn of listeners.get(type) || []) fn({ type, target });
}
function resetPending() {
  for (const tab of all) {
    if (tab.hasAttribute("pending") && tab !== pendingTab) {
      tab.removeAttribute("pending");
      tab.linkedBrowser.isRemoteBrowser = true;
    }
  }
  discardCalls = [];
}

(async () => {
  const api = sandbox.window.ZenTabHibernator;
  assert(api, "API exposed");

  // Test 1: default sweep unloads only idle, discardable tabs.
  let result = await api.sweep();
  assert.deepStrictEqual(discardCalls.sort(), ["Background Old", "Dialog", "Old", "Old split hidden", "Pinned"].sort());
  const expectedUnloaded = ["Old", "Pinned", "Background Old", "Old split hidden"];
  for (const name of expectedUnloaded) {
    const tab = all.find(t => t.label === name);
    assert(tab.hasAttribute("pending"), `${name} should be unloaded, pending=${tab.hasAttribute("pending")}`);
  }
  for (const name of ["Active", "Fresh", "Essential", "Audio", "Sharing", "PiP", "Split", "Glance", "Empty", "Blank", "Dialog", "Undiscardable", "Race"]) {
    const tab = all.find(t => t.label === name);
    assert(!tab.hasAttribute("pending"), `${name} should stay loaded`);
  }

  // Reset and test pref: timeout 1 minute, debug off.
  resetPending();
  raceTab.selected = false;
  gBrowser.selectedTab = activeTab;
  gBrowser.selectedTabs = [activeTab, splitTab];
  prefMap.set("extensions.zen-tab-hibernator.timeout-minutes", { type: "string", value: "1" });
  now += 70_000;
  result = await api.sweep();
  assert(freshTab.hasAttribute("pending"), "fresh tab should unload after 1 minute timeout + 70s");
  assert(!activeTab.hasAttribute("pending"), "active tab stays loaded");
  assert(pinnedFresh.hasAttribute("pending"), "pinned fresh unloads once it passes the 1 minute timeout");

  // Test selection resets idle timer: reload freshTab, select it, then leave.
  resetPending();
  freshTab.removeAttribute("pending");
  freshTab.linkedBrowser.isRemoteBrowser = true;
  freshTab.selected = true;
  gBrowser.selectedTab = freshTab;
  gBrowser.selectedTabs = [freshTab];
  fire("TabSelect", freshTab);
  freshTab.selected = false;
  gBrowser.selectedTab = activeTab;
  gBrowser.selectedTabs = [activeTab, splitTab];
  fire("TabSelect", activeTab);
  now += 55_000;
  await api.sweep();
  assert(!freshTab.hasAttribute("pending"), "freshTab kept within 1 min after being left");
  now += 15_000;
  await api.sweep();
  assert(freshTab.hasAttribute("pending"), "freshTab unloaded 70s after being left");

  // Test enabled=false pauses unloading.
  prefMap.set("extensions.zen-tab-hibernator.enabled", { type: "bool", value: false });
  resetPending();
  const paused = await api.sweep();
  assert.strictEqual(paused.disabled, true);
  assert.strictEqual(discardCalls.length, 0, "no discard calls while disabled");
  prefMap.delete("extensions.zen-tab-hibernator.enabled");

  // Test unloadPinned=false keeps pinned tabs.
  prefMap.set("extensions.zen-tab-hibernator.unload-pinned", { type: "bool", value: false });
  prefMap.set("extensions.zen-tab-hibernator.timeout-minutes", { type: "string", value: "3" });
  now += 200_000;
  resetPending();
  await api.sweep();
  assert(!pinnedTab.hasAttribute("pending"), "pinned tab kept when unload-pinned=false");
  assert(oldTab.hasAttribute("pending"), "non-pinned old tab still unloads when unload-pinned=false");
  prefMap.delete("extensions.zen-tab-hibernator.unload-pinned");

  // Test skipMedia=false allows audio/sharing tabs to unload.
  prefMap.set("extensions.zen-tab-hibernator.skip-media", { type: "bool", value: false });
  resetPending();
  await api.sweep();
  assert(audioTab.hasAttribute("pending"), "audio tab unloads when skip-media=false");
  assert(sharingTab.hasAttribute("pending"), "sharing tab unloads when skip-media=false");
  prefMap.delete("extensions.zen-tab-hibernator.skip-media");

  // Test invalid timeout falls back / clamps to minimum 30 seconds.
  prefMap.set("extensions.zen-tab-hibernator.timeout-minutes", { type: "string", value: "not-a-number" });
  resetPending();
  const status = api.status();
  assert.strictEqual(status.timeoutMinutes, 3, "invalid timeout falls back to 3 minutes");
  prefMap.set("extensions.zen-tab-hibernator.timeout-minutes", { type: "string", value: "0.01" });
  assert.strictEqual(api.status().timeoutMinutes, 0.5, "timeout clamps to 0.5 minutes");
  prefMap.delete("extensions.zen-tab-hibernator.timeout-minutes");

  console.log("ALL TESTS PASSED");
  console.log("final status:", JSON.stringify(api.status(), null, 2));
})().catch(err => { console.error(err); process.exit(1); });
