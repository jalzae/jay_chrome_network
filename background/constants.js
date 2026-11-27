// Shared config for the capture pipeline.

export const MAX_ENTRIES_PER_TAB = 500; // ring buffer cap per tab
export const MAX_BODY_BYTES = 2 * 1024 * 1024; // skip bodies above this
export const BODY_FETCH_CONCURRENCY = 4;
export const BODY_RETRY_DELAY_MS = 250;
// Response bodies we never fetch (except images, which we do fetch for preview).
export const SKIP_BODY_MIME = ["video/", "audio/", "application/octet-stream"];

export const CMD = {
  ATTACH: "attach",
  DETACH: "detach",
  CLEAR: "clear",
  GET_STATE: "getState",
  GET_ENTRIES: "getEntries",
  GET_ENTRY: "getEntry",
  BUILD_HAR: "buildHar",
  BUILD_JSON: "buildJson",
};

export const NETWORK_ENABLE_OPTS = {
  maxTotalBufferSize: 10_000_000,
  maxResourceBufferSize: 5_000_000,
};

export const CDP_VERSION = "1.3";
