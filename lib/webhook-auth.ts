import { timingSafeEqual } from "crypto";

const PLACEHOLDER = "REPLACE_ME";

export function getWebhookSecret(): string | null {
  const secret = process.env.WASENDER_WEBHOOK_SECRET?.trim();
  if (!secret || secret === PLACEHOLDER) return null;
  return secret;
}

export function isValidWebhookSignature(received: string | null, secret: string): boolean {
  if (!received) return false;
  const a = Buffer.from(received);
  const b = Buffer.from(secret);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
