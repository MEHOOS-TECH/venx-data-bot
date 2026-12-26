import { z } from "zod";

/**
 * Environment variable schema. Every variable is declared but none is
 * required at import time, so the build and the health route never crash
 * when environment variables are absent (e.g. during CI or local builds).
 */
const envSchema = z.object({
  WASENDER_API_KEY: z.string().optional(),
  WASENDER_SESSION_ID: z.string().optional(),
  WASENDER_WEBHOOK_SECRET: z.string().optional(),
  DATABOSSHUB_API_KEY: z.string().optional(),
  DATABOSSHUB_BASE_URL: z.string().optional(),
  SUPABASE_URL: z.string().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),
  ADMIN_PHONE_NUMBERS: z.string().optional(),
  PAYMENT_PROVIDER: z.string().optional(),
  PAYSTACK_SECRET_KEY: z.string().optional(),
  PROFIT_MODE: z.string().optional(),
  DEFAULT_PROFIT: z.string().optional(),
  NEXT_PUBLIC_APP_URL: z.string().optional(),
});

export type AppEnv = z.infer<typeof envSchema>;

function loadEnv(): AppEnv {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    // Log only the names of invalid/missing variables, never their values.
    const names = parsed.error.issues.map((i) => i.path.join("."));
    console.warn(`[env] missing or invalid environment variables: ${names.join(", ")}`);
    return {} as AppEnv;
  }
  return parsed.data;
}

export const env = loadEnv();
