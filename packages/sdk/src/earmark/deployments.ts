import type { Address } from "viem";

/** Earmark deployments by chain id. The local fork copies Aevum's state, so it shares the address. */
export const earmarkDeployments: Record<number, { address: Address; deployBlock: bigint }> = {
  44005: { address: "0x2649c049603c218deD74fA88c868F6a5a3F784C8", deployBlock: 3_945_737n },
  440050: { address: "0x2649c049603c218deD74fA88c868F6a5a3F784C8", deployBlock: 3_945_737n },
};
