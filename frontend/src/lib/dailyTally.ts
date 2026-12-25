/**
 * Daily Tally: the phone replacement for the paper booth tally sheet.
 *
 * Staff count what is physically left at the booth; the sheet works out how
 * many units left the booth. Everything here is plain data so it can be unit
 * tested with node:test.
 */

import { BUSINESS_CATEGORIES, UNCATEGORIZED_BUSINESS_CATEGORY, getProductBusinessCategory } from "./utils.ts";

export interface TallyAllocationInput {
  sku: string;
  /** Units still at the booth (POS checkouts already deduct from this). */
  quantity: number;
  /** Units the POS has recorded as sold. */
  sold_quantity?: number | null;
  product_name?: string | null;
  size?: string | null;
  retail_price?: number | null;
}

export interface TallyProductInput {
  sku: string;
  product_name?: string;
  category?: string;
  size?: string | null;
  retail_price?: number;
}

export interface TallyLine {
  sku: string;
  productName: string;
  size: string;
  category: string;
  /** Units brought to the booth: still at the booth plus POS-recorded sales. */
  start: number;
  /** POS-recorded sales, shown for reference next to the hand count. */
  posSold: number;
  unitPrice: number;
}

export interface TallyGroup {
  category: string;
  lines: TallyLine[];
}

/** Remaining counts keyed by SKU; a missing key means "not counted yet". */
export type TallyCounts = Record<string, number | undefined>;

export interface PaymentSplitInput {
  cash: string;
  gcash: string;
  bank: string;
}

export interface TallyPaymentSplit {
  cash: number;
  gcash: number;
  bank: number;
}

export interface MarketEventTallyPayload {
  client_reference: string;
  counted_at: string;
  lines: Array<{ sku: string; remaining_count: number }>;
  payment_split?: TallyPaymentSplit;
}

const CATEGORY_ORDER: readonly string[] = [...BUSINESS_CATEGORIES, UNCATEGORIZED_BUSINESS_CATEGORY];

function toWholeNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0;
}

/** Builds one tally line per allocated SKU, using the product list for names, categories and prices. */
export function buildTallyLines(
  allocations: readonly TallyAllocationInput[],
  products: readonly TallyProductInput[],
): TallyLine[] {
  const productsBySku = new Map(products.map(product => [product.sku, product]));
  return allocations.map(allocation => {
    const product = productsBySku.get(allocation.sku);
    const posSold = toWholeNumber(allocation.sold_quantity);
    const productName = product?.product_name || allocation.product_name || allocation.sku;
    const size = product?.size || allocation.size || "";
    return {
      sku: allocation.sku,
      productName,
      size,
      category: getProductBusinessCategory({
        sku: allocation.sku,
        product_name: productName,
        category: product?.category,
        size,
      }),
      start: toWholeNumber(allocation.quantity) + posSold,
      posSold,
      unitPrice: Number(product?.retail_price ?? allocation.retail_price ?? 0) || 0,
    };
  });
}

/** Groups lines in the paper-sheet order: Spreads, Sandwiches, Pasta, Ice Candy, Candy Turon, Add-ons, Gift Sets. */
export function groupTallyLines(lines: readonly TallyLine[]): TallyGroup[] {
  const groups = new Map<string, TallyLine[]>();
  for (const line of lines) {
    const category = CATEGORY_ORDER.includes(line.category) ? line.category : UNCATEGORIZED_BUSINESS_CATEGORY;
    const bucket = groups.get(category) ?? [];
    bucket.push(line);
    groups.set(category, bucket);
  }
  return CATEGORY_ORDER
    .filter(category => groups.has(category))
    .map(category => ({
      category,
      lines: [...(groups.get(category) ?? [])].sort((left, right) =>
        left.productName.localeCompare(right.productName) || left.size.localeCompare(right.size),
      ),
    }));
}

/** Units sold according to the hand count, or null while the line is not counted. */
export function computeSold(start: number, remaining: number | undefined): number | null {
  if (remaining === undefined) return null;
  return Math.max(0, start - remaining);
}

/** Returns a message for a remaining count that cannot be right, or null when it is fine. */
export function validateRemaining(line: TallyLine, remaining: number | undefined): string | null {
  if (remaining === undefined) return null;
  if (!Number.isInteger(remaining) || remaining < 0) return "Enter a whole number of 0 or more.";
  if (remaining > line.start) return `Only ${line.start} were brought to the booth.`;
  return null;
}

export interface TallySummary {
  totalLines: number;
  countedLines: number;
  soldUnits: number;
  soldValue: number;
  invalidSkus: string[];
}

export function summarizeTally(lines: readonly TallyLine[], counts: TallyCounts): TallySummary {
  let countedLines = 0;
  let soldUnits = 0;
  let soldValue = 0;
  const invalidSkus: string[] = [];
  for (const line of lines) {
    const remaining = counts[line.sku];
    if (remaining === undefined) continue;
    countedLines += 1;
    if (validateRemaining(line, remaining)) {
      invalidSkus.push(line.sku);
      continue;
    }
    const sold = computeSold(line.start, remaining) ?? 0;
    soldUnits += sold;
    soldValue += sold * line.unitPrice;
  }
  return { totalLines: lines.length, countedLines, soldUnits, soldValue: Math.round(soldValue * 100) / 100, invalidSkus };
}

/**
 * Turns the optional Cash / GCash / Bank boxes into amounts. Returns
 * `{ split: undefined }` when every box is empty, and an error message when
 * any amount is not a valid peso value.
 */
export function parsePaymentSplit(input: PaymentSplitInput): { split?: TallyPaymentSplit; error?: string } {
  const entries = [
    ["cash", "Cash"],
    ["gcash", "GCash"],
    ["bank", "Bank"],
  ] as const;
  if (entries.every(([key]) => input[key].trim() === "")) return {};

  const split: TallyPaymentSplit = { cash: 0, gcash: 0, bank: 0 };
  for (const [key, label] of entries) {
    const raw = input[key].trim();
    if (raw === "") continue;
    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount < 0) return { error: `${label} must be an amount of ₱0 or more.` };
    split[key] = Math.round(amount * 100) / 100;
  }
  return { split };
}

export function paymentSplitTotal(split: TallyPaymentSplit | undefined): number {
  if (!split) return 0;
  return Math.round((split.cash + split.gcash + split.bank) * 100) / 100;
}

/**
 * Builds the `POST /market-events/{id}/tally` body. Only counted lines are
 * sent; the caller keeps `clientReference` and `countedAt` fixed across
 * retries so the server can recognise a repeated submission.
 */
export function buildTallyPayload(args: {
  clientReference: string;
  countedAt: string;
  lines: readonly TallyLine[];
  counts: TallyCounts;
  paymentSplit?: TallyPaymentSplit;
}): MarketEventTallyPayload {
  const payload: MarketEventTallyPayload = {
    client_reference: args.clientReference,
    counted_at: args.countedAt,
    lines: args.lines
      .filter(line => args.counts[line.sku] !== undefined)
      .map(line => ({ sku: line.sku, remaining_count: args.counts[line.sku] as number })),
  };
  if (args.paymentSplit) payload.payment_split = { ...args.paymentSplit };
  return payload;
}

/** Idempotency key for one tally submission (fits the backend's `^[A-Za-z0-9:_-]+$` pattern). */
export function createTallyReference(eventId: number, randomId: string): string {
  return `tally-${eventId}-${randomId.replace(/[^A-Za-z0-9]/g, "").slice(0, 32)}`;
}

/** The draft kept on the phone so typed counts survive reloads and failed saves. */
export interface TallyDraft {
  counts: TallyCounts;
  split: PaymentSplitInput;
  clientReference: string | null;
  countedAt: string | null;
}

export function tallyDraftKey(eventId: number): string {
  return `hh_tally_draft_${eventId}`;
}

export function parseTallyDraft(raw: string | null): TallyDraft | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<TallyDraft>;
    const counts: TallyCounts = {};
    for (const [sku, value] of Object.entries(parsed.counts ?? {})) {
      if (typeof value === "number" && Number.isFinite(value)) counts[sku] = value;
    }
    const split = parsed.split ?? { cash: "", gcash: "", bank: "" };
    return {
      counts,
      split: {
        cash: typeof split.cash === "string" ? split.cash : "",
        gcash: typeof split.gcash === "string" ? split.gcash : "",
        bank: typeof split.bank === "string" ? split.bank : "",
      },
      clientReference: typeof parsed.clientReference === "string" ? parsed.clientReference : null,
      countedAt: typeof parsed.countedAt === "string" ? parsed.countedAt : null,
    };
  } catch {
    return null;
  }
}
