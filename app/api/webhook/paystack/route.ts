import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { DataBossHubError, placeOrder } from "@/lib/databosshub";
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

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function orderReference(value: unknown): string | null {
  const record = asRecord(value);
  const data = asRecord(record.data);
  const candidate =
    record.order_reference ??
    record.reference ??
    record.order_id ??
    data.order_reference ??
    data.reference ??
    data.order_id;
  return typeof candidate === "string" || typeof candidate === "number"
    ? String(candidate)
    : null;
}

function isOrderFailure(value: unknown): boolean {
  const record = asRecord(value);
  return record.success === false ||
    record.status === false ||
    record.status === "error" ||
    record.status === "failed" ||
    Boolean(record.error);
}

async function queueCustomerStatus(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  recipient: string,
  body: string,
): Promise<void> {
  const { error } = await supabase.from("outbox_messages").insert({ recipient, body });
  if (error) {
    console.error("[paystack webhook] Could not queue customer status:", error.message);
  }
}

async function recordOrderFailure(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  reference: string,
  rawPayload: unknown,
  message: string,
  httpStatus: number | null,
) {
  const { error } = await supabase
    .from("payments")
    .update({
      order_status: "failed",
      raw_payload: {
        ...asRecord(rawPayload),
        databosshub_error: { message, http_status: httpStatus },
      },
    })
    .eq("provider_reference", reference);

  if (error) {
    console.error("[paystack webhook] Could not record DataBossHub failure:", error.message);
  }
}

export async function POST(request: Request) {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) {
    return NextResponse.json({ error: "Payment webhook is not configured" }, { status: 500 });
  }

  // Paystack signs the exact raw request body. Keep this signature check unchanged.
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
    // Keep the direct Paystack verification before recording or fulfilling payment.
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
      .select("provider_reference, amount_text:amount::text, currency, status, raw_payload, beneficiary, databosshub_reference, order_status")
      .eq("provider_reference", reference)
      .maybeSingle();

    if (lookupError) {
      console.error("[paystack webhook] Payment lookup failed:", lookupError.message);
      return NextResponse.json({ error: "Could not load payment record" }, { status: 500 });
    }

    if (!payment) {
      return NextResponse.json({ received: true, ignored: "unknown_reference" });
    }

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
      return NextResponse.json({ received: true, duplicate: true });
    }

    // A pre-existing provider reference means this payment was already fulfilled.
    if (payment.databosshub_reference) {
      return NextResponse.json({ received: true, duplicate: true });
    }

    const beneficiary = payment.beneficiary;
    if (typeof beneficiary !== "string" || !/^\+233\d{9}$/.test(beneficiary)) {
      await recordOrderFailure(
        supabase,
        reference,
        payment.raw_payload,
        "Payment row is missing a valid beneficiary phone number",
        null,
      );
      return NextResponse.json({ received: true });
    }

    try {
      const result = await placeOrder("Express(MTN)", "1 GB", beneficiary);
      const responseData = result.data;
      const orderRef = orderReference(responseData);
      if (
        result.status < 200 ||
        result.status >= 300 ||
        isOrderFailure(responseData) ||
        !orderRef
      ) {
        const message = isOrderFailure(responseData)
          ? (typeof asRecord(responseData).message === "string"
              ? String(asRecord(responseData).message)
              : "DataBossHub rejected the order")
          : !orderRef
            ? "DataBossHub response did not include an order reference"
            : `DataBossHub order request failed (HTTP ${result.status})`;
        await recordOrderFailure(supabase, reference, payment.raw_payload, message, result.status);
        await queueCustomerStatus(
          supabase,
          beneficiary,
          "Payment received. We'll sort out your data shortly.",
        );
        return NextResponse.json({ received: true });
      }

      const { error: saveError } = await supabase
        .from("payments")
        .update({
          databosshub_reference: orderRef,
          order_status: "submitted",
        })
        .eq("provider_reference", reference);

      if (saveError) {
        console.error("[paystack webhook] Could not save DataBossHub order reference:", saveError.message);
      }
      await queueCustomerStatus(
        supabase,
        beneficiary,
        "Payment received. Your 1 GB MTN data is being processed.",
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown DataBossHub network error";
      const httpStatus = error instanceof DataBossHubError ? error.status : null;
      await recordOrderFailure(supabase, reference, payment.raw_payload, message, httpStatus);
      await queueCustomerStatus(
        supabase,
        beneficiary,
        "Payment received. We'll sort out your data shortly.",
      );
    }

    // Acknowledge fulfilment success or failure so Paystack does not retry it.
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error(
      "[paystack webhook] Processing failed:",
      error instanceof Error ? error.message : "Unknown error",
    );
    return NextResponse.json({ error: "Webhook processing failed" }, { status: 500 });
  }
}
