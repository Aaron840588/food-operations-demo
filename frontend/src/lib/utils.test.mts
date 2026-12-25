import assert from "node:assert/strict";
import test from "node:test";

import { getProductBusinessCategory, getProductSizeGroup, isCurrentLineupProduct, isOperationalProduct } from "./utils.ts";

test("POS and inventory include Ice Candy, Candy Turon, and Add-ons but not gift sets", () => {
  assert.equal(isOperationalProduct({ sku: "IC-UBE", product_name: "Berry Ice Candy", category: "Ice Candy" }), true);
  assert.equal(isOperationalProduct({ sku: "CT-TURON", product_name: "Candy Turon", category: "Candy Turon" }), true);
  assert.equal(isOperationalProduct({ sku: "ADD-BAG", product_name: "Eco Bag Add-on", category: "Add-ons" }), true);
  assert.equal(isOperationalProduct({ sku: "S05-120", product_name: "Nut Pesto Spread", category: "Savory" }), true);
  assert.equal(isOperationalProduct({ sku: "GS-12", product_name: "Holiday Gift Set", category: "Gift Set" }), false);
  assert.equal(isOperationalProduct({ sku: "XX-1", product_name: "Mystery Item", category: "Other" }), false);
});

test('explicit spread categories stay visible for new sample SKUs', () => {
  assert.equal(getProductBusinessCategory({ sku: 'PESTO-180', product_name: 'Basil pesto', category: 'Spreads & Sauces' }), 'Spreads & Sauces');
});

test("sandwich SKU evidence wins over generic Sweet or Savory source categories", () => {
  assert.equal(
    getProductBusinessCategory({
      sku: "W21-HF-SW-SVR",
      product_name: "Pesto Chicken Labneh",
      category: "Savory",
    }),
    "Sandwiches & Salads",
  );
  assert.equal(
    getProductBusinessCategory({
      sku: "W23-HF-SW-SWT",
      product_name: "Coffee Sandwich",
      category: "Sweet",
    }),
    "Sandwiches & Salads",
  );
});

test("spread group headings do not repeat the commercial size label", () => {
  assert.equal(
    getProductSizeGroup({
      sku: "S01-IND",
      product_name: "Classic Caramel Spread",
      category: "Sweet",
      size: "Large",
    }).label,
    "Sweet Spreads (Large (240g))",
  );
});

test("sales lineup excludes non-lineup categories and includes active pasta", () => {
  assert.equal(
    isCurrentLineupProduct({ sku: "IC-UBE", product_name: "Berry Ice Candy", category: "Ice Candy" }),
    false,
  );
  assert.equal(
    isCurrentLineupProduct({ sku: "CT-TURON", product_name: "Candy Turon", category: "Candy Turon" }),
    false,
  );
  assert.equal(
    isCurrentLineupProduct({ sku: "PKG-BOX", product_name: "Gift Box", category: "Packaging" }),
    false,
  );
  assert.equal(
    isCurrentLineupProduct({ sku: "P04-SL-PASTA", product_name: "Bacon Mac & Cheese", category: "Pasta Tub" }),
    true,
  );
  assert.equal(
    isCurrentLineupProduct({ sku: "P01-SL-PASTA", product_name: "Tuna Pasta", category: "Pasta Tub" }),
    true,
  );
  assert.equal(
    isCurrentLineupProduct({ sku: "W01-SL-SW-SVR", product_name: "Grilled Cheese", category: "Sandwich" }),
    true,
  );
});

test("pasta products resolve to solo portion size group", () => {
  assert.equal(
    getProductSizeGroup({
      sku: "P04-SL-PASTA",
      product_name: "Bacon Mac and Cheese",
      category: "Pasta Tub",
    }).key,
    "solo",
  );
});

test("getManilaToday and getManilaCurrentMonth produce valid calendar strings", async () => {
  const { getManilaToday, getManilaCurrentMonth } = await import("./utils.ts");
  const today = getManilaToday();
  const currentMonth = getManilaCurrentMonth();
  assert.match(today, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(currentMonth, /^\d{4}-\d{2}$/);
  assert.equal(today.slice(0, 7), currentMonth);
});

test("sweet and savory spreads resolve to Spreads & Sauces for preorder filter", () => {
  assert.equal(
    getProductBusinessCategory({ sku: "S05-IND", product_name: "Pesto Large", category: "Savory" }),
    "Spreads & Sauces",
  );
  assert.equal(
    getProductBusinessCategory({ sku: "S01-SAM", product_name: "Caramel Mini", category: "Sweet" }),
    "Spreads & Sauces",
  );
});
