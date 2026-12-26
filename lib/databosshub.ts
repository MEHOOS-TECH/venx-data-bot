import { env } from "./env";

/**
 * DataBossHub Partner API v1 client skeleton.
 * No endpoints are implemented in this stage.
 */

const DEFAULT_BASE_URL = "https://bbhubportal.com/api/v1";

export function getDataBossHubBaseUrl(): string {
  return env.DATABOSSHUB_BASE_URL || DEFAULT_BASE_URL;
}

/** Authentication header helper (X-API-KEY). */
export function dataBossHubHeaders(): Record<string, string> {
  const headers: Record<string, string> = { "X-API-KEY": "" };
  if (env.DATABOSSHUB_API_KEY) {
    headers["X-API-KEY"] = env.DATABOSSHUB_API_KEY;
  }
  return headers;
}

// TODO: awaiting full DataBossHub Partner API v1 schema
