import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Manage } from "@/components/app/Manage";
import { Shell } from "@/components/ui";
import { isEnvelopeId, statement } from "@/lib/server/statements";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  return { title: isEnvelopeId(id) ? `Manage envelope ${id}` : "Not found" };
}

export default async function Page({ params }: Props) {
  const { id } = await params;
  // A new envelope may not have reached the node that answers yet.
  let s = isEnvelopeId(id) ? await statement(id) : undefined;
  for (let i = 0; !s && i < 3 && isEnvelopeId(id); i++) {
    await new Promise((r) => setTimeout(r, 1_500));
    s = await statement(id);
  }
  if (!s) notFound();
  return (
    <Shell>
      <Manage initial={s} />
    </Shell>
  );
}
