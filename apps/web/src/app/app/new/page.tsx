import type { Metadata } from "next";
import { NewEnvelope } from "@/components/app/NewEnvelope";
import { Shell } from "@/components/ui";

export const metadata: Metadata = { title: "New envelope" };

export default function Page() {
  return (
    <Shell>
      <NewEnvelope />
    </Shell>
  );
}
