"use client";
import Link from "next/link";
import type { Statement as Data } from "@/lib/statement";
import { Statement } from "./Statement";

export function PublicStatement({ initial }: { initial: Data }) {
  return (
    <>
      <Statement initial={initial} />
      {initial.status !== "Closed" && (
        <p className="mt-6 text-[15px] text-soft">
          Is this yours? <Link className="link" href={`/app/e/${initial.id}`}>Manage envelope {initial.id}</Link>.
        </p>
      )}
    </>
  );
}
