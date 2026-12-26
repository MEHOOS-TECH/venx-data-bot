import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "../../../../lib/supabase-admin";
import { sendWhatsAppText } from "../../../../lib/wasender";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PLACEHOLDER = "REPLACE_ME";
const MAX_ATTEMPTS = 5;

export async function GET(req: Request) {
  const expected = process.env.CRON_SECRET?.trim();
  if (!expected || expected === PLACEHOLDER) {
    return NextResponse.json({ error: "Not configured" }, { status: 500 });
  }
  if (req.headers.get("authorization") !== `Bearer ${expected}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

let db;
  try {
    db = getSupabaseAdmin();
  } catch {
    return NextResponse.json({ error: "Database not configured" }, { status: 500 });
  }

const { data: next } = await db
    .from("outbox_messages")
    .select("id, recipient, body, attempts")
    .eq("status", "queued")
    .lt("attempts", MAX_ATTEMPTS)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

if (!next) {
    return NextResponse.json({ sent: 0, queued: 0 });
  }

// Claim the row so two scheduler calls can't send the same reply.
  const { data: claimed } = await db
    .from("outbox_messages")
    .update({ status: "sending", attempts: next.attempts + 1, updated_at: new Date().toISOString() })
    .eq("id", next.id)
    .eq("status", "queued")
    .select("id");

if (!claimed || claimed.length === 0) {
    return NextResponse.json({ sent: 0, skipped: true });
  }

const ok = await sendWhatsAppText(next.recipient, next.body);

await db
    .from("outbox_messages")
    .update({
      status: ok ? "sent" : next.attempts + 1 >= MAX_ATTEMPTS ? "failed" : "queued",
      sent_at: ok ? new Date().toISOString() : null,
      last_error: ok ? null : "send failed",
      updated_at: new Date().toISOString(),
    })
    .eq("id", next.id);

return NextResponse.json({ sent: ok ? 1 : 0 });
}
