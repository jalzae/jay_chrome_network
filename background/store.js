// chrome.storage.local schema + ring buffer.
// Keys:
//   settings            { maxEntries, maxBodyBytes, captureBodies }
//   state               { version, tabs: { "<tabId>": { attached, attachedAt, host } } }
//   meta:<tabId>        { seq, host, title }
//   idx:<tabId>         [seqIds, newest last, capped]
//   e:<tabId>:<seq>     { entry }

import { MAX_ENTRIES_PER_TAB } from "./constants.js";

const DEFAULT_SETTINGS = {
  maxEntries: MAX_ENTRIES_PER_TAB,
  maxBodyBytes: 2 * 1024 * 1024,
  captureBodies: true,
};

export async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}

export async function setSetting(key, value) {
  const settings = await getSettings();
  settings[key] = value;
  await chrome.storage.local.set({ settings });
}

// ---------------------------------------------------------------- state

export async function getState() {
  const { state } = await chrome.storage.local.get("state");
  return state || { version: 1, tabs: {} };
}

export async function setTabState(tabId, patch) {
  const state = await getState();
  const key = String(tabId);
  state.tabs[key] = { ...(state.tabs[key] || {}), ...patch };
  await chrome.storage.local.set({ state });
  return state.tabs[key];
}

export async function clearTabState(tabId) {
  const state = await getState();
  delete state.tabs[String(tabId)];
  await chrome.storage.local.set({ state });
}

// ---------------------------------------------------------------- meta

export async function getMeta(tabId) {
  const key = `meta:${tabId}`;
  const res = await chrome.storage.local.get(key);
  return (
    res[key] || {
      seq: 0,
      host: "",
      title: "",
    }
  );
}

export async function setMeta(tabId, patch) {
  const key = `meta:${tabId}`;
  const meta = { ...(await getMeta(tabId)), ...patch };
  await chrome.storage.local.set({ [key]: meta });
  return meta;
}

export async function nextSeq(tabId) {
  const meta = await getMeta(tabId);
  meta.seq += 1;
  await chrome.storage.local.set({ [`meta:${tabId}`]: meta });
  return meta.seq;
}

// ---------------------------------------------------------------- entries

export async function appendEntry(tabId, entry) {
  const seq = await nextSeq(tabId);
  const idKey = `idx:${tabId}`;
  const entryKey = `e:${tabId}:${seq}`;
  const full = { ...entry, tabId, seq };
  const { [idKey]: ids } = await chrome.storage.local.get(idKey);
  const list = ids || [];
  list.push(String(seq));
  const settings = await getSettings();
  const evicted = list.length > settings.maxEntries ? list.splice(0, list.length - settings.maxEntries) : [];
  await chrome.storage.local.set({
    [idKey]: list,
    [entryKey]: full,
  });
  if (evicted.length) {
    await chrome.storage.local.remove(evicted.map((s) => `e:${tabId}:${s}`));
  }
  return full;
}

export async function updateEntry(tabId, seq, patch) {
  const entryKey = `e:${tabId}:${seq}`;
  const { [entryKey]: entry } = await chrome.storage.local.get(entryKey);
  if (!entry) return null;
  const updated = { ...entry, ...patch };
  await chrome.storage.local.set({ [entryKey]: updated });
  return updated;
}

export async function getEntries(tabId) {
  const idKey = `idx:${tabId}`;
  const { [idKey]: ids } = await chrome.storage.local.get(idKey);
  if (!ids || !ids.length) return [];
  const keys = ids.map((s) => `e:${tabId}:${s}`);
  const res = await chrome.storage.local.get(keys);
  return ids.map((s) => res[`e:${tabId}:${s}`]).filter(Boolean);
}

export async function getEntry(tabId, seq) {
  const entryKey = `e:${tabId}:${seq}`;
  const { [entryKey]: entry } = await chrome.storage.local.get(entryKey);
  return entry || null;
}

export async function clearEntries(tabId) {
  const ids = await getEntries(tabId);
  const keys = ids.map((e) => `e:${tabId}:${e.seq}`);
  await chrome.storage.local.remove([...keys, `idx:${tabId}`]);
}

export async function getEntryCount(tabId) {
  const idKey = `idx:${tabId}`;
  const { [idKey]: ids } = await chrome.storage.local.get(idKey);
  return ids ? ids.length : 0;
}
