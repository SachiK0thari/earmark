import { ButtonLink, Shell } from "@/components/ui";

export default function NotFound() {
  return (
    <Shell>
      <h1 className="text-2xl font-bold">No such envelope or page</h1>
      <p className="mt-2 text-soft">Envelopes are numbered from 1. Check the number, or pick one from the list.</p>
      <ButtonLink href="/#recent" className="mt-4">See recent statements</ButtonLink>
    </Shell>
  );
}
