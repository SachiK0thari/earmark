import { expect, it } from "vitest";
import { UserRejectedRequestError } from "viem";
import { walletError } from "../src/lib/wallet.ts";

it.each<[string, unknown, RegExp]>([
  ["a plain-object rejection", { code: 4001, message: "User rejected" }, /You cancelled/],
  ["a request already open", { code: -32002, message: "Request of type ... already pending" }, /already has a request open/],
  ["any other plain object", { code: -32603, message: "nope" }, /^nope$/],
  ["an empty object", {}, /did not say/],
  ["nothing", undefined, /did not say/],
  ["a viem error", new UserRejectedRequestError(new Error("x")), /You cancelled/],
  ["a plain error", new Error("Connect your wallet first."), /Connect your wallet/],
])("explains %s", (_, error, text) => expect(walletError(error)).toMatch(text));
