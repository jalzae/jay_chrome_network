// Detail pane: Headers | Request | Response.
// Reuses the SW's lazy header-merge functions (pure, no side effects).

import { mergeRequestHeaders, mergeResponseHeaders } from "../background/cdp.js";
import { prettyJson, base64ToText, toDataUrl, fmtBytes } from "./format.js";

const bodyEl = document.getElementById("detailBody");
let currentEntry = null;
let currentTab = "headers";

export function show(entry) {
  currentEntry = entry;
  currentTab = "headers";
  setActiveTab("headers");
  render();
  document.getElementById("detail").classList.remove("hidden");
}

export function close() {
  currentEntry = null;
  document.getElementById("detail").classList.add("hidden");
}

export function isOpen() {
  return !!currentEntry;
}

export async function refresh(seq) {
  if (!currentEntry || currentEntry.seq !== seq) return;
  // Re-pull the stored entry (body may have been filled in after row appeared).
  const { entry } = await chrome.runtime.sendMessage({ cmd: "getEntry", tabId: currentEntry.tabId, seq });
  if (entry) {
    currentEntry = entry;
    render();
  }
}

function setActiveTab(name) {
  for (const btn of document.querySelectorAll("#detailTabs button")) {
    btn.classList.toggle("active", btn.dataset.tab === name);
  }
}

function render() {
  document.getElementById("detailTitle").textContent = `${currentEntry.method} ${currentEntry.url}`;
  switch (currentTab) {
    case "headers": renderHeaders(); break;
    case "request": renderRequestBody(); break;
    case "response": renderResponseBody(); break;
  }
}

// ---------------------------------------------------------------- headers

function kv(title, rows) {
  if (!rows.length) return "";
  const trs = rows
    .map(([k, v]) => `<tr><td class="h">${esc(k)}</td><td>${esc(v)}</td></tr>`)
    .join("");
  return `<div class="kv"><h3>${esc(title)}</h3><table>${trs}</table></div>`;
}

function renderHeaders() {
  const e = currentEntry;
  const general = [
    ["Request URL", e.url],
    ["Request Method", e.method],
    ["Status Code", e.status ? `${e.status} ${e.statusText}` : e.error ? e.error.errorText : "pending"],
    ["Remote Address", e.remoteIPAddress || "—"],
    ["Protocol", e.protocol || e.httpVersion || "—"],
  ];
  if (e.fromDiskCache) general.push(["Loaded From", "disk cache"]);
  if (e.fromServiceWorker) general.push(["Loaded From", "service worker"]);

  const reqHeaders = mergeRequestHeaders(e).map((h) => [h.name, h.value]);
  const resHeaders = mergeResponseHeaders(e).map((h) => [h.name, h.value]);

  bodyEl.innerHTML =
    kv("General", general) +
    kv("Response Headers", resHeaders) +
    kv("Request Headers", reqHeaders);
}

// ---------------------------------------------------------------- request body

function renderRequestBody() {
  const e = currentEntry;
  const pd = e.postData;
  if (!pd || !pd.text) {
    bodyEl.innerHTML = `<div class="muted">No request body (or body not available).</div>`;
    return;
  }
  const pretty = looksJson(pd.mimeType, pd.text) && prettyJson(pd.text);
  bodyEl.innerHTML =
    `<div class="kv"><h3>Body ${pd.mimeType ? `(${esc(pd.mimeType)})` : ""}</h3></div>` +
    `<pre class="body">${esc(pretty || pd.text)}</pre>`;
}

// ---------------------------------------------------------------- response body

function renderResponseBody() {
  const e = currentEntry;
  const c = e.content;

  if (e.error) {
    bodyEl.innerHTML = `<div class="muted">Request failed: ${esc(e.error.errorText)}</div>`;
    return;
  }
  if (!c) {
    bodyEl.innerHTML = `<div class="muted">Body pending…</div>`;
    return;
  }
  if (c.bodySkipped) {
    bodyEl.innerHTML =
      `<div class="muted">Body skipped: ${esc(c.reason)}</div>` +
      (c.mimeType ? `<div class="muted">Content-Type: ${esc(c.mimeType)}</div>` : "");
    return;
  }
  if (!c.text) {
    bodyEl.innerHTML = `<div class="muted">Empty body.</div>`;
    return;
  }

  const mime = c.mimeType || "";
  if (c.encoding === "base64" && mime.startsWith("image/")) {
    bodyEl.innerHTML =
      `<div><img class="preview" src="${toDataUrl(mime, c.text)}" alt="preview" /></div>` +
      `<div class="muted" style="margin-top:6px">${esc(mime)}, ${fmtBytes(c.size)} <button id="saveBody">Save…</button></div>`;
  } else {
    const text = c.encoding === "base64" ? base64ToText(c.text) ?? "(binary)" : c.text;
    const pretty = looksJson(mime, text) && prettyJson(text);
    bodyEl.innerHTML =
      `<pre class="body">${esc(pretty || text)}</pre>` +
      `<div class="muted" style="margin-top:6px">${esc(mime || "text/plain")}, ${fmtBytes(c.size)} <button id="saveBody">Save…</button></div>`;
  }

  document.getElementById("saveBody").addEventListener("click", () => void saveBody(e));
}

async function saveBody(entry) {
  const c = entry.content;
  const ext = guessExt(c.mimeType);
  const blob =
    c.encoding === "base64"
      ? await (await fetch(`data:${c.mimeType || "application/octet-stream"};base64,${c.text}`)).blob()
      : new Blob([c.text], { type: c.mimeType || "text/plain" });
  downloadBlob(blob, `body-${entry.seq}${ext}`);
}

// ---------------------------------------------------------------- helpers

function looksJson(mime, text) {
  if (mime && mime.includes("json")) return true;
  const t = text.trimStart();
  return t.startsWith("{") || t.startsWith("[");
}

function guessExt(mime) {
  const map = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/svg+xml": ".svg", "application/json": ".json", "text/html": ".html", "text/css": ".css", "application/pdf": ".pdf" };
  return map[mime] || "";
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  chrome.downloads.download({ url, filename, saveAs: true }, () => {
    // Revoke later; revoke immediately can kill the download in some builds.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

// ---------------------------------------------------------------- tab wiring

for (const btn of document.querySelectorAll("#detailTabs button")) {
  btn.addEventListener("click", () => {
    currentTab = btn.dataset.tab;
    setActiveTab(currentTab);
    render();
  });
}

document.getElementById("closeDetail").addEventListener("click", close);
