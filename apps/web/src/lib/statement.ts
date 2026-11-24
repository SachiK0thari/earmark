/** The statement of one envelope, as the server sends it. Amounts are base-unit strings, times are seconds. */
import { formatUnits, type Address, type Hash, type Hex } from "viem";
import type { IntentStatus, Reason } from "@earmark/sdk/earmark";

export interface Proof {
  transaction: Hash;
  logIndex: number;
  block: string;
  at: number;
  /** The node's finalized tag has passed this block. */
  final: boolean;
  /** When this server first saw it final. Absent until then. */
  finalAt?: number;
}

export interface ResourceName {
  path: string;
  origin: string;
  title?: string;
}

export interface StatementRow {
  digest: Hex;
  status: Exclude<IntentStatus, "None">;
  reason: Reason;
  /** One plain sentence. */
  text: string;
  amount: string;
  payee: Address;
  /** Set when the payee is the merchant this site is configured with. */
  payeeName?: string;
  resourceId: Hex;
  resource?: ResourceName;
  quoteHash: Hex;
  first: Proof;
  /** The owner's decision, for a payment that was queued. */
  decision?: Proof;
}

export interface StatementScope {
  payee: Address;
  payeeName?: string;
  resourceId: Hex;
  resource?: ResourceName;
  anyResource: boolean;
  allowed: boolean;
}

export interface Statement {
  chainId: number;
  earmark: Address;
  token: Address;
  decimals: number;
  id: string;
  readAtBlock: string;
  readAt: number;
  finalizedBlock: string;
  owner: Address;
  agent: Address;
  task: { hash: Hex; text?: string };
  status: "Open" | "Expired" | "Closed";
  frozen: boolean;
  openedAt: number;
  expiresAt: number;
  maxPerPayment: string;
  approvalThreshold: string;
  totals: { setAside: string; spent: string; refused: string; returned: string; remaining: string; waiting: string };
  scopes: StatementScope[];
  rows: StatementRow[];
  opened: Proof & { amount: string };
  topUps: (Proof & { amount: string })[];
  closed?: Proof & { refunded: string; by: Address };
}

export const usd = (baseUnits: string | bigint, decimals = 6): string => formatUnits(BigInt(baseUnits), decimals);

/** True once nothing in the statement can change any more, finality included. */
export const isSettled = (s: Statement): boolean => s.status === "Closed" && s.closed?.final === true && s.rows.every((r) => r.status !== "Queued" && (r.decision ?? r.first).final);

const COLUMNS = [
  "kind", "status", "reason", "intent_digest", "amount_base_units", "decimals", "chain_id", "token_address", "transaction_hash", "log_index",
  "block_number", "payer", "agent", "payee", "resource", "first_seen_time", "final_time", "decision_transaction_hash", "decision_log_index", "decision_block_number",
] as const;
export type ExportRow = Record<(typeof COLUMNS)[number], string | number | null>;

const iso = (seconds: number | undefined) => (seconds === undefined ? null : new Date(seconds * 1000).toISOString());

/**
 * One row per thing that happened, in chain order. Fields follow QDay's guide to accepting stablecoin payments
 * (17 Nov 2026): the transaction hash and log index are the idempotency key, and seen and final are separate.
 */
export function exportRows(s: Statement): ExportRow[] {
  const row = (kind: string, p: Proof, over: Partial<ExportRow>): ExportRow => ({
    kind, status: "", reason: "", intent_digest: "", amount_base_units: "0", decimals: s.decimals, chain_id: s.chainId, token_address: s.token,
    transaction_hash: p.transaction, log_index: p.logIndex, block_number: p.block, payer: s.owner, agent: s.agent, payee: "", resource: "",
    first_seen_time: iso(p.at), final_time: iso(p.finalAt), decision_transaction_hash: "", decision_log_index: null, decision_block_number: null, ...over,
  });
  const rows = [
    row("opened", s.opened, { amount_base_units: s.opened.amount }),
    ...s.topUps.map((t) => row("topped_up", t, { amount_base_units: t.amount })),
    ...s.rows.map((r) =>
      row("payment", r.first, {
        status: r.status,
        reason: r.reason === "None" ? "" : r.reason,
        intent_digest: r.digest,
        amount_base_units: r.amount,
        payee: r.payee,
        resource: r.resource ? r.resource.origin + r.resource.path : r.resourceId,
        // A queued payment is final when the decision on it is.
        final_time: iso((r.decision ?? r.first).finalAt),
        ...(r.decision && { decision_transaction_hash: r.decision.transaction, decision_log_index: r.decision.logIndex, decision_block_number: r.decision.block }),
      })),
    ...(s.closed ? [row("closed_and_refunded", s.closed, { amount_base_units: s.closed.refunded, payee: s.owner })] : []),
  ];
  return rows.sort((a, b) => Number(BigInt(a.block_number!) - BigInt(b.block_number!)) || Number(a.log_index) - Number(b.log_index));
}

/** RFC 4180. A value that a spreadsheet would run as a formula is prefixed with a quote. */
export function toCsv(rows: ExportRow[]): string {
  const cell = (v: string | number | null) => {
    let t = v === null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
    return /[",\r\n]/.test(t) ? `"${t.replaceAll('"', '""')}"` : t;
  };
  return [COLUMNS.join(","), ...rows.map((r) => COLUMNS.map((c) => cell(r[c])).join(","))].join("\r\n") + "\r\n";
}
