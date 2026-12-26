/**
 * Paystack client skeleton.
 * No API calls are made in this stage.
 */

// TODO: awaiting Paystack secret key

export function isPaystackConfigured(): boolean {
  return Boolean(process.env.PAYSTACK_SECRET_KEY);
}
