import "server-only";
import { getAddress, isAddress, isAddressEqual, type Address, type Hex } from "viem";
import { caip2 } from "@earmark/sdk/chain";
import { resourceIdFor } from "@earmark/sdk/earmark";
import { chain, EARMARK } from "../config";
import type { ResourceName } from "../statement";
import { singleton } from "./singleton";

export interface CatalogItem {
  path: string;
  url: string;
  resourceId: Hex;
  price: string;
  title: string;
  description: string;
}

export interface Catalog {
  merchant: string;
  origin: string;
  payTo: Address;
  resources: CatalogItem[];
}

export const merchantUrl = () => process.env.MERCHANT_PUBLIC_URL?.trim() || "http://localhost:4021";

/** The configured merchant's catalogue, or undefined while it cannot be reached or does not match this chain. */
export async function catalog(): Promise<Catalog | undefined> {
  const cache = singleton("catalog", () => ({ at: 0, value: Promise.resolve<Catalog | undefined>(undefined) }));
  if (Date.now() - cache.at > 30_000) {
    cache.at = Date.now();
    const last = cache.value;
    cache.value = fetchCatalog().catch(() => last);
  }
  return cache.value;
}

async function fetchCatalog(): Promise<Catalog> {
  const origin = new URL(merchantUrl()).origin;
  const res = await fetch(`${origin}/api/catalog`, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(6_000) });
  const body = (await res.json()) as { merchant: string; network: string; earmark: string; payTo: string; resources: Omit<CatalogItem, "resourceId" | "url">[] };
  if (!res.ok || body.network !== caip2(chain.id) || !isAddress(body.earmark) || !isAddressEqual(body.earmark, EARMARK)) throw new Error("The merchant is not on this chain and contract");
  return {
    merchant: String(body.merchant).slice(0, 60),
    origin,
    payTo: getAddress(body.payTo),
    // Ids are computed here, not taken from the merchant: they decide what an envelope allows.
    resources: body.resources.slice(0, 32).map((r) => {
      const url = new URL(r.path, origin);
      if (url.origin !== origin || !/^\d{1,30}$/.test(r.price)) throw new Error("The merchant's catalogue is malformed");
      return { path: url.pathname, url: origin + url.pathname, resourceId: resourceIdFor(url), price: r.price, title: String(r.title).slice(0, 60), description: String(r.description).slice(0, 200) };
    }),
  };
}

// A resource id is a hash, so it can only be named by guessing what was hashed. These are the demo merchant's paths,
// and the origins it has been run at; they keep old statements readable when the merchant is down or has moved.
const KNOWN_PATHS: [string, string][] = [["/api/weather", "Weather"], ["/api/fx", "FX"], ["/api/leads", "Sales leads"], ["/api/report", "Market report"]];
const KNOWN_ORIGINS = ["http://localhost:4021"];

export async function resourceNames(): Promise<Map<Hex, ResourceName>> {
  const c = await catalog();
  const names = new Map<Hex, ResourceName>();
  const extra = (process.env.KNOWN_MERCHANT_ORIGINS ?? "").split(",").map((o) => o.trim()).filter((o) => /^https?:\/\/[^/]+$/.test(o));
  for (const origin of [...KNOWN_ORIGINS, ...extra, new URL(merchantUrl()).origin]) {
    for (const [path, title] of KNOWN_PATHS) names.set(resourceIdFor(origin + path), { path, origin, title });
  }
  for (const r of c?.resources ?? []) names.set(r.resourceId, { path: r.path, origin: c!.origin, title: r.title });
  return names;
}

/** Addresses this site can name: the configured merchant's, from its catalogue or from the owner's own setting. */
export async function payeeNames(): Promise<Map<string, string>> {
  const c = await catalog();
  const names = new Map<string, string>();
  const configured = process.env.MERCHANT_PAYEE_ADDRESS?.trim();
  if (configured && isAddress(configured)) names.set(configured.toLowerCase(), "Earmark demo merchant");
  if (c) names.set(c.payTo.toLowerCase(), c.merchant);
  return names;
}
