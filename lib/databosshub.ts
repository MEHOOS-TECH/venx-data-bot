import { env } from "./env";

const DEFAULT_BASE_URL = "https://bbhubportal.com/api/v1";

type JsonRecord = Record<string, unknown>;

function baseUrl(): string {
  return (env.DATABOSSHUB_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

function headers(json = true): Record<string, string> {
  const key = process.env.DATABOSSHUB_API_KEY || env.DATABOSSHUB_API_KEY;
  if (!key) throw new Error("DataBossHub is not configured");
  return {
    "X-API-KEY": key,
    Accept: "application/json",
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

async function parseResponse(response: Response): Promise<unknown> {
  const text = await response.text();
  let payload: unknown;
  try {
    payload = text ? JSON.parse(text) as unknown : {};
  } catch {
    throw new Error("DataBossHub returned invalid JSON");
  }

  if (!response.ok) {
    const message =
      payload && typeof payload === "object" && "message" in payload
        ? String((payload as JsonRecord).message)
        : `DataBossHub request failed (${response.status})`;
    throw new Error(message);
  }
  if (payload && typeof payload === "object") {
    const record = payload as JsonRecord;
    if (record.success === false || record.status === false || record.status === "error" || record.status === "failed" || record.error) {
      throw new Error(
        typeof record.message === "string"
          ? record.message
          : typeof record.error === "string"
            ? record.error
            : "DataBossHub rejected the request",
      );
    }
  }
  return payload;
}

export async function placeOrder(
  network: string,
  dataPlan: string,
  beneficiary: string,
): Promise<unknown> {
  const response = await fetch(`${baseUrl()}/order`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      network,
      data_plan: dataPlan,
      beneficiary,
    }),
    cache: "no-store",
  });
  return parseResponse(response);
}

export async function checkVerified(phones: string[]): Promise<unknown[]> {
  const response = await fetch(`${baseUrl()}/checker/verify`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ phoneNumbers: phones }),
    cache: "no-store",
  });
  const payload = await parseResponse(response);
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === "object") {
    const record = payload as JsonRecord;
    if (Array.isArray(record.results)) return record.results;
    if (Array.isArray(record.data)) return record.data;
    if (record.data && typeof record.data === "object") {
      const data = record.data as JsonRecord;
      if (Array.isArray(data.results)) return data.results;
    }
  }
  throw new Error("DataBossHub verification returned an unexpected response");
}

export async function getBundlePrice(
  network: string,
  planName: string,
): Promise<string> {
  const url = new URL(`${baseUrl()}/bundles`);
  url.searchParams.set("network", network);
  const response = await fetch(url, {
    method: "GET",
    headers: headers(false),
    cache: "no-store",
  });
  const payload = await parseResponse(response);

  const candidates: unknown[] = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && Array.isArray((payload as JsonRecord).data)
      ? (payload as JsonRecord).data as unknown[]
      : payload && typeof payload === "object" && Array.isArray((payload as JsonRecord).bundles)
        ? (payload as JsonRecord).bundles as unknown[]
        : [];

  const plan = candidates.find((item) => {
    if (!item || typeof item !== "object") return false;
    const record = item as JsonRecord;
    const name = record.data_plan ?? record.plan_name ?? record.name ?? record.bundle;
    return typeof name === "string" && name.toLowerCase() === planName.toLowerCase();
  });

  if (!plan || typeof plan !== "object") {
    throw new Error(`DataBossHub plan not found: ${planName}`);
  }
  const record = plan as JsonRecord;
  if (record.available === false) {
    throw new Error(`DataBossHub plan is unavailable: ${planName}`);
  }
  const price = record.price;
  if (typeof price !== "string" && typeof price !== "number") {
    throw new Error(`DataBossHub price is missing for ${planName}`);
  }
  return String(price);
}
