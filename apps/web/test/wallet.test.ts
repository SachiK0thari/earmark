import { expect, it } from "vitest";
import { UserRejectedRequestError } from "viem";
import { grantAccountOnChain, switchToChain, walletError } from "../src/lib/wallet.ts";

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

it.each<[string, boolean, boolean, string[], number]>([
  ["asks for the account on a network it has just added", true, false, ["wallet_switchEthereumChain", "wallet_addEthereumChain", "wallet_switchEthereumChain", "wallet_requestPermissions"], 1],
  ["carries on when that is refused: the first signature asks again", true, true, ["wallet_switchEthereumChain", "wallet_addEthereumChain", "wallet_switchEthereumChain", "wallet_requestPermissions"], 1],
  ["asks for nothing more when the network was already there", false, false, ["wallet_switchEthereumChain"], 0],
])("%s", async (_, missing, refuses, expected, told) => {
  const asked: string[] = [];
  let notices = 0;
  const wallet = {
    request: async ({ method }: { method: string }) => {
      asked.push(method);
      if (missing && asked.length === 1) throw { code: 4902 };
      if (refuses && method === "wallet_requestPermissions") throw { code: 4001 };
      return null;
    },
  } as never;
  await switchToChain(wallet, () => void notices++);
  expect(asked).toEqual(expected);
  expect(notices).toBe(told);
});
