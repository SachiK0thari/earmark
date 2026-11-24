import type { Metadata, Viewport } from "next";
import { Instrument_Sans, Spline_Sans_Mono } from "next/font/google";
import type { ReactNode } from "react";
import { Footer, Header } from "@/components/Frame";
import "./globals.css";

const sans = Instrument_Sans({ subsets: ["latin"], variable: "--font-sans-face", display: "swap" });
const mono = Spline_Sans_Mono({ subsets: ["latin"], variable: "--font-mono-face", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Earmark: task budgets for AI agents", template: "%s · Earmark" },
  description: "Give an agent one task and one sealed budget. The contract refuses everything else, and the change comes back.",
};
export const viewport: Viewport = { themeColor: "#eef2f6" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body className="min-h-dvh text-base leading-relaxed">
        <Header />
        {children}
        <Footer />
      </body>
    </html>
  );
}
