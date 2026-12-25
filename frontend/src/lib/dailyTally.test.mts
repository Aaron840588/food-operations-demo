import assert from "node:assert/strict";
import test from "node:test";

import {
  buildTallyLines,
  buildTallyPayload,
  computeSold,
  createTallyReference,
  groupTallyLines,
  parsePaymentSplit,
  parseTallyDraft,
  paymentSplitTotal,
  summarizeTally,
  validateRemaining,
} from "./dailyTally.ts";

const products = [
  { sku: "S03-IND-SWT", product_name: "Green Tea Spread", category: "Sweet", size: "LARGE (240G)", retail_price: 375 },
  { sku: "UBE-ICE", product_name: "Berry Ice Candy", category: "Ice Candy", size: "PIECE", retail_price: 25 },
  { sku: "TURON-1", product_name: "Candy Turon", category: "Candy Turon", size: "PIECE", retail_price: 20 },
  { sku: "BAG-ECO", product_name: "Eco Bag", category: "Add-ons & Packaging", size: "PIECE", retail_price: 50 },
];

const allocations = [
  { sku: "BAG-ECO", quantity: 10, sold_quantity: 0 },
  { sku: "UBE-ICE", quantity: 12, sold_quantity: 8 },
  { sku: "S03-IND-SWT", quantity: 3, sold_quantity: 2 },
  { sku: "TURON-1", quantity: 15, sold_quantity: null },
];

const lines = buildTallyLines(allocations, products);
const bySku = (sku: string) => lines.find(line => line.sku === sku)!;

test("start is the booth balance plus POS-recorded sales", () => {
  assert.equal(bySku("UBE-ICE").start, 20);
  assert.equal(bySku("UBE-ICE").posSold, 8);
  assert.equal(bySku("S03-IND-SWT").start, 5);
  assert.equal(bySku("TURON-1").start, 15);
});

test("groups lines in paper-sheet category order", () => {
  assert.deepEqual(groupTallyLines(lines).map(group => group.category), [
    "Spreads & Sauces",
    "Ice Candy",
    "Candy Turon",
    "Add-ons & Packaging",
  ]);
});

test("sold is start minus the remaining count", () => {
  assert.equal(computeSold(20, 5), 15);
  assert.equal(computeSold(20, 20), 0);
  assert.equal(computeSold(20, undefined), null);
});

test("rejects remaining counts above start or below zero", () => {
  assert.match(validateRemaining(bySku("S03-IND-SWT"), 6) ?? "", /Only 5/);
  assert.match(validateRemaining(bySku("S03-IND-SWT"), -1) ?? "", /0 or more/);
  assert.equal(validateRemaining(bySku("S03-IND-SWT"), 0), null);
  assert.equal(validateRemaining(bySku("S03-IND-SWT"), undefined), null);
});

test("summarizes counted lines, sold units and peso value", () => {
  const summary = summarizeTally(lines, { "UBE-ICE": 5, "S03-IND-SWT": 9 });
  assert.equal(summary.totalLines, 4);
  assert.equal(summary.countedLines, 2);
  assert.equal(summary.soldUnits, 15);
  assert.equal(summary.soldValue, 375);
  assert.deepEqual(summary.invalidSkus, ["S03-IND-SWT"]);
});

test("payment split is optional and blank boxes count as zero", () => {
  assert.deepEqual(parsePaymentSplit({ cash: "", gcash: " ", bank: "" }), {});
  assert.deepEqual(parsePaymentSplit({ cash: "1200.5", gcash: "", bank: "300" }), {
    split: { cash: 1200.5, gcash: 0, bank: 300 },
  });
  assert.match(parsePaymentSplit({ cash: "-5", gcash: "", bank: "" }).error ?? "", /Cash/);
  assert.match(parsePaymentSplit({ cash: "", gcash: "abc", bank: "" }).error ?? "", /GCash/);
  assert.equal(paymentSplitTotal({ cash: 1200.5, gcash: 0, bank: 300 }), 1500.5);
});

test("payload sends only counted lines with the fixed reference and time", () => {
  const payload = buildTallyPayload({
    clientReference: "tally-48-abc",
    countedAt: "2026-12-05T09:30:00.000Z",
    lines,
    counts: { "UBE-ICE": 5, "TURON-1": 0 },
    paymentSplit: { cash: 100, gcash: 25, bank: 0 },
  });
  assert.deepEqual(payload, {
    client_reference: "tally-48-abc",
    counted_at: "2026-12-05T09:30:00.000Z",
    lines: [
      { sku: "UBE-ICE", remaining_count: 5 },
      { sku: "TURON-1", remaining_count: 0 },
    ],
    payment_split: { cash: 100, gcash: 25, bank: 0 },
  });
});

test("payload omits payment_split when none was entered", () => {
  const payload = buildTallyPayload({
    clientReference: "tally-48-abc",
    countedAt: "2026-12-05T09:30:00.000Z",
    lines,
    counts: { "BAG-ECO": 10 },
  });
  assert.equal("payment_split" in payload, false);
});

test("tally reference matches the backend client_reference pattern", () => {
  const reference = createTallyReference(48, "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed");
  assert.match(reference, /^[A-Za-z0-9:_-]{8,64}$/);
  assert.ok(reference.startsWith("tally-48-"));
});

test("restores a saved draft and ignores malformed values", () => {
  const draft = parseTallyDraft(JSON.stringify({
    counts: { "UBE-ICE": 5, "BAD": "x" },
    split: { cash: "100", gcash: 3, bank: "" },
    clientReference: "tally-48-abc",
    countedAt: "2026-12-05T09:30:00.000Z",
  }));
  assert.deepEqual(draft, {
    counts: { "UBE-ICE": 5 },
    split: { cash: "100", gcash: "", bank: "" },
    clientReference: "tally-48-abc",
    countedAt: "2026-12-05T09:30:00.000Z",
  });
  assert.equal(parseTallyDraft("{not json"), null);
  assert.equal(parseTallyDraft(null), null);
});
