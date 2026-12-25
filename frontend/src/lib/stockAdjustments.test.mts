import assert from "node:assert/strict";
import test from "node:test";

import {
  buildProductStockUpdate,
  buildRawStockUpdate,
  isStockConflictError,
  saveStockAdjustmentsSequentially,
  summarizeStockOutcomes,
  type StockAdjustment,
} from "./stockAdjustments.ts";

class FakeApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const adjustments: StockAdjustment[] = [
  { key: "S03-IND-SWT", kind: "product", label: "Green Tea", targetStock: 20, expectedStock: 25 },
  { key: "UBE-ICE", kind: "product", label: "Berry Ice Candy", targetStock: 4, expectedStock: 10 },
  { key: "17", kind: "raw", label: "Skim Milk", targetStock: 500, expectedStock: 593.1 },
];

test("payloads carry the new level and the level the editor last saw", () => {
  assert.deepEqual(buildProductStockUpdate(adjustments[0]), { warehouse_stock: 20, expected_stock: 25 });
  assert.deepEqual(buildRawStockUpdate(adjustments[2]), { available_stock: 500, expected_stock: 593.1 });
});

test("recognises only HTTP 409 as a stock conflict", () => {
  assert.equal(isStockConflictError(new FakeApiError("Conflict", 409)), true);
  assert.equal(isStockConflictError(new FakeApiError("Bad", 422)), false);
  assert.equal(isStockConflictError(new Error("offline")), false);
  assert.equal(isStockConflictError(null), false);
});

test("saves rows one at a time, in order", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const order: string[] = [];
  await saveStockAdjustmentsSequentially(adjustments, async adjustment => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise(resolve => setTimeout(resolve, 2));
    order.push(adjustment.key);
    inFlight -= 1;
  });
  assert.equal(maxInFlight, 1);
  assert.deepEqual(order, ["S03-IND-SWT", "UBE-ICE", "17"]);
});

test("reports a 409 per row and keeps saving the rest", async () => {
  const progress: string[] = [];
  const outcomes = await saveStockAdjustmentsSequentially(
    adjustments,
    async adjustment => {
      if (adjustment.key === "UBE-ICE") throw new FakeApiError("Stock changed", 409);
      if (adjustment.key === "17") throw new FakeApiError("Server unavailable", 503);
    },
    outcome => progress.push(`${outcome.key}:${outcome.status}`),
  );

  assert.deepEqual(outcomes.map(outcome => outcome.status), ["saved", "conflict", "failed"]);
  assert.match(outcomes[1].message ?? "", /Refresh/);
  assert.equal(outcomes[2].message, "Server unavailable");
  assert.deepEqual(progress, ["S03-IND-SWT:saved", "UBE-ICE:conflict", "17:failed"]);
  assert.deepEqual(summarizeStockOutcomes(outcomes), { saved: 1, conflict: 1, failed: 1 });
});
