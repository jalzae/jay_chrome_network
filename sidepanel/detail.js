// Detail pane: Headers | Request | Response.
// Request/Response have sub-views: Raw | Pretty | Table (key-value).
// Everything copyable: header name/value separately, body raw/pretty,
// table cells individually. Copy as fetch / cURL on the Headers tab.

import { mergeRequestHeaders, mergeResponseHeaders } from "../background/cdp.js";
import { prettyJson, base64ToText, toDataUrl, fmtBytes, fmtMs } from "./format.js";

const bodyEl = document.getElementById("detailBody");
const methodEl = document.getElementById("detailMethod");
const urlEl = document.getElementById("detailUrl");
const summaryEl = document.getElementById("detailSummary");
let currentEntry = null;
let currentTab = "headers";
const subView = { request: "raw", response: "raw" }; // remembered across entries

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
  const { entry } = await chrome.runtime.sendMessage({ cmd: "getEntry", tabId: currentEntry.tabId, seq });
  if (entry) {
    currentEntry = entry;
    render();
  }
}

// ---------------------------------------------------------------- head

function renderHead() {
  const e = currentEntry;
  methodEl.textContent = e.method;
  urlEl.textContent = e.url;
  urlEl.title = e.url;
  summaryEl.textContent =
    [
      e.status ? `${e.status} ${e.statusText}` : e.error ? e.error.errorText : "pending",
      e.content?.size != null ? fmtBytes(e.content.size) : null,
      e.time != null ? fmtMs(e.time) : null,
      e.protocol || e.httpVersion,
      e.remoteIPAddress,
      e.fromDiskCache ? "disk cache" : null,
    ]
      .filter(Boolean)
      .join(" · ");
  summaryEl.title = summaryEl.textContent;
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

// ---------------------------------------------------------------- copy core

async function copyText(text) {
  await navigator.clipboard.writeText(text);
}

function copyBtn(getText, title) {
  const btn = document.createElement("button");
  btn.className = "copy-btn";
  btn.title = title || "Copy";
  btn.innerHTML = COPY_SVG;
  btn.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    const text = getText();
    if (text == null) return;
    try {
      await copyText(text);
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
      await copyText(text);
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

function actionBtn(label, onClick, title) {
  const btn = document.createElement("button");
  btn.textContent = label;
  btn.title = title || label;
  btn.addEventListener("click", onClick);
  return btn;
}

function flashLabel(btn, label) {
  const orig = btn.textContent;
  btn.textContent = label;
  setTimeout(() => { btn.textContent = orig; }, 800);
}

function spacer() {
  const s = document.createElement("span");
  s.className = "spacer";
  return s;
}

function muted(text) {
  const d = document.createElement("div");
  d.className = "muted";
  d.textContent = text;
  return d;
}

// ---------------------------------------------------------------- table builder (headers + json key-value)

// rows: [key, value]; copies: null | "separate" (key+value buttons) | "value"
function kvTable(title, rows, copies = "value") {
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
    tdV.append(text);
    if (copies === "separate") {
      tdV.append(copyBtn(() => k, `Copy name: ${k}`), copyBtn(() => v, `Copy value of ${k}`));
    } else {
      tdV.append(copyBtn(() => v, `Copy ${k}`));
    }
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

  const actions = document.createElement("div");
  actions.className = "action-row";
  actions.appendChild(fetchBtn(e));
  actions.appendChild(curlBtn(e));

  bodyEl.replaceChildren(
    actions,
    kvTable("General", general),
    kvTable("Response Headers", mergeResponseHeaders(e).map((h) => [h.name, h.value]), "separate"),
    kvTable("Request Headers", mergeRequestHeaders(e).map((h) => [h.name, h.value]), "separate"),
  );
}

// ---------------------------------------------------------------- request / response body panes

function renderRequestBody() {
  const e = currentEntry;
  const pd = e.postData;
  if (!pd || !pd.text) {
    bodyEl.replaceChildren(muted("No request body (or body not available)."));
    return;
  }
  renderBodyPane("request", pd.text, pd.mimeType, []);
}

function renderResponseBody() {
  const e = currentEntry;
  const c = e.content;

  if (e.error) return bodyEl.replaceChildren(muted(`Request failed: ${e.error.errorText}`));
  if (!c) return bodyEl.replaceChildren(muted("Body pending…"));
  if (c.bodySkipped) {
    const wrap = muted(`Body skipped: ${c.reason}${c.mimeType ? ` (${c.mimeType})` : ""}`);
    const actions = document.createElement("div");
    actions.className = "action-row";
    actions.appendChild(saveBtn(e));
    return bodyEl.replaceChildren(actions, wrap);
  }
  if (!c.text) return bodyEl.replaceChildren(muted("Empty body."));

  const mime = c.mimeType || "";
  if (c.encoding === "base64" && mime.startsWith("image/")) {
    const img = document.createElement("img");
    img.className = "preview";
    img.src = toDataUrl(mime, c.text);
    img.alt = "preview";
    const actions = document.createElement("div");
    actions.className = "action-row";
    const info = document.createElement("span");
    info.className = "muted";
    info.textContent = `${mime}, ${fmtBytes(c.size)} `;
    actions.append(info, spacer(), copyBtn(() => img.src, "Copy data URL"), saveBtn(e));
    return bodyEl.replaceChildren(img, actions);
  }

  const text = c.encoding === "base64" ? base64ToText(c.text) ?? "(binary)" : c.text;
  renderBodyPane("response", text, mime, [saveBtn(e)]);
}

// Raw | Pretty | Table sub-views for request/response bodies.
function renderBodyPane(pane, rawText, mime, extraActions) {
  const parsed = tryParseJson(rawText);
  const pretty = parsed != null ? JSON.stringify(parsed, null, 2) : null;
  const hasJson = pretty != null;
  if (!hasJson && subView[pane] === "table") subView[pane] = "raw";
  const view = subView[pane];

  // sub-tab bar
  const bar = document.createElement("div");
  bar.className = "subtabs";
  for (const name of ["raw", "pretty", "table"]) {
    if (name !== "raw" && !hasJson) continue; // no JSON -> only Raw
    const b = document.createElement("button");
    b.textContent = name === "pretty" ? "Pretty" : name === "table" ? "Table" : "Raw";
    b.classList.toggle("active", view === name);
    b.addEventListener("click", () => {
      subView[pane] = name;
      render();
    });
    bar.appendChild(b);
  }

  // info + actions
  const actions = document.createElement("div");
  actions.className = "action-row";
  const info = document.createElement("span");
  info.className = "muted";
  info.textContent = mime || "text/plain";
  actions.append(info, spacer());
  actions.append(
    actionBtn("Copy raw", async (ev) => {
      const btn = ev.currentTarget;
      try { await copyText(rawText); flashLabel(btn, "Copied ✓"); } catch { btn.title = "Copy failed"; }
    }, "Copy original body text"),
  );
  if (hasJson) {
    actions.append(
      actionBtn("Copy pretty", async (ev) => {
        const btn = ev.currentTarget;
        try { await copyText(pretty); flashLabel(btn, "Copied ✓"); } catch { btn.title = "Copy failed"; }
      }, "Copy pretty-printed JSON"),
    );
  }
  for (const b of extraActions) actions.appendChild(b);

  const pre = document.createElement("pre");
  pre.className = "body";

  if (view === "table" && hasJson) {
    const rows = jsonRows(parsed);
    const wrap = document.createElement("div");
    wrap.appendChild(kvTable(rows.length ? "Key / Value" : "", rows, "separate"));
    bodyEl.replaceChildren(bar, actions, wrap);
  } else {
    pre.textContent = view === "pretty" && hasJson ? pretty : rawText;
    bodyEl.replaceChildren(bar, actions, pre);
  }
}

// ---------------------------------------------------------------- JSON table rows

function tryParseJson(text) {
  const t = String(text).trimStart();
  if (!t.startsWith("{") && !t.startsWith("[")) return null;
  try {
    const v = JSON.parse(t);
    return v !== null && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

function jsonRows(parsed) {
  const cell = (v) => (v !== null && typeof v === "object" ? JSON.stringify(v, null, 2) : String(v));
  if (Array.isArray(parsed)) return parsed.map((v, i) => [String(i), cell(v)]);
  return Object.entries(parsed).map(([k, v]) => [k, cell(v)]);
}

// ---------------------------------------------------------------- copy as fetch / cURL

function fetchBtn(e) {
  return actionBtn("Copy as fetch", async (ev) => {
    try { await copyText(buildFetchCode(e)); flashLabel(ev.currentTarget, "Copied ✓"); } catch { ev.currentTarget.title = "Copy failed"; }
  }, "Copy a fetch() snippet replaying this request");
}

function curlBtn(e) {
  return actionBtn("Copy as cURL", async (ev) => {
    try { await copyText(buildCurlCode(e)); flashLabel(ev.currentTarget, "Copied ✓"); } catch { ev.currentTarget.title = "Copy failed"; }
  }, "Copy a cURL command replaying this request");
}

function buildFetchCode(e) {
  const headers = {};
  for (const h of mergeRequestHeaders(e)) headers[h.name] = h.value;
  const opts = {
    headers,
    referrer: "client",
    referrerPolicy: "strict-origin-when-cross-origin",
    body: e.postData?.text || null,
    method: e.method,
    mode: "cors",
  };
  return `fetch(${JSON.stringify(e.url)}, ${JSON.stringify(opts, null, 2)});`;
}

function buildCurlCode(e) {
  const parts = [`curl ${shellQuote(e.url)}`];
  if (e.method !== "GET") parts.push(`-X ${e.method}`);
  for (const h of mergeRequestHeaders(e)) parts.push(`-H ${shellQuote(`${h.name}: ${h.value}`)}`);
  if (e.postData?.text) parts.push(`--data-raw ${shellQuote(e.postData.text)}`);
  return parts.join(" \\\n  ");
}

function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

// ---------------------------------------------------------------- save body

function saveBtn(entry) {
  return actionBtn("Save…", () => void saveBody(entry), "Save body to file");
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
