import { Shell, Skeleton } from "@/components/ui";

export default function Loading() {
  return (
    <Shell className="flex flex-col gap-6">
      <p role="status" className="text-soft">Reading the contract…</p>
      <Skeleton className="h-56" />
      <Skeleton className="h-36" />
      <Skeleton className="h-64" />
    </Shell>
  );
}
