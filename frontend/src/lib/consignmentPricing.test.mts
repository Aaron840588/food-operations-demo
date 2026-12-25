import assert from "node:assert/strict";
import test from "node:test";

import {
  calculateConsignmentUnitPrice,
  CONSIGNMENT_DISCOUNT_OPTIONS,
  getConsignmentDiscountOptionValue,
} from "./consignmentPricing.ts";

test("consignment partner pricing rounds half pesos up like the owner tracker", () => {
  assert.equal(calculateConsignmentUnitPrice(295, 0.10), 266);
  assert.equal(calculateConsignmentUnitPrice(245, 0.10), 221);
  assert.equal(calculateConsignmentUnitPrice(375, 0.10), 338);
});

test("saved discount rates match a real select option", () => {
  assert.equal(getConsignmentDiscountOptionValue(0), "0");
  assert.equal(getConsignmentDiscountOptionValue(0.1), "0.1");
  assert.equal(getConsignmentDiscountOptionValue("0.10"), "0.1");
  assert.equal(getConsignmentDiscountOptionValue(0.10000000149), "0.1");
  assert.equal(getConsignmentDiscountOptionValue(0.2), "0.2");
  assert.ok(
    CONSIGNMENT_DISCOUNT_OPTIONS.some(
      (option) => option.value === getConsignmentDiscountOptionValue(0.1),
    ),
  );
});
