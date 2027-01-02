import type { SupabaseClient } from "@supabase/supabase-js";
import { isConnected, sendWhatsAppText } from "./send";

const MAX_ATTEMPTS = 5;
const POLL_INTERVAL_MS = 5_000;

let timer: NodeJS.Timeout | null = null;
let running = false;
let stopped = false;

function log(level: "info" | "warn" | "error", ...args: unknown[]): void {
  console[level]("[outbox]", ...args);
}

/**
 * Sends one queued outbox row, if there is one.
 *
 * The worker owns the WhatsApp socket, so it drains the queue itself instead
 * of exposing an HTTP send endpoint. Claim logic is the same as the old cron
 * route: mark the row "sending" and bump attempts only while it is still
 * "queued", so two passes can never send the same reply twice.
 */
export async function drainOutboxOnce(db: SupabaseClient): Promise<number> {
  if (!isConnected()) return 0;

  const { data: next, error: selectError } = await db
    .from("outbox_messages")
    .select("id, recipient, body, attempts")
    .eq("status", "queued")
    .lt("attempts", MAX_ATTEMPTS)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (selectError) {
    log("error", "outbox select failed", selectError.code);
    return 0;
  }
  if (!next) return 0;

  const { data: claimed, error: claimError } = await db
    .from("outbox_messages")
    .update({
      status: "sending",
      attempts: next.attempts + 1,
      updated_at: new Date().toISOString(),
    })
    .eq("id", next.id)
    .eq("status", "queued")
    .select("id");

  if (claimError) {
    log("error", "outbox claim failed", claimError.code);
    return 0;
  }
  if (!claimed || claimed.length === 0) return 0;

  const ok = await sendWhatsAppText(next.recipient, next.body);

  const { error: updateError } = await db
    .from("outbox_messages")
    .update({
      status: ok ? "sent" : next.attempts + 1 >= MAX_ATTEMPTS ? "failed" : "queued",
      sent_at: ok ? new Date().toISOString() : null,
      last_error: ok ? null : "send failed",
      updated_at: new Date().toISOString(),
    })
    .eq("id", next.id);

  if (updateError) log("error", "outbox update failed", updateError.code);

  return ok ? 1 : 0;
}

async function tick(db: SupabaseClient): Promise<void> {
  if (running || stopped) return;
  running = true;
  try {
    // Drain up to a small batch per pass so a backlog clears quickly without
    // hammering WhatsApp in one burst.
    for (let i = 0; i < 5; i++) {
      const sent = await drainOutboxOnce(db);
      if (sent === 0) break;
    }
  } catch (err) {
    log("error", "outbox pass failed:", err instanceof Error ? err.message : "unknown");
  } finally {
    running = false;
  }
}

export function startOutboxPoller(db: SupabaseClient): void {
  stopped = false;
  const schedule = () => {
    if (stopped) return;
    timer = setTimeout(() => {
      void tick(db).finally(schedule);
    }, POLL_INTERVAL_MS);
  };
  // Run one pass immediately, then keep polling.
  void tick(db).finally(schedule);
}

export function stopOutboxPoller(): void {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = null;
}
