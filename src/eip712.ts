/**
 * EIP-712 domain / message schemas / digest / signature recovery for RocketDash
 * governance (plan §7.1). Pure — the only dependency is viem. Shared by the API
 * sequencer, the public verifier, and (later) the frontend.
 */
import { hashTypedData, recoverTypedDataAddress, type TypedDataDomain } from "viem";

export type GovNetwork = "mainnet" | "hoodi";

export const DOMAIN_NAME = "RocketDash Governance";
export const DOMAIN_VERSION = "1";
export const DEPLOYMENT_ID = "rocketdash-gov-v1";

// Hoodi chainId verified = 560048 (plan D13).
export const CHAIN_IDS: Record<GovNetwork, number> = { mainnet: 1, hoodi: 560048 };

export type GovMessageKind =
  | "Vote"
  | "Proposal"
  | "DeleteProposal"
  | "AdminRead"
  | "GrantAdmin"
  | "RevokeAdmin";

// Message type schemas (must match the frontend's signed typed-data exactly).
export const GOV_TYPES: Record<GovMessageKind, { name: string; type: string }[]> = {
  Vote: [
    { name: "network", type: "string" },
    { name: "deploymentId", type: "string" },
    { name: "proposalId", type: "string" },
    { name: "choice", type: "string" },
    { name: "reason", type: "string" },
    { name: "app", type: "string" },
    { name: "timestamp", type: "uint64" },
  ],
  Proposal: [
    { name: "network", type: "string" },
    { name: "deploymentId", type: "string" },
    { name: "title", type: "string" },
    { name: "body", type: "string" },
    { name: "discussion", type: "string" },
    { name: "voteType", type: "string" },
    { name: "choicesJson", type: "string" },
    { name: "start", type: "uint64" },
    { name: "end", type: "uint64" },
    { name: "snapshotBlock", type: "uint64" },
    { name: "quorumBps", type: "uint32" },
    { name: "app", type: "string" },
    { name: "timestamp", type: "uint64" },
  ],
  DeleteProposal: [
    { name: "network", type: "string" },
    { name: "deploymentId", type: "string" },
    { name: "proposalId", type: "string" },
    { name: "timestamp", type: "uint64" },
  ],
  AdminRead: [
    { name: "network", type: "string" },
    { name: "deploymentId", type: "string" },
    { name: "purpose", type: "string" },
    { name: "timestamp", type: "uint64" },
  ],
  GrantAdmin: [
    { name: "network", type: "string" },
    { name: "deploymentId", type: "string" },
    { name: "target", type: "string" },
    { name: "role", type: "string" },
    { name: "label", type: "string" },
    { name: "nonce", type: "uint64" },
    { name: "timestamp", type: "uint64" },
  ],
  RevokeAdmin: [
    { name: "network", type: "string" },
    { name: "deploymentId", type: "string" },
    { name: "target", type: "string" },
    { name: "nonce", type: "uint64" },
    { name: "timestamp", type: "uint64" },
  ],
};

export function buildDomain(network: GovNetwork): TypedDataDomain {
  return { name: DOMAIN_NAME, version: DOMAIN_VERSION, chainId: CHAIN_IDS[network] };
}

/** True iff a client-provided domain object matches the expected domain for `network`. */
export function domainMatches(clientDomain: unknown, network: GovNetwork): boolean {
  if (typeof clientDomain !== "object" || clientDomain === null) return false;
  const d = clientDomain as Record<string, unknown>;
  const chainId = typeof d.chainId === "string" ? Number(d.chainId) : d.chainId;
  return (
    d.name === DOMAIN_NAME &&
    String(d.version) === DOMAIN_VERSION &&
    chainId === CHAIN_IDS[network]
  );
}

// Coerce integer-typed fields to bigint so the typed-data encoding is deterministic
// regardless of whether the client sent a number or a numeric string.
function normalizeMessage(kind: GovMessageKind, message: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const { name, type } of GOV_TYPES[kind]) {
    const v = message[name];
    if (type.startsWith("uint") || type.startsWith("int")) {
      out[name] = BigInt(v as string | number | bigint);
    } else {
      out[name] = v ?? "";
    }
  }
  return out;
}

function typedDataArgs(kind: GovMessageKind, network: GovNetwork, message: Record<string, unknown>) {
  return {
    domain: buildDomain(network),
    types: { [kind]: GOV_TYPES[kind] } as Record<string, { name: string; type: string }[]>,
    primaryType: kind,
    message: normalizeMessage(kind, message),
  } as const;
}

/** EIP-712 digest (hex) of a typed message. Synchronous. */
export function hashGovMessage(kind: GovMessageKind, network: GovNetwork, message: Record<string, unknown>): string {
  return hashTypedData(typedDataArgs(kind, network, message) as any);
}

/** proposal_id = EIP-712 digest of the Proposal envelope (content-addressed, plan D3). */
export function computeProposalId(network: GovNetwork, message: Record<string, unknown>): string {
  return hashGovMessage("Proposal", network, message);
}

/** Recover the signer of a gov message. Returns a lowercased 0x address. */
export async function recoverGovSigner(
  kind: GovMessageKind,
  network: GovNetwork,
  message: Record<string, unknown>,
  signature: string
): Promise<string> {
  const addr = await recoverTypedDataAddress({
    ...(typedDataArgs(kind, network, message) as any),
    signature: signature as `0x${string}`,
  });
  return addr.toLowerCase();
}
