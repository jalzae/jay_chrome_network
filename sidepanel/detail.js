// Detail pane: Headers | Request | Response. Every value copyable.
// Reuses the SW's lazy header-merge functions (pure, no side effects).

import { mergeRequestHeaders, mergeResponseHeaders } from "../background/cdp.js";
import { prettyJson, base64ToText, toDataUrl, fmtBytes } from "./format.js";

const bodyEl = document.getElementById("detailBody");
const methodEl = document.getElementById("detailMethod");
const urlEl = document.getElementById("detailUrl");
let currentEntry = null;
let currentTab = "headers";

const COPY_SVG =
  '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">' +
  '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.2"/>' +
  '<path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h1" fill="none" stroke="currentColor" stroke-width="1.2" opacity="0.55"/></svg>';

export function show(entry) {
  currentEntry = entry;
  currentTab = "headers";
  renderHead();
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

// ---------------------------------------------------------------- head (method + url, separate)

function renderHead() {
  methodEl.textContent = currentEntry.method;
  urlEl.textContent = currentEntry.url;
  urlEl.title = currentEntry.url;
  wireCopy(document.getElementById("copyMethodBtn"), () => currentEntry?.method);
  wireCopy(document.getElementById("copyUrlBtn"), () => currentEntry?.url);
}

// ---------------------------------------------------------------- tabs

function setActiveTab(name) {
  for (const btn of document.querySelectorAll("#detailTabs button")) {
    btn.classList.toggle("active", btn.dataset.tab === name);
  }
}

function render() {
  if (!currentEntry) return;
  switch (currentTab) {
    case "headers": renderHeaders(); break;
    case "request": renderRequestBody(); break;
    case "response": renderResponseBody(); break;
  }
}

// ---------------------------------------------------------------- copy helpers

function copyBtn(getText, title = "Copy") {
  const btn = document.createElement("button");
  btn.className = "copy-btn";
  btn.title = title;
  btn.innerHTML = COPY_SVG;
  btn.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    const text = getText();
    if (text == null) return;
    try {
      await navigator.clipboard.writeText(text);
      btn.classList.add("done");
      btn.innerHTML = "✓";
      setTimeout(() => {
        btn.classList.remove("done");
        btn.innerHTML = COPY_SVG;
      }, 800);
    } catch {
      btn.title = "Copy failed";
    }
  });
  return btn;
}

function wireCopy(btn, getText) {
  // onclick (not addEventListener) so repeated show() calls don't stack handlers.
  btn.onclick = async (ev) => {
    ev.stopPropagation();
    const text = getText();
    if (text == null) return;
    try {
      await navigator.clipboard.writeText(text);
      btn.classList.add("done");
      btn.innerHTML = "✓";
      setTimeout(() => {
        btn.classList.remove("done");
        btn.innerHTML = COPY_SVG;
      }, 800);
    } catch {
      btn.title = "Copy failed";
    }
  };
}

// ---------------------------------------------------------------- section builder

function kvSection(title, rows) {
  const div = document.createElement("div");
  div.className = "kv";
  const h = document.createElement("h3");
  h.textContent = title;
  div.appendChild(h);
  const table = document.createElement("table");
  for (const [k, v] of rows) {
    const tr = document.createElement("tr");
    const tdH = document.createElement("td");
    tdH.className = "h";
    tdH.textContent = k;
    const tdV = document.createElement("td");
    tdV.className = "v";
    const text = document.createElement("span");
    text.className = "v-text";
    text.textContent = v;
    text.title = v;
    tdV.append(text, copyBtn(() => v, `Copy ${k}`));
    tr.append(tdH, tdV);
    table.appendChild(tr);
  }
  div.appendChild(table);
  return div;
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

  bodyEl.replaceChildren(
    kvSection("General", general),
    kvSection("Response Headers", mergeResponseHeaders(e).map((h) => [h.name, h.value])),
    kvSection("Request Headers", mergeRequestHeaders(e).map((h) => [h.name, h.value])),
  );
}

// ---------------------------------------------------------------- request body

function renderRequestBody() {
  const e = currentEntry;
  const pd = e.postData;
  if (!pd || !pd.text) {
    bodyEl.replaceChildren(muted("No request body (or body not available)."));
    return;
  }
  const pretty = looksJson(pd.mimeType, pd.text) && prettyJson(pd.text);
  const shown = pretty || pd.text;

  const head = document.createElement("div");
  head.className = "kv";
  const h = document.createElement("h3");
  h.textContent = `Body${pd.mimeType ? ` (${pd.mimeType})` : ""}`;
  head.appendChild(h);
  head.appendChild(copyBtn(() => shown, "Copy body"));

  const pre = document.createElement("pre");
  pre.className = "body";
  pre.textContent = shown;
  bodyEl.replaceChildren(head, pre);
}

// ---------------------------------------------------------------- response body

function renderResponseBody() {
  const e = currentEntry;
  const c = e.content;

  if (e.error) return bodyEl.replaceChildren(muted(`Request failed: ${e.error.errorText}`));
  if (!c) return bodyEl.replaceChildren(muted("Body pending…"));
  if (c.bodySkipped) {
    const wrap = document.createElement("div");
    wrap.className = "muted";
    wrap.textContent = `Body skipped: ${c.reason}${c.mimeType ? ` (${c.mimeType})` : ""}`;
    return bodyEl.replaceChildren(wrap);
  }
  if (!c.text) return bodyEl.replaceChildren(muted("Empty body."));

  const mime = c.mimeType || "";
  if (c.encoding === "base64" && mime.startsWith("image/")) {
    const img = document.createElement("img");
    img.className = "preview";
    img.src = toDataUrl(mime, c.text);
    img.alt = "preview";
    const info = document.createElement("div");
    info.className = "muted";
    info.style.marginTop = "6px";
    info.textContent = `${mime}, ${fmtBytes(c.size)} `;
    info.appendChild(copyBtn(() => img.src, "Copy data URL"));
    info.appendChild(saveBtn(e));
    bodyEl.replaceChildren(img, info);
  } else {
    const text = c.encoding === "base64" ? base64ToText(c.text) ?? "(binary)" : c.text;
    const pretty = looksJson(mime, text) && prettyJson(text);
    const shown = pretty || text;
    const pre = document.createElement("pre");
    pre.className = "body";
    pre.textContent = shown;
    const info = document.createElement("div");
    info.className = "muted";
    info.style.marginTop = "6px";
    info.textContent = `${mime || "text/plain"}, ${fmtBytes(c.size)} `;
    info.appendChild(copyBtn(() => shown, "Copy body"));
    info.appendChild(saveBtn(e));
    bodyEl.replaceChildren(pre, info);
  }
}

function saveBtn(entry) {
  const btn = document.createElement("button");
  btn.textContent = "Save…";
  btn.addEventListener("click", () => void saveBody(entry));
  return btn;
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

function muted(text) {
  const d = document.createElement("div");
  d.className = "muted";
  d.textContent = text;
  return d;
}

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
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });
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
