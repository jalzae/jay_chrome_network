// CDP (chrome.debugger) capture: attach/detach, Network domain events,
// lazy header merge, eager body fetch.

import { CDP_VERSION, NETWORK_ENABLE_OPTS, MAX_BODY_BYTES, BODY_RETRY_DELAY_MS, SKIP_BODY_MIME } from "./constants.js";
import { appendEntry, updateEntry, setTabState, clearTabState, getSettings, getState } from "./store.js";

// tabId -> Map<requestId, entry>  (in-flight only; lost if SW dies mid-request)
const inflight = new Map();
const attached = new Set();

// ---------------------------------------------------------------- lifecycle

export async function attachAndEnable(tabId) {
  await chrome.debugger.attach({ tabId }, CDP_VERSION);
  attached.add(tabId);
  try {
    await chrome.debugger.sendCommand({ tabId }, "Network.enable", NETWORK_ENABLE_OPTS);
  } catch (e) {
    // Attach worked but enable failed - leave a clean state.
    try { await chrome.debugger.detach({ tabId }); } catch { /* already gone */ }
    attached.delete(tabId);
    throw e;
  }
  await setTabState(tabId, { attached: true, attachedAt: Date.now() });
  setBadge(tabId, "REC");
}

export async function detachAndDisable(tabId) {
  try { await chrome.debugger.sendCommand({ tabId }, "Network.disable"); } catch { /* may be gone */ }
  try { await chrome.debugger.detach({ tabId }); } catch { /* already detached */ }
  attached.delete(tabId);
  inflight.delete(tabId);
  await clearTabState(tabId);
  setBadge(tabId, "");
}

// Called from onDetach (user cancel / target closed) - authoritative.
export async function handleDetached(tabId, reason) {
  attached.delete(tabId);
  inflight.delete(tabId);
  await clearTabState(tabId);
  // Remember explicit cancel so auto-attach doesn't fight the user.
  if (reason === "canceled_by_user") {
    await setTabState(tabId, { declined: true });
  }
  setBadge(tabId, "");
}

export function isAttached(tabId) {
  return attached.has(tabId);
}

// After SW restart / browser restart: debugger sessions don't survive.
export async function reconcileAfterRestart() {
  const state = await getState();
  const stale = Object.keys(state.tabs).map(Number);
  for (const tabId of stale) {
    await clearTabState(tabId);
    setBadge(tabId, "");
  }
  attached.clear();
  inflight.clear();
}

// ---------------------------------------------------------------- events

export function handleDebuggerEvent(source, method, params) {
  const tabId = source.tabId;
  if (!inflight.has(tabId)) inflight.set(tabId, new Map());
  const map = inflight.get(tabId);

  switch (method) {
    case "Network.requestWillBeSent":
      onRequestWillBeSent(tabId, map, params);
      break;
    case "Network.requestWillBeSentExtraInfo":
      onRequestExtraInfo(map, params);
      break;
    case "Network.responseReceived":
      onResponseReceived(map, params);
      break;
    case "Network.responseReceivedExtraInfo":
      onResponseExtraInfo(map, params);
      break;
    case "Network.requestServedFromCache":
      onRequestServedFromCache(map, params);
      break;
    case "Network.loadingFinished":
      onLoadingFinished(tabId, map, params);
      break;
    case "Network.loadingFailed":
      onLoadingFailed(tabId, map, params);
      break;
    default:
      break; // webSocket*, authRequired, etc. - out of scope
  }
}

// ---------------------------------------------------------------- handlers

function onRequestWillBeSent(tabId, map, p) {
  const { requestId, request, timestamp, wallTime, type, redirectResponse } = p;

  // Redirect: same requestId reused. Finalize previous hop as its own entry.
  if (redirectResponse && map.has(requestId)) {
    const prev = map.get(requestId);
    finalizeWithResponse(prev, redirectResponse, timestamp);
    finalizeEntry(tabId, prev); // async, not awaited - keeps event loop snappy
    map.delete(requestId);
  }

  const entry = {
    id: requestId,
    startedDateTime: new Date(wallTime * 1000).toISOString(),
    tsStart: timestamp,
    method: request.method,
    url: request.url,
    type: type || "Other",
    reqMain: headersToPairs(request.headers),
    reqExtraEvents: [],
    resExtraEvents: [],
    queryString: [...new URL(request.url).searchParams.entries()].map(([name, value]) => ({ name, value })),
    postData: null,
    status: 0,
    statusText: "",
    httpVersion: "",
    resMain: null,
    resExtra: null,
    protocol: "",
    remoteIPAddress: "",
    fromDiskCache: false,
    fromServiceWorker: false,
    encodedDataLength: 0,
    tsResponseReceived: 0,
    tsFinished: 0,
    fromCache: false,
    content: null,
    error: null,
  };

  if (request.postData) {
    entry.postData = { mimeType: request.headers["Content-Type"] || "", text: request.postData };
  } else if (request.hasPostData) {
    // Fetch lazily - the body is usually available right away.
    chrome.debugger
      .sendCommand({ tabId }, "Network.getRequestPostData", { requestId })
      .then((res) => {
        // Still in-flight (no seq yet) - patch in-memory only.
        const cur = map.get(requestId);
        if (cur && res && res.postData != null) {
          cur.postData = { mimeType: request.headers["Content-Type"] || "", text: res.postData };
        }
      })
      .catch(() => {});
  }

  map.set(requestId, entry);
}

function onRequestExtraInfo(map, p) {
  const entry = map.get(p.requestId);
  if (!entry) return;
  entry.reqExtraEvents.push({ headers: headersToPairs(p.headers), associatedCookies: p.associatedCookies || [] });
}

function onResponseReceived(map, p) {
  const entry = map.get(p.requestId);
  if (!entry) return;
  const r = p.response;
  entry.status = r.status;
  entry.statusText = r.statusText;
  entry.httpVersion = r.protocol || r.httpVersion || "";
  entry.protocol = r.protocol || "";
  entry.remoteIPAddress = r.remoteIPAddress || "";
  entry.resMain = headersToPairs(r.headers);
  entry.mimeType = r.mimeType || "";
  entry.fromDiskCache = !!r.fromDiskCache;
  entry.fromServiceWorker = !!r.fromServiceWorker;
  entry.tsResponseReceived = p.timestamp;
}

function onResponseExtraInfo(map, p) {
  const entry = map.get(p.requestId);
  if (!entry) return;
  entry.resExtraEvents.push({ headers: headersToPairs(p.headers), statusCode: p.statusCode });
}

function onRequestServedFromCache(map, p) {
  const entry = map.get(p.requestId);
  if (entry) entry.fromCache = true;
}

function onLoadingFinished(tabId, map, p) {
  const entry = map.get(p.requestId);
  if (!entry) return;
  entry.encodedDataLength = p.encodedDataLength || 0;
  entry.tsFinished = p.timestamp;
  map.delete(p.requestId);
  finalizeEntry(tabId, entry);
}

function onLoadingFailed(tabId, map, p) {
  const entry = map.get(p.requestId);
  if (!entry) return;
  entry.error = { errorText: p.errorText, canceled: !!p.canceled };
  entry.tsFinished = p.timestamp;
  map.delete(p.requestId);
  finalizeEntry(tabId, entry);
}

// ---------------------------------------------------------------- finalize + body

async function finalizeEntry(tabId, entry) {
  entry.time = ((entry.tsFinished || entry.tsResponseReceived || entry.tsStart) - entry.tsStart) * 1000;
  const persisted = await appendEntry(tabId, entry);
  const settings = await getSettings();
  if (!settings.captureBodies || entry.error) return;
  void fetchBody(tabId, persisted, settings);
}

function finalizeWithResponse(entry, redirectResponse, timestamp) {
  // Previous hop of a redirect: response fields come from redirectResponse.
  entry.status = redirectResponse.status;
  entry.statusText = redirectResponse.statusText;
  entry.httpVersion = redirectResponse.protocol || "";
  entry.protocol = redirectResponse.protocol || "";
  entry.remoteIPAddress = redirectResponse.remoteIPAddress || "";
  entry.resMain = headersToPairs(redirectResponse.headers);
  entry.mimeType = redirectResponse.mimeType || "";
  entry.tsResponseReceived = timestamp;
  entry.tsFinished = timestamp;
  entry.redirected = true;
}

async function fetchBody(tabId, entry, settings, retried = false) {
  if (entry.encodedDataLength > Math.max(settings.maxBodyBytes, MAX_BODY_BYTES)) {
    await patchContent(tabId, entry.seq, { bodySkipped: true, reason: "too-large", mimeType: entry.mimeType || "" });
    return;
  }
  const mime = entry.mimeType || "";
  if (SKIP_BODY_MIME.some((prefix) => mime.startsWith(prefix)) && !mime.startsWith("image/")) {
    await patchContent(tabId, entry.seq, { bodySkipped: true, reason: "mime-skipped", mimeType: mime });
    return;
  }
  try {
    const res = await chrome.debugger.sendCommand({ tabId }, "Network.getResponseBody", { requestId: entry.id });
    const size = res.base64Encoded
      ? Math.floor((res.body.length * 3) / 4)
      : new TextEncoder().encode(res.body).length;
    await patchContent(tabId, entry.seq, {
      text: res.body,
      encoding: res.base64Encoded ? "base64" : "utf8",
      size,
      mimeType: mime,
    });
  } catch (e) {
    const msg = String(e?.message || e);
    const evicted = msg.includes("No resource with given identifier") || msg.includes("-32000");
    if (evicted && !retried) {
      setTimeout(() => void fetchBody(tabId, entry, settings, true), BODY_RETRY_DELAY_MS);
      return;
    }
    await patchContent(tabId, entry.seq, { bodySkipped: true, reason: msg, mimeType: mime });
  }
}

async function patchContent(tabId, seq, content) {
  await updateEntry(tabId, seq, { content });
}

// Bodies are fetched eagerly (the CDP buffer evicts fast); the retry in
// fetchBody covers the race where getResponseBody fires before the buffer
// has the resource. BODY_FETCH_CONCURRENCY kept in constants for a future
// throttle if page loads with hundreds of responses become a problem.

// ---------------------------------------------------------------- header merge (lazy)

export function headersToPairs(obj) {
  if (!obj) return [];
  return Object.entries(obj).map(([name, value]) => ({ name, value }));
}

function hasHeader(pairs, name) {
  const lower = name.toLowerCase();
  return pairs.some((h) => h.name.toLowerCase() === lower);
}

// Wire-accurate request headers: ExtraInfo first, main-event headers not
// already present appended. Last ExtraInfo event wins (redirects/304).
export function mergeRequestHeaders(entry) {
  const extra = entry.reqExtraEvents.length ? entry.reqExtraEvents[entry.reqExtraEvents.length - 1].headers : [];
  const merged = [...extra];
  for (const h of entry.reqMain || []) {
    if (!hasHeader(merged, h.name)) merged.push(h);
  }
  return merged;
}

export function mergeResponseHeaders(entry) {
  const extra = entry.resExtraEvents.length ? entry.resExtraEvents[entry.resExtraEvents.length - 1].headers : [];
  const merged = [...(extra.length ? extra : [])];
  for (const h of entry.resMain || []) {
    if (!hasHeader(merged, h.name)) merged.push(h);
  }
  return merged;
}

export function getAssociatedCookies(entry) {
  const last = entry.reqExtraEvents[entry.reqExtraEvents.length - 1];
  return last ? last.associatedCookies || [] : [];
}

// ---------------------------------------------------------------- badge

function setBadge(tabId, text) {
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
}
