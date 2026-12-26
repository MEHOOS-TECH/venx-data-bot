const SEND_URL = "https://www.wasenderapi.com/api/send-message";
const PLACEHOLDER = "REPLACE_ME";

export async function sendWhatsAppText(to: string, text: string): Promise<boolean> {
  const apiKey = process.env.WASENDER_API_KEY?.trim();
  if (!apiKey || apiKey === PLACEHOLDER) {
    console.error("WASENDER_API_KEY is not configured");
    return false;
  }

try {
    const res = await fetch(SEND_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ to, text }),
      signal: AbortSignal.timeout(10_000),
    });

if (!res.ok) {
      console.error(`WasenderAPI send failed with status ${res.status}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error("WasenderAPI send error", err instanceof Error ? err.name : "unknown");
    return false;
  }
}
