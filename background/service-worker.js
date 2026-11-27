// MV3 service worker: lifecycle listeners + message router.

import { CMD } from "./constants.js";
import { attachAndEnable, detachAndDisable, handleDetached, handleDebuggerEvent, isAttached, reconcileAfterRestart } from "./cdp.js";
import { getState, getEntries, getEntry, clearEntries, getEntryCount, getMeta, setMeta, setTabState } from "./store.js";
import { buildHar, buildJsonExport } from "./har.js";

// Must run at top level: registering panel-open-on-icon-click.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// ---------------------------------------------------------------- debugger events

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (!source || typeof source.tabId !== "number") return;
  if (!isAttached(source.tabId)) return;
  try {
    handleDebuggerEvent(source, method, params);
  } catch (e) {
    console.error("debugger event error", method, e);
  }
});

chrome.debugger.onDetach.addListener(async (source, reason) => {
  if (!source || typeof source.tabId !== "number") return;
  // Authoritative detach: user clicked "Cancel" on the infobar, or tab closed.
  await handleDetached(source.tabId, reason);
});

// ---------------------------------------------------------------- tabs

chrome.tabs.onRemoved.addListener(async (tabId) => {
  // Debugger detaches itself on close; just drop state. Entries stay exportable.
  await handleDetached(tabId);
});

// ---------------------------------------------------------------- lifecycle

chrome.runtime.onInstalled.addListener(() => void reconcileAfterRestart());
chrome.runtime.onStartup.addListener(() => void reconcileAfterRestart());

// ---------------------------------------------------------------- message router

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg.cmd !== "string") return false;
  void route(msg)
    .then((result) => sendResponse({ ok: true, result }))
    .catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
  return true; // async response
});

async function route(msg) {
  const tabId = msg.tabId;
  switch (msg.cmd) {
    case CMD.ATTACH: {
      const st = await getState();
      const declined = st.tabs[String(tabId)]?.declined;
      if (declined && !msg.force) return { skipped: true }; // user cancelled before; auto-attach stays away
      await attachAndEnable(tabId);
      if (declined) await setTabState(tabId, { declined: false });
      await setMetaHost(tabId);
      return { state: await getState() };
    }

    case CMD.DETACH:
      await detachAndDisable(tabId);
      // Manual stop also blocks auto-attach (explicit Start re-enables).
      await setTabState(tabId, { declined: true });
      return { state: await getState() };

    case CMD.CLEAR:
      await clearEntries(tabId);
      return { count: 0 };

    case CMD.GET_STATE:
      return {
        state: await getState(),
        meta: await getMeta(tabId),
        count: await countFor(tabId),
      };

    case CMD.GET_ENTRIES:
      return { entries: await getEntries(tabId) };

    case CMD.GET_ENTRY:
      return { entry: await getEntry(tabId, msg.seq) };

    case CMD.BUILD_HAR: {
      const entries = await getEntries(tabId);
      const meta = await getMeta(tabId);
      return { har: buildHar(entries, meta) };
    }

    case CMD.BUILD_JSON: {
      const entries = await getEntries(tabId);
      const meta = await getMeta(tabId);
      return { json: buildJsonExport(entries, meta) };
    }

    default:
      throw new Error(`unknown cmd: ${msg.cmd}`);
  }
}

async function countFor(tabId) {
  return getEntryCount(tabId);
}

async function setMetaHost(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    const host = tab.url ? safeHost(tab.url) : "";
    await setMeta(tabId, { host, title: tab.title || host });
  } catch { /* tab may be gone */ }
}

function safeHost(url) {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}
