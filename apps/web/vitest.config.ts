import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const resolve = { alias: { "server-only": fileURLToPath(new URL("test/server-only.ts", import.meta.url)), "@": fileURLToPath(new URL("src", import.meta.url)) } };
export default defineConfig({
  test: {
    projects: [
      { resolve, test: { name: "unit", include: ["test/*.test.ts"] } },
      // Needs Foundry's anvil and the public RPC. Spends nothing.
      { resolve, test: { name: "fork", include: ["test/fork/*.test.ts"], testTimeout: 180_000, hookTimeout: 180_000 } },
    ],
  },
});
