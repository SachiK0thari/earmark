import { Dashboard } from "@/components/app/Dashboard";
import { Shell } from "@/components/ui";

export default function Page() {
  return (
    <Shell>
      <h1 className="sr-only">Your envelopes</h1>
      <Dashboard />
    </Shell>
  );
}
