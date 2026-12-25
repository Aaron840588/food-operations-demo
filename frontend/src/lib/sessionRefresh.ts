/**
 * Session-refresh helpers shared by the app shell.
 *
 * Mobile data at market venues is often slow. A refresh that takes too long must
 * fall back to the cached offline session instead of logging the cashier out,
 * because logging in again needs a working connection.
 */
export const SESSION_REFRESH_TIMEOUT_MS = 10_000;

export class SessionRefreshTimeoutError extends Error {
  constructor() {
    super("SESSION_REFRESH_TIMEOUT");
    this.name = "SessionRefreshTimeoutError";
  }
}

/**
 * True when a failed session refresh means "the server could not be reached"
 * rather than "the server rejected this session". Only the former may use the
 * offline session fallback.
 */
export function isSessionRefreshUnreachableError(
  error: unknown,
  isOnline: boolean = typeof navigator === "undefined" ? true : navigator.onLine,
): boolean {
  if (!isOnline) return true;
  if (error instanceof SessionRefreshTimeoutError) return true;
  if (error instanceof TypeError) {
    const message = String(error.message || error).toLowerCase();
    // Chrome: "Failed to fetch"; Firefox: "NetworkError when attempting to fetch resource";
    // Safari: "Load failed".
    if (message.includes("failed to fetch") || message.includes("networkerror") || message.includes("load failed")) {
      return true;
    }
  }
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === "number" && status >= 500) return true;
  return false;
}
