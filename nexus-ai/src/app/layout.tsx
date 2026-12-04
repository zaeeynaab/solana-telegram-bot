import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "NEXUS AI", template: "%s · NEXUS AI" },
  description: "Autonomous Web3 client acquisition and outreach assistant",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0b0d17" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
