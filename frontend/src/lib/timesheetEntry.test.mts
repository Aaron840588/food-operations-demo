import assert from "node:assert/strict";
import test from "node:test";

import { dataUrlByteLength, fitWithin, validateManualTimesheet } from "./timesheetEntry.ts";

const TODAY = "2026-12-05";
const valid = { work_date: "2026-12-05", clock_in: "08:00", clock_out: "17:00", hasProof: true };

test("accepts a complete same-day entry", () => {
  assert.equal(validateManualTimesheet(valid, TODAY), null);
});

test("accepts an open shift without clock-out", () => {
  assert.equal(validateManualTimesheet({ ...valid, clock_out: "" }, TODAY), null);
});

test("blocks a future work date", () => {
  assert.match(validateManualTimesheet({ ...valid, work_date: "2026-12-06" }, TODAY) ?? "", /future/);
});

test("allows past work dates", () => {
  assert.equal(validateManualTimesheet({ ...valid, work_date: "2026-11-30" }, TODAY), null);
});

test("requires clock-out to be after clock-in", () => {
  assert.match(validateManualTimesheet({ ...valid, clock_out: "07:30" }, TODAY) ?? "", /after clock-in/);
  assert.match(validateManualTimesheet({ ...valid, clock_out: "08:00" }, TODAY) ?? "", /after clock-in/);
});

test("requires clock-in and proof photo", () => {
  assert.match(validateManualTimesheet({ ...valid, clock_in: "" }, TODAY) ?? "", /clock-in time/);
  assert.match(validateManualTimesheet({ ...valid, hasProof: false }, TODAY) ?? "", /proof photo/);
});

test("fits large phone photos inside 1600px keeping the aspect ratio", () => {
  assert.deepEqual(fitWithin(4000, 3000, 1600), { width: 1600, height: 1200 });
  assert.deepEqual(fitWithin(3024, 4032, 1600), { width: 1200, height: 1600 });
});

test("never upscales small photos", () => {
  assert.deepEqual(fitWithin(800, 600, 1600), { width: 800, height: 600 });
});

test("measures decoded data URL bytes", () => {
  assert.equal(dataUrlByteLength("data:image/jpeg;base64,QUJD"), 3);
  assert.equal(dataUrlByteLength("data:image/jpeg;base64,QUI="), 2);
  assert.equal(dataUrlByteLength("data:image/jpeg;base64,QQ=="), 1);
});
