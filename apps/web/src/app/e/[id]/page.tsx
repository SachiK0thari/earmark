import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicStatement } from "@/components/PublicStatement";
import { Shell } from "@/components/ui";
import { isEnvelopeId, statement } from "@/lib/server/statements";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  return { title: isEnvelopeId(id) ? `Envelope ${id}` : "Not found" };
}

export default async function Page({ params }: Props) {
  const { id } = await params;
  const s = isEnvelopeId(id) ? await statement(id) : undefined;
  if (!s) notFound();
  return (
    <Shell>
      <PublicStatement initial={s} />
    </Shell>
  );
}
