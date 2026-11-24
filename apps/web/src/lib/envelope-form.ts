/** Turns the "new envelope" form into contract arguments, and the arguments into a sentence the owner can check. */
import { getAddress, isAddress, isAddressEqual, zeroHash, type Address, type Hex } from "viem";
import { resourceIdFor, taskHashFor, type Scope } from "@earmark/sdk/earmark";
import { formatTusd8, parseTusd8 } from "@earmark/sdk/tusd8";

export const MAX_DAYS = 30;
export const MAX_TASK = 280;

export interface FormScope {
  payee: string;
  /** Who this is, for the summary. */
  payeeName: string;
  /** The resource's address, or "" for anything this payee sells. */
  url: string;
  /** For the summary, e.g. "Weather". */
  title: string;
}

export interface EnvelopeForm {
  task: string;
  agent: string;
  budget: string;
  maxPerPayment: string;
  /** "" means payments never wait for the owner. */
  approvalThreshold: string;
  hours: number;
  scopes: FormScope[];
}

export type FormErrors = Partial<Record<keyof EnvelopeForm, string>>;

export interface OpenArgs {
  agent: Address;
  taskHash: Hex;
  budget: bigint;
  maxPerPayment: bigint;
  approvalThreshold: bigint;
  expiresAt: bigint;
  scopes: Scope[];
  taskURI: string;
}

const amount = (text: string): bigint | undefined => {
  try {
    const v = parseTusd8(text.trim());
    return v > 0n ? v : undefined;
  } catch {
    return undefined;
  }
};
const AMOUNT_HELP = "Enter an amount such as 0.05, with at most 6 decimals.";

export function buildOpen(f: EnvelopeForm, owner: Address, nowSeconds: number): { args: OpenArgs } | { errors: FormErrors } {
  const errors: FormErrors = {};
  const task = f.task.trim();
  if (!task) errors.task = "Say what the agent is meant to do.";
  else if (task.length > MAX_TASK) errors.task = `Keep it under ${MAX_TASK} characters.`;
  // A lone surrogate has no UTF-8 form, so its hash could never be checked.
  else if (/\p{Surrogate}/u.test(task)) errors.task = "The task contains a character that cannot be stored.";

  const agent = f.agent.trim();
  if (!isAddress(agent)) errors.agent = "Enter the agent's address, or create a new agent key.";
  else if (isAddressEqual(agent, owner)) errors.agent = "The agent must be a different address from yours.";

  const budget = amount(f.budget);
  if (budget === undefined) errors.budget = AMOUNT_HELP;
  const maxPerPayment = amount(f.maxPerPayment);
  if (maxPerPayment === undefined) errors.maxPerPayment = AMOUNT_HELP;
  else if (budget !== undefined && maxPerPayment > budget) errors.maxPerPayment = "The limit per payment cannot be above the budget.";
  let approvalThreshold = 0n;
  if (f.approvalThreshold.trim() !== "") {
    const t = amount(f.approvalThreshold);
    if (t === undefined) errors.approvalThreshold = AMOUNT_HELP;
    else approvalThreshold = t;
  }
  if (!Number.isFinite(f.hours) || f.hours <= 0 || f.hours > MAX_DAYS * 24) errors.hours = `Choose between one hour and ${MAX_DAYS} days.`;

  const scopes: Scope[] = [];
  if (f.scopes.length === 0) errors.scopes = "Choose at least one thing the agent may buy.";
  if (f.scopes.length > 32) errors.scopes = "Choose at most 32.";
  for (const s of f.scopes) {
    if (!isAddress(s.payee)) {
      errors.scopes = `${s.payeeName || "A merchant"}: the payee is not an address.`;
      continue;
    }
    try {
      if (s.url !== "" && !/^https?:\/\//.test(s.url)) throw new Error();
      scopes.push({ payee: getAddress(s.payee), resourceId: s.url === "" ? zeroHash : resourceIdFor(s.url) });
    } catch {
      errors.scopes = `"${s.url}" is not a web address.`;
    }
  }
  if (Object.keys(errors).length > 0) return { errors };
  return {
    args: {
      agent: getAddress(agent), taskHash: taskHashFor(task), budget: budget!, maxPerPayment: maxPerPayment!, approvalThreshold,
      // A minute of slack on the longest choice, which the contract would refuse if its clock is a little behind.
      expiresAt: BigInt(nowSeconds + Math.min(Math.round(f.hours * 3600), MAX_DAYS * 86_400 - 60)), scopes, taskURI: `data:text/plain,${encodeURIComponent(task)}`,
    },
  };
}

/** Built from the arguments that will be sent, not from what was typed. `names` only labels them. */
export function summarise(a: OpenArgs, names: FormScope[], when: (seconds: number) => string): string {
  const task = decodeURIComponent(a.taskURI.slice("data:text/plain,".length));
  const label = (s: Scope) => {
    const n = names.find((x) => isAddress(x.payee) && isAddressEqual(x.payee, s.payee) && (s.resourceId === zeroHash ? x.url === "" : x.url !== "" && resourceIdFor(x.url) === s.resourceId));
    const at = n?.payeeName || `${s.payee.slice(0, 6)}…${s.payee.slice(-4)}`;
    return s.resourceId === zeroHash ? `anything at ${at}` : `${n?.title || n?.url || "one resource"} at ${at}`;
  };
  const list = a.scopes.map(label);
  const things = list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
  const approval = a.approvalThreshold > 0n && a.approvalThreshold < a.maxPerPayment ? ` A payment above ${formatTusd8(a.approvalThreshold)} waits for you.` : "";
  return `For the task “${task}”, the agent ${a.agent.slice(0, 6)}…${a.agent.slice(-4)} may spend up to ${formatTusd8(a.budget)} tUSD8, at most ${formatTusd8(a.maxPerPayment)} per payment, only on ${things}, until ${when(Number(a.expiresAt))}.${approval} Unspent money returns when the task closes.`;
}
