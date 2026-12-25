/**
 * Checks and sizing rules for manual time entries.
 *
 * Kept free of browser APIs so the rules can be unit tested with node:test.
 */

export interface ManualTimesheetInput {
  /** Work date as YYYY-MM-DD. */
  work_date: string;
  /** Clock-in as HH:MM (24-hour). */
  clock_in: string;
  /** Clock-out as HH:MM (24-hour), or empty while the shift is still open. */
  clock_out: string;
  hasProof: boolean;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Returns a message describing the first problem with a manual time entry,
 * or null when it can be submitted. `today` is the Manila date (YYYY-MM-DD).
 */
export function validateManualTimesheet(input: ManualTimesheetInput, today: string): string | null {
  if (!ISO_DATE.test(input.work_date)) return "Choose the work date.";
  if (input.work_date > today) return "The work date cannot be in the future.";
  if (!CLOCK_TIME.test(input.clock_in)) return "Enter the clock-in time.";
  if (input.clock_out) {
    if (!CLOCK_TIME.test(input.clock_out)) return "Enter a valid clock-out time.";
    if (input.clock_out <= input.clock_in) {
      return "Clock-out must be after clock-in. For a shift past midnight, log the hours after midnight as a separate entry.";
    }
  }
  if (!input.hasProof) return "Attach a clock-in proof photo.";
  return null;
}

/** Largest proof photo side sent to the server, matching its own resize. */
export const PROOF_MAX_DIMENSION = 1600;

/** Server limit for decoded proof bytes, kept with a margin below 2.5 MB. */
export const PROOF_MAX_BYTES = 2_400_000;

/** Scales width × height down to fit inside a max × max box, keeping the aspect ratio. */
export function fitWithin(width: number, height: number, max: number): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 0, height: 0 };
  const scale = Math.min(1, max / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Decoded byte length of a base64 data URL. */
export function dataUrlByteLength(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}
