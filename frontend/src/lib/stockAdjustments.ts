/**
 * Bulk stock edits with a conflict guard.
 *
 * Each row is saved one at a time with the stock level the editor last saw
 * (`expected_stock`). If a POS sale or another device changed the stock in
 * the meantime, the server answers 409 Conflict and that row is reported
 * instead of silently overwriting the live value.
 */

export type StockAdjustmentKind = "product" | "raw";

export interface StockAdjustment {
  /** SKU for products, ingredient id (as a string) for raw materials. */
  key: string;
  kind: StockAdjustmentKind;
  label: string;
  /** The new stock level typed by the user. */
  targetStock: number;
  /** The stock level shown when the user started editing this row. */
  expectedStock: number;
}

export type StockSaveStatus = "saved" | "conflict" | "failed";

export interface StockSaveOutcome {
  key: string;
  label: string;
  status: StockSaveStatus;
  message?: string;
}

export function buildProductStockUpdate(adjustment: StockAdjustment): { warehouse_stock: number; expected_stock: number } {
  return { warehouse_stock: adjustment.targetStock, expected_stock: adjustment.expectedStock };
}

export function buildRawStockUpdate(adjustment: StockAdjustment): { available_stock: number; expected_stock: number } {
  return { available_stock: adjustment.targetStock, expected_stock: adjustment.expectedStock };
}

/** True for an HTTP 409 from the API client (`ApiError.status`). */
export function isStockConflictError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { status?: unknown }).status === 409;
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "The change could not be saved.";
}

/**
 * Saves every adjustment in order, one request at a time, and reports the
 * result of each row. A failure on one row never stops the rows after it.
 */
export async function saveStockAdjustmentsSequentially(
  adjustments: readonly StockAdjustment[],
  save: (adjustment: StockAdjustment) => Promise<unknown>,
  onProgress?: (outcome: StockSaveOutcome, index: number) => void,
): Promise<StockSaveOutcome[]> {
  const outcomes: StockSaveOutcome[] = [];
  for (const [index, adjustment] of adjustments.entries()) {
    let outcome: StockSaveOutcome;
    try {
      await save(adjustment);
      outcome = { key: adjustment.key, label: adjustment.label, status: "saved" };
    } catch (error) {
      outcome = isStockConflictError(error)
        ? {
            key: adjustment.key,
            label: adjustment.label,
            status: "conflict",
            message: "Stock changed on the server (for example, a POS sale) since you started editing. Refresh to see the live level, then re-enter your count.",
          }
        : { key: adjustment.key, label: adjustment.label, status: "failed", message: messageOf(error) };
    }
    outcomes.push(outcome);
    onProgress?.(outcome, index);
  }
  return outcomes;
}

export function summarizeStockOutcomes(outcomes: readonly StockSaveOutcome[]): Record<StockSaveStatus, number> {
  const summary: Record<StockSaveStatus, number> = { saved: 0, conflict: 0, failed: 0 };
  for (const outcome of outcomes) summary[outcome.status] += 1;
  return summary;
}
