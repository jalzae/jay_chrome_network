// Side panel controller: tracks active tab, renders entries, toggle + export.

import { show as showDetail, close as closeDetail, refresh as refreshDetail } from "./detail.js";
import { fmtBytes, fmtMs, statusClass } from "./format.js";

const $ = (id) => document.getElementById(id);
const els = {
  favicon: $("favicon"),
  tabTitle: $("tabTitle"),
  statusLine: $("statusLine"),
  statusText: $("statusText"),
  toggleBtn: $("toggleBtn"),
  filter: $("filter"),
  methodFilter: $("methodFilter"),
  typeFilter: $("typeFilter"),
  statusFilter: $("statusFilter"),
  clearBtn: $("clearBtn"),
  exportHarBtn: $("exportHarBtn"),
  exportJsonBtn: $("exportJsonBtn"),
  error: $("error"),
  reqBody: $("reqBody"),
  empty: $("empty"),
};

let tabId = null; // active tab we're viewing
let entries = [];
let meta = null;
let attached = false;
let renderTimer = null;
let autoAttachDone = false; // capture auto-starts ONCE, for the tab open at panel launch

init();

async function init() {
  await trackActiveTab();
  wireStorage();
  wireButtons();
}

// ---------------------------------------------------------------- tab tracking

async function trackActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab) await setTab(tab);

  chrome.tabs.onActivated.addListener(async ({ tabId: id }) => {
    await setTab(await getTab(id));
  });
  chrome.windows.onFocusChanged.addListener(async (windowId) => {
    if (windowId === chrome.windows.WINDOW_ID_NONE) return;
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab) await setTab(tab);
  });
  chrome.tabs.onUpdated.addListener(async (id, change) => {
    if (id === tabId && (change.title || change.favIconUrl || change.url)) {
      await setTab(await getTab(id));
    }
  });
}

async function getTab(id) {
  try { return await chrome.tabs.get(id); } catch { return null; }
}

async function setTab(tab) {
  if (!tab) return;
  const changed = tab.id !== tabId;
  tabId = tab.id;
  els.tabTitle.textContent = tab.title || tab.url || `tab ${tab.id}`;
  els.tabTitle.title = tab.url || "";
  if (tab.favIconUrl) els.favicon.src = tab.favIconUrl;
  else els.favicon.removeAttribute("src");
  if (changed) {
    await reloadEntries();
    closeDetail();
  }
  await refreshState();
  await maybeAutoAttach(tab);
}

async function refreshState() {
  const { result } = await send({ cmd: "getState", tabId });
  attached = !!(result?.state?.tabs?.[String(tabId)]?.attached);
  meta = result?.meta || null;
  renderStatus();
}

// Capture auto-starts once — for the tab that was active when the panel
// opened. Other tabs stay Idle until the user presses Start on that tab
// (each tab is attached individually; capture data never crosses tabs).
async function maybeAutoAttach(tab) {
  if (!tab || attached) return;
  if (autoAttachDone) return;
  autoAttachDone = true;
  if (!/^https?:/i.test(tab.url || "")) return; // chrome:// etc. can't attach
  await send({ cmd: "attach", tabId: tab.id, auto: true });
  await reloadEntries();
  await refreshState();
}

// ---------------------------------------------------------------- data

async function reloadEntries() {
  const { result } = await send({ cmd: "getEntries", tabId });
  entries = result?.entries || [];
  scheduleRender();
}

function wireStorage() {
  let pending = false;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    const tid = String(tabId);
    const relevant = Object.keys(changes).some((k) => {
      if (k === "state") return true;
      if (k === `meta:${tid}`) return true;
      return k.startsWith(`e:${tid}:`) || k === `idx:${tid}`;
    });
    if (!relevant || pending) return;
    pending = true;
    setTimeout(async () => {
      pending = false;
      await reloadEntries();
      await refreshState();
    }, 100);
  });
}

// ---------------------------------------------------------------- render

function scheduleRender() {
  if (renderTimer) return;
  renderTimer = setTimeout(() => {
    renderTimer = null;
    renderRows();
  }, 100);
}

function renderRows() {
  updateFilterOptions();
  const matches = buildMatcher();
  const rows = matches ? entries.filter(matches) : entries;
  els.empty.style.display = entries.length ? "none" : "block";

  const frag = document.createDocumentFragment();
  for (const e of rows) {
    frag.appendChild(rowEl(e));
  }
  els.reqBody.replaceChildren(frag);
}

// Dropdowns always show the standard lists; anything else seen in captured
// data (e.g. a custom method or resource type) gets merged in as it appears.
const METHODS = ["CONNECT", "DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"];
const TYPES = [
  "Document", "Stylesheet", "Script", "Image", "Media", "Font",
  "XHR", "Fetch", "EventSource", "WebSocket", "Manifest", "Preflight", "Other",
];

// Populate method/type dropdowns from captured data. Selection survives
// Clear/append — an option that's no longer in the data stays selectable.
function updateFilterOptions() {
  fillSelect(els.methodFilter, uniq([...METHODS, ...entries.map((e) => e.method)]));
  fillSelect(els.typeFilter, uniq([...TYPES, ...entries.map((e) => e.type)]));
}

function uniq(arr) {
  return [...new Set(arr)].sort();
}

function fillSelect(sel, values) {
  const current = sel.value;
  const existing = [...sel.options].filter((o) => o.value !== "").map((o) => o.value);
  const missing = values.filter((v) => !existing.includes(v));
  if (existing.length === values.length && missing.length === 0) return; // unchanged
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = sel.dataset.placeholder || "All";
  const opts = [...sel.options]; // keep existing (incl. stale selection)
  for (const v of missing) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = v;
    opts.push(o);
  }
  // Re-sort data options (placeholder + stale selections first is fine).
  sel.replaceChildren(placeholder, ...opts.filter((o) => o.value !== ""));
  sel.value = current; // never reset by Clear
}

function buildMatcher() {
  const text = parseTextFilter(els.filter.value.trim());
  const method = els.methodFilter.value;
  const type = els.typeFilter.value;
  const status = els.statusFilter.value;
  if (!text && !method && !type && !status) return null;

  return (e) => {
    if (method && e.method !== method) return false;
    if (type && e.type !== type) return false;
    if (status && !statusMatches(e, status)) return false;
    if (text && !text(e)) return false;
    return true;
  };
}

function statusMatches(e, status) {
  if (status === "failed") return e.error != null || (!e.status && e.tsFinished > 0);
  return Math.floor((e.status || 0) / 100) === Number(status[0]);
}

function parseTextFilter(raw) {
  if (!raw) return null;
  const m = raw.match(/^\/(.*)\/([imsu]*)$/);
  try {
    if (m) {
      const re = new RegExp(m[1], m[2]);
      return (e) => re.test(e.url) || re.test(e.method) || re.test(e.type) || re.test(String(e.status));
    }
    const lower = raw.toLowerCase();
    return (e) =>
      e.url.toLowerCase().includes(lower) ||
      e.method.toLowerCase().includes(lower) ||
      e.type.toLowerCase().includes(lower) ||
      String(e.status).includes(lower);
  } catch {
    return null; // invalid regex - ignore text filter
  }
}

function rowEl(e) {
  const tr = document.createElement("tr");
  tr.dataset.seq = e.seq;
  let origin = "", path = e.url;
  try {
    const u = new URL(e.url);
    if (u.origin && u.origin !== "null") {
      origin = u.origin;
      path = e.url.slice(u.origin.length) || "/";
    }
  } catch { /* opaque URL - show verbatim in path column */ }
  const cells = [
    [e.seq, "col-seq"],
    [e.method, "col-method method"],
    [e.status || (e.error ? "✕" : "…"), `col-status status-code ${statusClass(e.status)}`],
    [e.type, "col-type"],
    [origin, "col-base"],
    [path, "col-url"],
    [e.content?.size != null ? fmtBytes(e.content.size) : "—", "col-size"],
    [e.time != null ? fmtMs(e.time) : "—", "col-time"],
  ];
  for (const [text, cls] of cells) {
    const td = document.createElement("td");
    td.className = cls;
    td.textContent = text;
    if (cls.includes("col-base")) td.title = origin;
    if (cls.includes("col-url")) td.title = e.url;
    tr.appendChild(td);
  }
  tr.addEventListener("click", () => {
    els.reqBody.querySelectorAll("tr.selected").forEach((r) => r.classList.remove("selected"));
    tr.classList.add("selected");
    showDetail(e);
  });
  return tr;
}

function renderStatus() {
  const line = els.statusLine;
  line.className = "status";
  if (attached) {
    line.classList.add("capturing");
    els.statusText.textContent = `Capturing (${entries.length})`;
    els.toggleBtn.textContent = "Stop capture";
  } else {
    els.statusText.textContent = "Idle";
    els.toggleBtn.textContent = "Start capture";
  }
}

// ---------------------------------------------------------------- actions

function wireButtons() {
  els.toggleBtn.addEventListener("click", async () => {
    hideError();
    try {
      if (attached) {
        await send({ cmd: "detach", tabId });
      } else {
        // Manual click overrides a previous user-cancel (declined flag).
        await send({ cmd: "attach", tabId, force: true });
      }
    } catch (e) {
      showError(String(e.message || e));
    }
    await reloadEntries();
    await refreshState();
  });

  els.clearBtn.addEventListener("click", async () => {
    await send({ cmd: "clear", tabId });
    closeDetail();
    await reloadEntries();
    await refreshState();
  });

  els.filter.addEventListener("input", scheduleRender);
  els.methodFilter.addEventListener("change", scheduleRender);
  els.typeFilter.addEventListener("change", scheduleRender);
  els.statusFilter.addEventListener("change", scheduleRender);

  els.exportHarBtn.addEventListener("click", () => void exportData("har"));
  els.exportJsonBtn.addEventListener("click", () => void exportData("json"));
}

async function exportData(kind) {
  const { result, error } = await send({ cmd: kind === "har" ? "buildHar" : "buildJson", tabId });
  if (error) return showError(error);
  const text = JSON.stringify(kind === "har" ? result.har : result.json, null, 2);
  const blob = new Blob([text], { type: kind === "har" ? "application/json" : "application/json" });
  const host = (meta?.host || "capture").replace(/[^\w.-]+/g, "_");
  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
  downloadBlob(blob, `capture-${host}-${stamp}.${kind}`);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  chrome.downloads.download({ url, filename, saveAs: true }, () => {
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });
}

function showError(msg) {
  els.error.textContent = msg;
  els.error.classList.remove("hidden");
  els.statusLine.className = "status error";
  els.statusText.textContent = "Error";
}

function hideError() {
  els.error.classList.add("hidden");
}

// Detail pane refreshes when a body lands for the selected row.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  for (const key of Object.keys(changes)) {
    const m = key.match(/^e:(\d+):(\d+)$/);
    if (m && Number(m[1]) === tabId) void refreshDetail(Number(m[2]));
  }
});

// ---------------------------------------------------------------- messaging

function send(msg) {
  return chrome.runtime.sendMessage(msg).catch((e) => ({ ok: false, error: String(e?.message || e) }));
}
