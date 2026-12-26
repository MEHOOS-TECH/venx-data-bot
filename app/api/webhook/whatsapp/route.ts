import { NextResponse } from "next/server";
import { getWebhookSecret, isValidWebhookSignature } from "../../../../lib/webhook-auth";
import { getSupabaseAdmin } from "../../../../lib/supabase-admin";
import { sendWhatsAppText } from "../../../../lib/wasender";
import { replyFor } from "../../../../lib/bot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type InboundMessage = {
  key?: { id?: string; fromMe?: boolean; cleanedSenderPn?: string };
  messageBody?: string;
};

type WebhookPayload = {
  event?: string;
  data?: { messages?: InboundMessage };
};

export async function POST(req: Request) {
  const secret = getWebhookSecret();
  if (!secret) {
    console.error("WASENDER_WEBHOOK_SECRET is not configured");
    return NextResponse.json({ error: "Webhook not configured" }, { status: 500 });
  }

if (!isValidWebhookSignature(req.headers.get("x-webhook-signature"), secret)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

let payload: WebhookPayload;
  try {
    payload = (await req.json()) as WebhookPayload;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

if (payload.event !== "messages.received") {
    return NextResponse.json({ received: true, ignored: true });
  }

const msg = payload.data?.messages;
  const messageId = msg?.key?.id;
  const phone = msg?.key?.cleanedSenderPn;
  const text = msg?.messageBody ?? "";

if (!messageId || !phone || msg?.key?.fromMe) {
    return NextResponse.json({ received: true, ignored: true });
  }
  if (!/^\d{8,15}$/.test(phone)) {
    return NextResponse.json({ received: true, ignored: true });
  }

let db;
  try {
    db = getSupabaseAdmin();
  } catch {
    console.error("Supabase is not configured");
    return NextResponse.json({ error: "Database not configured" }, { status: 500 });
  }

// Duplicate protection: webhook_events has a unique (source, event_id) constraint.
  const { error: eventError } = await db
    .from("webhook_events")
    .insert({ source: "wasender", event_id: messageId });

if (eventError) {
    if (eventError.code === "23505") {
      return NextResponse.json({ received: true, duplicate: true });
    }
    console.error("webhook_events insert failed", eventError.code);
    return NextResponse.json({ error: "Database error" }, { status: 500 });
  }

// Create the customer on first contact.
  const { data: customer, error: customerError } = await db
    .from("customers")
    .upsert({ whatsapp_number: phone }, { onConflict: "whatsapp_number" })
    .select("id")
    .single();

if (customerError || !customer) {
    console.error("customers upsert failed", customerError?.code);
    return NextResponse.json({ error: "Database error" }, { status: 500 });
  }

// Keep one conversation row per customer.
  const { data: existing } = await db
    .from("conversations")
    .select("id")
    .eq("customer_id", customer.id)
    .maybeSingle();

if (existing) {
    await db
      .from("conversations")
      .update({ last_inbound_message_id: messageId, updated_at: new Date().toISOString() })
      .eq("id", existing.id);
  } else {
    await db
      .from("conversations")
      .insert({ customer_id: customer.id, last_inbound_message_id: messageId });
  }

const reply = replyFor(text);
  const sent = await sendWhatsAppText(`+${phone}`, reply);

if (!sent) {
    await db
      .from("outbox_messages")
      .insert({ recipient: `+${phone}`, body: reply });
  }

await db
    .from("webhook_events")
    .update({ processed_at: new Date().toISOString() })
    .eq("source", "wasender")
    .eq("event_id", messageId);

return NextResponse.json({ received: true, replied: sent });
}

