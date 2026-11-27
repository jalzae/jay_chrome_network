// HAR 1.2 + JSON export builders.

import { mergeRequestHeaders, mergeResponseHeaders, getAssociatedCookies } from "./cdp.js";

export function buildHar(entries, tabMeta) {
  const sorted = [...entries].sort((a, b) => (a.startedDateTime || "").localeCompare(b.startedDateTime || ""));
  const started = sorted.length ? sorted[0].startedDateTime : new Date(0).toISOString();

  return {
    log: {
      version: "1.2",
      creator: { name: "Network Capture Extension", version: chrome.runtime.getManifest().version },
      browser: { name: "Chrome", version: (navigator.userAgent.match(/Chrome\/([\d.]+)/) || [])[1] || "" },
      pages: [
        {
          startedDateTime: started,
          id: "page_1",
          title: tabMeta?.title || tabMeta?.host || "capture",
          pageTimings: { onContentLoad: -1, onLoad: -1 },
        },
      ],
      entries: sorted.map((e) => harEntry(e)),
    },
  };
}

export function buildJsonExport(entries, tabMeta) {
  return {
    capturedAt: new Date().toISOString(),
    tab: tabMeta || null,
    entries,
  };
}

function harEntry(e) {
  const reqHeaders = mergeRequestHeaders(e);
  const resHeaders = mergeResponseHeaders(e);
  const requestHeadersSize = headersSize(reqHeaders);
  const responseHeadersSize = headersSize(resHeaders);
  const postText = e.postData?.text ?? "";
  const bodySize = e.method === "GET" || e.method === "HEAD" ? 0 : byteLength(postText);
  const contentSize = e.content?.size ?? e.encodedDataLength ?? 0;

  const wait = e.tsResponseReceived ? (e.tsResponseReceived - e.tsStart) * 1000 : 0;
  const receive = e.tsFinished && e.tsResponseReceived ? (e.tsFinished - e.tsResponseReceived) * 1000 : 0;

  return {
    pageref: "page_1",
    startedDateTime: e.startedDateTime,
    time: round(e.time || 0),
    request: {
      method: e.method,
      url: e.url,
      httpVersion: e.httpVersion || "http/1.1",
      headers: reqHeaders,
      queryString: e.queryString || [],
      cookies: harRequestCookies(e),
      headersSize: requestHeadersSize,
      bodySize,
      postData: postText
        ? { mimeType: e.postData.mimeType || "application/octet-stream", text: postText }
        : undefined,
    },
    response: {
      status: e.status || 0,
      statusText: e.statusText || (e.error ? e.error.errorText : ""),
      httpVersion: e.httpVersion || "http/1.1",
      headers: resHeaders,
      cookies: harResponseCookies(resHeaders),
      content: {
        size: contentSize,
        mimeType: e.content?.mimeType || e.mimeType || "",
        text: e.content?.bodySkipped ? "" : e.content?.text ?? "",
        ...(e.content?.encoding === "base64" ? { encoding: "base64" } : {}),
      },
      redirectURL: redirectUrl(resHeaders, e.status),
      headersSize: responseHeadersSize,
      bodySize: contentSize,
    },
    cache: {},
    timings: {
      blocked: -1,
      dns: -1,
      connect: -1,
      ssl: -1,
      send: 0,
      wait: round(wait),
      receive: round(receive),
    },
    _resourceType: e.type,
    _transferSize: e.encodedDataLength,
    _fromCache: e.fromCache || undefined,
    _error: e.error?.errorText || undefined,
  };
}

function harRequestCookies(e) {
  return getAssociatedCookies(e)
    .filter((c) => !c.blockedReasons || c.blockedReasons.length === 0)
    .map((c) => ({
      name: c.cookie.name,
      value: c.cookie.value,
      path: c.cookie.path || "",
      domain: c.cookie.domain || "",
      expires: c.cookie.expires ? new Date(c.cookie.expires * 1000).toISOString() : "",
      httpOnly: !!c.cookie.httpOnly,
      secure: !!c.cookie.secure,
      sameSite: c.cookie.sameSite || "",
    }));
}

function harResponseCookies(headers) {
  return headers
    .filter((h) => h.name.toLowerCase() === "set-cookie")
    .map((h) => parseSetCookie(h.value));
}

// Minimal Set-Cookie parser - enough for HAR display.
export function parseSetCookie(raw) {
  const parts = raw.split(";");
  const [nv] = parts;
  const eq = nv.indexOf("=");
  const cookie = {
    name: eq === -1 ? nv.trim() : nv.slice(0, eq).trim(),
    value: eq === -1 ? "" : nv.slice(eq + 1).trim(),
    path: "",
    domain: "",
    expires: "",
    httpOnly: false,
    secure: false,
    sameSite: "",
  };
  for (const attr of parts.slice(1)) {
    const [k, v = ""] = attr.split("=");
    const key = k.trim().toLowerCase();
    const val = v.trim();
    if (key === "path") cookie.path = val;
    else if (key === "domain") cookie.domain = val;
    else if (key === "expires") cookie.expires = safeDate(val);
    else if (key === "httponly") cookie.httpOnly = true;
    else if (key === "secure") cookie.secure = true;
    else if (key === "samesite") cookie.sameSite = val;
  }
  return cookie;
}

function redirectUrl(headers, status) {
  if (status >= 300 && status < 400) {
    const loc = headers.find((h) => h.name.toLowerCase() === "location");
    if (loc) return loc.value;
  }
  return "";
}

function headersSize(headers) {
  // RFC 7230 estimate: "name: value\r\n" per header + trailing CRLF.
  return headers.reduce((sum, h) => sum + h.name.length + h.value.length + 4, 0) + 2;
}

function byteLength(str) {
  return new TextEncoder().encode(str).length;
}

function round(n) {
  return Math.round(n * 100) / 100;
}

function safeDate(s) {
  const t = Date.parse(s);
  return Number.isNaN(t) ? "" : new Date(t).toISOString();
}
