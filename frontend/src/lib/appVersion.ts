export const APP_UPDATE_TIMESTAMP_KEY = "hh_app_update_timestamp";

export interface ValidAppVersion {
  version: string;
  update_timestamp: string;
}

/** Returns the version payload only when it has the fields the update check needs. */
export function parseAppVersionResponse(data: unknown): ValidAppVersion | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  const version = typeof record.version === "string" ? record.version.trim() : "";
  const updateTimestamp = typeof record.update_timestamp === "string" ? record.update_timestamp.trim() : "";
  if (!version || !updateTimestamp || updateTimestamp === "undefined" || updateTimestamp === "null") {
    return null;
  }
  return { version, update_timestamp: updateTimestamp };
}

/**
 * "baseline": first run on this device; store the deployment without reloading.
 * "current": already on this deployment.
 * "update-available": a newer deployment exists; offer a reload, never force it.
 */
export function compareAppUpdate(
  localTimestamp: string | null,
  serverTimestamp: string,
): "baseline" | "current" | "update-available" {
  const local = (localTimestamp || "").trim();
  if (!local || local === "undefined" || local === "null") return "baseline";
  return local === serverTimestamp ? "current" : "update-available";
}
