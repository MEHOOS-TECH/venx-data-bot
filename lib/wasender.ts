const SEND_URL = "https://www.wasenderapi.com/api/send-message";
const PLACEHOLDER = "REPLACE_ME";
const MAX_ATTEMPTS = 2;
const MAX_WAIT_MS = 4_000;

function retryDelayMs(res: Response): number {
  const seconds = Number(res.headers.get("retry-after"));
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  return 2_000;
}

export async function sendWhatsAppText(to: string, text: string): Promise<boolean> {
  const apiKey = process.env.WASENDER_API_KEY?.trim();
  if (!apiKey || apiKey === PLACEHOLDER) {
    console.error("WASENDER_API_KEY is not configured");
    return false;
  }

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(SEND_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ to, text }),
        signal: AbortSignal.timeout(5_000),
      });

      if (res.ok) return true;

      if (res.status === 429 && attempt < MAX_ATTEMPTS) {
        const wait = Math.min(retryDelayMs(res), MAX_WAIT_MS);
        console.warn(`WasenderAPI rate limited, retrying in ${wait}ms`);
        await new Promise((resolve) => setTimeout(resolve, wait));
        continue;
      }

      console.error(`WasenderAPI send failed with status ${res.status}`);
      return false;
    } catch (err) {
      console.error("WasenderAPI send error", err instanceof Error ? err.name : "unknown");
      return false;
    }
  }
  return false;
}
