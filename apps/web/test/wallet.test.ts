import { expect, it } from "vitest";
import { UserRejectedRequestError } from "viem";
import { grantAccountOnChain, walletError } from "../src/lib/wallet.ts";

it.each<[string, unknown, RegExp]>([
  ["a plain-object rejection", { code: 4001, message: "User rejected" }, /You cancelled/],
  ["a request already open", { code: -32002, message: "Request of type ... already pending" }, /already has a request open/],
  ["any other plain object", { code: -32603, message: "nope" }, /^nope$/],
  ["an empty object", {}, /did not say/],
  ["nothing", undefined, /did not say/],
  ["a viem error", new UserRejectedRequestError(new Error("x")), /You cancelled/],
  ["a plain error", new Error("Connect your wallet first."), /Connect your wallet/],
])("explains %s", (_, error, text) => expect(walletError(error)).toMatch(text));

it("grants the account on our chain, and falls back for wallets that do not know per-network permissions", async () => {
  const asked: object[] = [];
  const wallet = (refuse?: object) => ({
    request: async ({ params }: { params: [object] }) => {
      asked.push(params[0]);
      if (refuse && asked.length === 1) throw refuse;
      return [];
    },
  }) as never;
  await grantAccountOnChain(wallet());
  expect(asked).toEqual([{ eth_accounts: {}, "endowment:permitted-chains": { caveats: [{ type: "restrictNetworkSwitching", value: ["0xabe5"] }] } }]);
  asked.length = 0;
  await grantAccountOnChain(wallet({ code: -32602 }));
  expect(asked.at(-1)).toEqual({ eth_accounts: {} });
  asked.length = 0;
  await expect(grantAccountOnChain(wallet({ code: 4001 }))).rejects.toEqual({ code: 4001 });
  expect(asked).toHaveLength(1);
});
