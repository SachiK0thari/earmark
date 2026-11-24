import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Providers } from "@/components/app/Providers";

export const metadata: Metadata = { title: "Your envelopes" };

export default function AppLayout({ children }: { children: ReactNode }) {
  return <Providers>{children}</Providers>;
}
