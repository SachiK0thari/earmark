/** Reads the newest statements once at start, so that the first visitor does not wait for them. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { recentStatements } = await import("./lib/server/recent");
  void recentStatements(8).catch(() => {});
}
