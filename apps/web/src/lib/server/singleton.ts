import "server-only";

/** One value per process. Next.js bundles routes separately, so a module-level variable would exist several times. */
export function singleton<T>(name: string, make: () => T): T {
  const store = ((globalThis as Record<symbol, unknown>)[Symbol.for("earmark.web")] ??= new Map()) as Map<string, unknown>;
  if (!store.has(name)) store.set(name, make());
  return store.get(name) as T;
}
