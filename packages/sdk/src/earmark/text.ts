import { findCause, findCode, isViemError } from "../chain/index.ts";
import { formatTusd8 } from "../tusd8/index.ts";

// Order matches the enums in IEarmark.sol.
export const REASONS = [
  "None",
  "EnvelopeNotOpen",
  "OwnerFrozen",
  "EnvelopeExpired",
  "IntentExpired",
  "ZeroAmount",
  "NotInScope",
  "ExceedsPerPayment",
  "ExceedsBudget",
  "TransferFailed",
  "RejectedByOwner",
] as const;
export type Reason = (typeof REASONS)[number];

export const INTENT_STATUSES = ["None", "Paid", "Refused", "Queued", "Rejected"] as const;
export type IntentStatus = (typeof INTENT_STATUSES)[number];

export const ENVELOPE_STATUSES = ["None", "Open", "Closed"] as const;
export type EnvelopeStatus = (typeof ENVELOPE_STATUSES)[number];

/** Enum value for a raw on-chain number. Throws on a value this SDK does not know. */
export function fromEnum<const T extends readonly string[]>(names: T, index: number): T[number] {
  const name = names[index];
  if (name === undefined) throw new Error(`Unknown enum value ${index}`);
  return name;
}

export interface ReasonContext {
  /** What was being bought, e.g. "/api/leads". */
  resource?: string;
  amount?: bigint;
  maxPerPayment?: bigint;
  remaining?: bigint;
}

const usd = (v: bigint) => `${formatTusd8(v)} tUSD8`;

/** A refusal in plain language. */
export function reasonText(reason: Reason, c: ReasonContext = {}): string {
  switch (reason) {
    case "None":
      return "Accepted.";
    case "EnvelopeNotOpen":
      return "Refused: this task's envelope is closed.";
    case "OwnerFrozen":
      return "Refused: the owner has frozen all payments.";
    case "EnvelopeExpired":
      return "Refused: this task's envelope has expired.";
    case "IntentExpired":
      return "Refused: the signed payment expired before it was submitted.";
    case "ZeroAmount":
      return "Refused: the amount is zero.";
    case "NotInScope":
      return `Refused: ${c.resource ?? "this resource"} is not in this task's envelope.`;
    case "ExceedsPerPayment":
      return `Refused: ${c.amount !== undefined ? usd(c.amount) : "the amount"} is above the limit per payment${c.maxPerPayment !== undefined ? ` (${usd(c.maxPerPayment)})` : ""}.`;
    case "ExceedsBudget":
      return `Refused: not enough budget left${c.remaining !== undefined ? ` (${usd(c.remaining)} remaining)` : ""}.`;
    case "TransferFailed":
      return "Refused: the token transfer failed (paused token or blocked recipient). Nothing was spent.";
    case "RejectedByOwner":
      return "Rejected by the owner.";
  }
}

const ERROR_TEXT: Record<string, string> = {
  TokenHasNoCode: "The token address has no contract.",
  ZeroAddress: "An address is missing.",
  ZeroAmount: "The amount must be more than zero.",
  InsufficientFreeBalance: "Not enough tUSD8 in your Earmark balance. Deposit first.",
  InvalidAgent: "The agent must be a different address from the owner.",
  InvalidBudget: "The budget must be more than zero.",
  InvalidMaxPerPayment: "The limit per payment must be above zero and within the budget.",
  InvalidExpiry: "The expiry must be in the future and at most 30 days away.",
  TooManyScopes: "Too many allowed resources (the most is 32).",
  NotEnvelopeOwner: "Only the envelope's owner can do this.",
  NotAuthorizedToClose: "Only the owner or agent can close this envelope before it expires.",
  EnvelopeNotOpen: "This envelope is closed.",
  EnvelopeExpired: "This envelope has expired.",
  IntentAlreadyUsed: "This payment was already submitted.",
  BadSignature: "The signature is not from this envelope's agent.",
  NotQueued: "This payment is not waiting for approval.",
  InsufficientGas: "The transaction was sent with too little gas. Nothing was recorded.",
  IntentNotYetValid: "This payment is not valid yet. Nothing was recorded.",
  DepositFailed: "The deposit moved no tokens.",
};

// Token failures are matched by revert string, after web/src/lib/errors.ts in qday-io/aevum-starter-kit
// @ e87bcff (MIT, PQA Labs), with the strings probed on the real tUSD8 (docs/DECISIONS.md).
const TOKEN_TEXT: [RegExp, string][] = [
  [/invalid signature/i, "The signature does not match this deposit. Sign again."],
  [/used or canceled/i, "This deposit authorization was already used."],
  [/expired/i, "The authorization expired before it was submitted. Nothing was charged. Sign again."],
  [/caller must be the payee/i, "This authorization can only be submitted by the contract it names."],
  [/exceeds balance|insufficient/i, "Not enough tUSD8 in the wallet."],
  [/allowance/i, "The token approval is too low. Approve again."],
  [/blacklisted/i, "The token issuer has blocked this address."],
  [/paused/i, "The token is paused by its issuer."],
];

/** Any wallet, RPC or revert error as one sentence a user can act on. */
export function explain(error: unknown): string {
  if (findCode(error, 4001) || findCause(error, "UserRejectedRequestError")) return "You cancelled the request in your wallet. Nothing was sent.";
  if (findCode(error, 4100)) return "Your wallet refused to let this site use this account. Unlock it, disconnect this site in the wallet, connect again and retry. Nothing was sent.";
  if (!isViemError(error)) return error instanceof Error ? error.message : "Something went wrong. Try again.";
  const revert = findCause(error, "ContractFunctionRevertedError") as { data?: { errorName?: string }; reason?: string } | undefined;
  if (revert) {
    const known = ERROR_TEXT[revert.data?.errorName ?? ""];
    if (known) return known;
    const reason = revert.reason ?? "";
    for (const [pattern, text] of TOKEN_TEXT) if (pattern.test(reason)) return text;
    if (reason) return reason;
  }
  if (/insufficient funds/i.test(error.message)) return "Not enough tQDAY for gas.";
  return error.shortMessage;
}
