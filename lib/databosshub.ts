import { env } from "./env";

const DEFAULT_BASE_URL = "https://bbhubportal.com/api/v1";
type JsonRecord = Record<string, unknown>;

export interface DataBossHubResult {
  data: unknown;
  status: number;
}

export interface DataBossHubBundle {
  [key: string]: unknown;
  price: string | number;
  available: boolean;
}

export class DataBossHubError extends Error {
  constructor(message: string, public readonly status: number | null = null) {
    super(message);
    this.name = "DataBossHubError";
  }
}

function baseUrl(): string {
  return (process.env.DATABOSSHUB_BASE_URL || env.DATABOSSHUB_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

function headers(json = true): Record<string, string> {
  const key = process.env.DATABOSSHUB_API_KEY || env.DATABOSSHUB_API_KEY;
  if (!key) throw new DataBossHubError("DataBossHub is not configured");
  return {
    "X-API-KEY": key,
    Accept: "application/json",
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) as unknown : {};
  } catch {
    throw new DataBossHubError("DataBossHub returned invalid JSON", response.status);
  }
}

function isProviderFailure(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const record = value as JsonRecord;
  return record.success === false ||
    record.status === false ||
    record.status === "error" ||
    record.status === "failed" ||
    Boolean(record.error);
}

function providerMessage(value: unknown, fallback: string): string {
  if (value && typeof value === "object") {
    const record = value as JsonRecord;
    if (typeof record.message === "string" && record.message) return record.message;
    if (typeof record.error === "string" && record.error) return record.error;
  }
  return fallback;
}

export async function placeOrder(
  network: string,
  dataPlan: string,
  beneficiary: string,
): Promise<DataBossHubResult> {
  let response: Response;
  try {
    response = await fetch(`${baseUrl()}/order`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ network, data_plan: dataPlan, beneficiary }),
      cache: "no-store",
    });
  } catch {
    throw new DataBossHubError("DataBossHub network request failed");
  }

  const data = await readJson(response);
  return { data, status: response.status };
}

export async function getBundle(
  network: string,
  planName: string,
): Promise<DataBossHubBundle | null> {
  const url = new URL(`${baseUrl()}/bundles`);
  url.searchParams.set("network", network);

  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: headers(false),
      cache: "no-store",
    });
  } catch {
    throw new DataBossHubError("DataBossHub bundle request failed");
  }

  const payload = await readJson(response);
  if (!response.ok || isProviderFailure(payload)) {
    throw new DataBossHubError(
      providerMessage(payload, `DataBossHub bundle request failed (${response.status})`),
      response.status,
    );
  }

  const record = payload && typeof payload === "object" ? payload as JsonRecord : {};
  const candidates: unknown[] = Array.isArray(payload)
    ? payload
    : Array.isArray(record.data)
      ? record.data
      : Array.isArray(record.bundles)
        ? record.bundles
        : record.data && typeof record.data === "object" &&
            Array.isArray((record.data as JsonRecord).bundles)
          ? (record.data as JsonRecord).bundles as unknown[]
          : [];

  const plan = candidates.find((item) => {
    if (!item || typeof item !== "object") return false;
    const itemRecord = item as JsonRecord;
    const name = itemRecord.data_plan ?? itemRecord.plan_name ?? itemRecord.name ?? itemRecord.bundle;
    return typeof name === "string" && name.toLowerCase() === planName.toLowerCase();
  });

  if (!plan || typeof plan !== "object") return null;
  const item = plan as JsonRecord;
  const price = item.price;
  if (typeof price !== "string" && typeof price !== "number") return null;

  return {
    ...item,
    price,
    available: item.available === true,
  };
}
