import assert from "node:assert/strict";
import test from "node:test";

import {
  SESSION_REFRESH_TIMEOUT_MS,
  SessionRefreshTimeoutError,
  isSessionRefreshUnreachableError,
} from "./sessionRefresh.ts";

test("session refresh timeout is long enough for slow mobile data", () => {
  assert.ok(SESSION_REFRESH_TIMEOUT_MS >= 10_000);
});

test("a refresh timeout uses the offline fallback instead of logging out", () => {
  assert.equal(isSessionRefreshUnreachableError(new SessionRefreshTimeoutError(), true), true);
});

test("network-layer fetch failures use the offline fallback", () => {
  assert.equal(isSessionRefreshUnreachableError(new TypeError("Failed to fetch"), true), true);
  assert.equal(isSessionRefreshUnreachableError(new TypeError("Load failed"), true), true);
});

test("server errors use the offline fallback", () => {
  assert.equal(isSessionRefreshUnreachableError({ status: 503, message: "Service Unavailable" }, true), true);
});

test("an explicit session rejection logs out", () => {
  assert.equal(isSessionRefreshUnreachableError({ status: 401, message: "Refresh failed" }, true), false);
  assert.equal(isSessionRefreshUnreachableError(new Error("Refresh failed"), true), false);
});

test("any failure while the device is offline uses the offline fallback", () => {
  assert.equal(isSessionRefreshUnreachableError({ status: 401 }, false), true);
});
