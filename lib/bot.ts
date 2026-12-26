const WELCOME = `WELCOME TO VENX DATA BOT

Affordable data bundles, convenient ordering and reliable order tracking.

Select a service:

1. Buy Data
2. Check My Order
3. Available Networks
4. Contact Admin`;

export function replyFor(text: string): string {
  const t = text.trim().toLowerCase();
  if (["1", "2", "3", "4"].includes(t)) {
    return "That option is coming soon. Reply MENU to see the options again.";
  }
  return WELCOME;
}
