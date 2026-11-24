"use client";
import { Button, Shell } from "@/components/ui";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <Shell>
      <h1 className="text-2xl font-bold">The chain did not answer</h1>
      <p className="mt-2 text-soft">The statement is safe on chain; it could not be read just now.</p>
      <Button className="mt-4" onClick={reset}>Try again</Button>
    </Shell>
  );
}
