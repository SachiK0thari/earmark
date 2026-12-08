import type { Metadata, Viewport } from "next";
import { Instrument_Sans, Spline_Sans_Mono } from "next/font/google";
import type { ReactNode } from "react";
import { Footer, Header } from "@/components/Frame";
import { themeScript } from "@/lib/theme";
import "./globals.css";

const sans = Instrument_Sans({ subsets: ["latin"], variable: "--font-sans-face", display: "swap" });
const mono = Spline_Sans_Mono({ subsets: ["latin"], variable: "--font-mono-face", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Earmark: task budgets for AI agents", template: "%s · Earmark" },
  description: "Give an agent one task and one sealed budget. The contract refuses everything else, and the change comes back.",
};
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#eef2f6" },
    { media: "(prefers-color-scheme: dark)", color: "#0d1422" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // Extensions write attributes on <html> before React starts. Only this element's own attributes are excused.
    <html lang="en" className={`${sans.variable} ${mono.variable}`} suppressHydrationWarning>
      <head>
        {/* Sets data-theme before first paint so a dark-mode reader never sees a light flash. */}
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        {/* Dark Reader's own opt-out: the outcome colours carry meaning, so it should not recolour them. */}
        <meta name="darkreader-lock" />
      </head>
      <body className="min-h-dvh text-base leading-relaxed">
        <Header />
        {children}
        <Footer />
      </body>
    </html>
  );
}
