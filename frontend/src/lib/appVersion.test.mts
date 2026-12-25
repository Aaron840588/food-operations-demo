import assert from "node:assert/strict";
import test from "node:test";

import { compareAppUpdate, parseAppVersionResponse } from "./appVersion.ts";

test("malformed version responses are ignored instead of triggering a reload", () => {
  assert.equal(parseAppVersionResponse([]), null);
  assert.equal(parseAppVersionResponse({}), null);
  assert.equal(parseAppVersionResponse({ version: "2.9.1" }), null);
  assert.equal(parseAppVersionResponse({ version: "2.9.1", update_timestamp: 123 }), null);
  assert.equal(parseAppVersionResponse(null), null);
});

test("a valid version response is accepted", () => {
  assert.deepEqual(
    parseAppVersionResponse({ version: "2.9.1", update_timestamp: "deployment-2.9.1-abc" }),
    { version: "2.9.1", update_timestamp: "deployment-2.9.1-abc" },
  );
});

test("first run stores a baseline, a new deployment only offers an update", () => {
  assert.equal(compareAppUpdate(null, "deployment-a"), "baseline");
  assert.equal(compareAppUpdate("undefined", "deployment-a"), "baseline");
  assert.equal(compareAppUpdate("deployment-a", "deployment-a"), "current");
  assert.equal(compareAppUpdate("deployment-a", "deployment-b"), "update-available");
});
