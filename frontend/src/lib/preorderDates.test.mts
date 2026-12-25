import assert from "node:assert/strict";
import test from "node:test";

import { getManilaTodayIso, getUpcomingSundayOptions, isAllowedSundayDate } from "./preorderDates.ts";

test("builds four upcoming Sundays after a past event date", () => {
  const options = getUpcomingSundayOptions("2026-08-09", "2026-08-10");

  assert.deepEqual(options.map(option => option.date), [
    "2026-08-16",
    "2026-08-23",
    "2026-08-30",
    "2026-09-06",
  ]);
  assert.equal(options[0].label, "Sunday, Aug 16, 2026");
});

test("includes a current Sunday and moves a future weekday to the following Sunday", () => {
  assert.equal(getUpcomingSundayOptions(null, "2026-08-16")[0].date, "2026-08-16");
  assert.equal(getUpcomingSundayOptions("2026-08-19", "2026-08-10")[0].date, "2026-08-23");
});

test("validates only dates presented by the form", () => {
  const options = getUpcomingSundayOptions(null, "2026-08-10");
  assert.equal(isAllowedSundayDate("2026-08-16", options), true);
  assert.equal(isAllowedSundayDate("2026-08-17", options), false);
});

test("uses the Manila calendar date at a UTC boundary", () => {
  assert.equal(getManilaTodayIso(new Date("2026-08-09T16:30:00Z")), "2026-08-10");
});
