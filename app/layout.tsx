import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Venx Data Bot",
  description: "WhatsApp data-reseller bot",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
