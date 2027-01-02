import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type PaystackEvent = {
  event?: string;
  data?: {
    reference?: string;
  };
};

type PaystackVerification = {
  status?: boolean;
  message?: string;
  data?: {
    status?: string;
    reference?: string;
    amount?: number;
    currency?: string;
    id?: number;
    paid_at?: string | null;
  };
};

function isValidSignature(rawBody: string, signature: string, secret: string): boolean {
  const expected = createHmac("sha512", secret).update(rawBody).digest();
  if (!/^[a-fA-F0-9]{128}$/.test(signature)) return false;

  const received = Buffer.from(signature, "hex");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export async function POST(request: Request) {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) {
    return NextResponse.json({ error: "Payment webhook is not configured" }, { status: 500 });
  }

  // Paystack signs the exact raw request body. Do not parse or re-serialize it first.
  const rawBody = await request.text();
  const signature = request.headers.get("x-paystack-signature") ?? "";

  if (!isValidSignature(rawBody, signature, secret)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let event: PaystackEvent;
  try {
    event = JSON.parse(rawBody) as PaystackEvent;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  if (event.event !== "charge.success") {
    return NextResponse.json({ received: true });
  }

  const reference = event.data?.reference;
  if (!reference) {
    return NextResponse.json({ error: "Missing transaction reference" }, { status: 400 });
  }

  try {
    // Always verify the transaction directly with Paystack before recording payment.
    const verificationResponse = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${secret}`,
          Accept: "application/json",
        },
        cache: "no-store",
      },
    );

    if (!verificationResponse.ok) {
      return NextResponse.json({ error: "Could not verify transaction" }, { status: 502 });
    }

    const verification = (await verificationResponse.json()) as PaystackVerification;
    const transaction = verification.data;

    if (
      verification.status !== true ||
      transaction?.status !== "success" ||
      transaction.reference !== reference ||
      typeof transaction.amount !== "number" ||
      !Number.isSafeInteger(transaction.amount) ||
      transaction.amount < 0 ||
      !transaction.currency
    ) {
      return NextResponse.json({ error: "Transaction verification failed" }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();
    const { data: payment, error: lookupError } = await supabase
      .from("payments")
      .select("provider_reference, amount_text:amount::text, currency, status")
      .eq("provider_reference", reference)
      .maybeSingle();

    if (lookupError) {
      console.error("[paystack webhook] Payment lookup failed:", lookupError.message);
      return NextResponse.json({ error: "Could not load payment record" }, { status: 500 });
    }

    if (!payment) {
      // Unknown references are acknowledged to avoid endless webhook retries.
      return NextResponse.json({ received: true, ignored: "unknown_reference" });
    }

    // Both values must be integer pesewas. Convert the database value to a
    // decimal string, then compare with BigInt to avoid floating-point money math.
    const storedAmount = payment.amount_text;
    const storedAmountIsInteger =
      typeof storedAmount === "string" && /^(0|[1-9]\d*)$/.test(storedAmount);
    if (
      !storedAmountIsInteger ||
      BigInt(storedAmount) !== BigInt(transaction.amount) ||
      String(payment.currency).toUpperCase() !== transaction.currency.toUpperCase()
    ) {
      console.error("[paystack webhook] Amount or currency mismatch:", reference);
      return NextResponse.json({ error: "Payment amount or currency mismatch" }, { status: 400 });
    }

    if (payment.status === "paid" || payment.status === "success") {
      return NextResponse.json({ received: true, duplicate: true });
    }

    const { data: updatedPayment, error: updateError } = await supabase
      .from("payments")
      .update({
        status: "paid",
        paystack_transaction_id: transaction.id ?? null,
        paid_at: transaction.paid_at ?? new Date().toISOString(),
      })
      .eq("provider_reference", reference)
      .eq("status", payment.status)
      .select("provider_reference")
      .maybeSingle();

    if (updateError) {
      console.error("[paystack webhook] Payment update failed:", updateError.message);
      return NextResponse.json({ error: "Could not record payment" }, { status: 500 });
    }

    if (!updatedPayment) {
      // Another delivery/request already changed this payment; do not fulfil twice.
      return NextResponse.json({ received: true, duplicate: true });
    }

    // TODO: Fulfil the customer's order after payment is recorded.
    // Do not call DataBossHub here until the fulfilment flow is implemented.

    return NextResponse.json({ received: true });
  } catch (error) {
    console.error(
      "[paystack webhook] Processing failed:",
      error instanceof Error ? error.message : "Unknown error",
    );
    return NextResponse.json({ error: "Webhook processing failed" }, { status: 500 });
  }
}
