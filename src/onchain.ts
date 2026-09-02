import { createPublicClient, http, isAddress, type Address } from "viem";
import type { AuditBundleV1 } from "./verify";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

const votingAbi = [
  {
    type: "function",
    name: "getVotingPower",
    stateMutability: "view",
    inputs: [{ name: "node", type: "address" }, { name: "block", type: "uint32" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "getDelegate",
    stateMutability: "view",
    inputs: [{ name: "node", type: "address" }, { name: "block", type: "uint32" }],
    outputs: [{ name: "", type: "address" }],
  },
] as const;

const signerAbi = [
  {
    type: "function",
    name: "nodeToSigner",
    stateMutability: "view",
    inputs: [{ name: "node", type: "address" }],
    outputs: [{ name: "", type: "address" }],
  },
] as const;

export interface OnchainVerificationResult {
  ok: boolean;
  rpcUrl: string;
  blockNumber: number;
  checkedPowerRows: number;
  checkedSignerRows: number;
  checkedVotersWithoutOwnPower: number;
  errors: string[];
}

function briefError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/archive requests require/i.test(message)) return "RPC does not provide archive state at the snapshot block";
  return message.split("\n", 1)[0];
}

async function inBatches<T>(items: T[], size: number, fn: (item: T, index: number) => Promise<void>): Promise<void> {
  for (let offset = 0; offset < items.length; offset += size) {
    const batch = items.slice(offset, offset + size);
    await Promise.all(batch.map((item, index) => fn(item, offset + index)));
  }
}

/**
 * Optional RPC-backed check of the bundle's block hash, checkpointed voting power,
 * delegation, and historical signer registry. The signer check requires archive state.
 */
export async function verifyOnchain(bundle: AuditBundleV1, rpcUrl: string): Promise<OnchainVerificationResult> {
  const errors: string[] = [];
  const blockNumber = Number(bundle?.proposal?.snapshot_block);
  const result: OnchainVerificationResult = {
    ok: false,
    rpcUrl,
    blockNumber,
    checkedPowerRows: 0,
    checkedSignerRows: 0,
    checkedVotersWithoutOwnPower: 0,
    errors,
  };
  if (!rpcUrl) {
    errors.push("RPC URL is required");
    return result;
  }
  if (!Number.isSafeInteger(blockNumber) || blockNumber < 0) {
    errors.push("bundle snapshot block is invalid");
    return result;
  }
  const votingAddress = bundle.proposal.rocket_network_voting_address;
  const signerAddress = bundle.proposal.signer_registry_address;
  if (!isAddress(votingAddress) || !isAddress(signerAddress)) {
    errors.push("bundle contract address is invalid");
    return result;
  }

  const client = createPublicClient({ transport: http(rpcUrl) });
  try {
    const block = await client.getBlock({ blockNumber: BigInt(blockNumber) });
    if (block.hash.toLowerCase() !== bundle.proposal.snapshot_block_hash.toLowerCase()) {
      errors.push(`snapshot block hash mismatch: chain=${block.hash} bundle=${bundle.proposal.snapshot_block_hash}`);
    }
  } catch (error) {
    errors.push(`failed to read snapshot block: ${briefError(error)}`);
    return result;
  }

  await inBatches(bundle.power_snapshot, 12, async (row, index) => {
    if (!isAddress(row.node) || !isAddress(row.delegate)) {
      errors.push(`power_snapshot[${index}] has an invalid address`);
      return;
    }
    try {
      const [power, rawDelegate] = await Promise.all([
        (client as any).readContract({
          address: votingAddress as Address,
          abi: votingAbi,
          functionName: "getVotingPower",
          args: [row.node as Address, blockNumber],
        }),
        (client as any).readContract({
          address: votingAddress as Address,
          abi: votingAbi,
          functionName: "getDelegate",
          args: [row.node as Address, blockNumber],
        }),
      ]);
      result.checkedPowerRows += 1;
      const powerValue = power as bigint;
      const delegateValue = rawDelegate as string;
      const delegate = delegateValue.toLowerCase() === ZERO_ADDRESS ? row.node.toLowerCase() : delegateValue.toLowerCase();
      if (powerValue.toString() !== String(row.power_wei)) errors.push(`power mismatch for ${row.node}: chain=${powerValue} bundle=${row.power_wei}`);
      if (delegate !== row.delegate.toLowerCase()) errors.push(`delegate mismatch for ${row.node}: chain=${delegate} bundle=${row.delegate}`);
    } catch (error) {
      errors.push(`failed power/delegate check for ${row.node}: ${briefError(error)}`);
    }
  });

  // power_snapshot omits nodes with no OWN voting power, so a node can vote without appearing
  // in it — routinely a pure delegate, whose ballot is scored on its delegators' power and may
  // still carry most of the vote. The offline verifier can only warn; here we prove the
  // omission is honest by requiring the chain to agree the node's own power was zero.
  const powerNodes = new Set(bundle.power_snapshot.map((row) => row.node.toLowerCase()));
  const votersWithoutOwnPower = [...new Set(
    (bundle.votes ?? []).map((row) => String(row.node).toLowerCase()).filter((node) => !powerNodes.has(node)),
  )];
  await inBatches(votersWithoutOwnPower, 12, async (node) => {
    if (!isAddress(node)) {
      errors.push(`voting node ${node} is not a valid address`);
      return;
    }
    try {
      const power = await (client as any).readContract({
        address: votingAddress as Address,
        abi: votingAbi,
        functionName: "getVotingPower",
        args: [node as Address, blockNumber],
      }) as bigint;
      result.checkedVotersWithoutOwnPower += 1;
      if (power !== 0n) {
        errors.push(`node ${node} is absent from the power snapshot but has ${power} wei of own voting power on-chain`);
      }
    } catch (error) {
      errors.push(`failed own-power check for ${node}: ${briefError(error)}`);
    }
  });

  const publishedSigners = new Map(bundle.signer_snapshot.map((row) => [row.node.toLowerCase(), row.signer.toLowerCase()]));
  const signerCheckNodes = [...new Set([
    ...bundle.power_snapshot.map((row) => row.node.toLowerCase()),
    ...bundle.signer_snapshot.map((row) => row.node.toLowerCase()),
  ])];
  const checkSigner = async (node: string): Promise<boolean> => {
    if (!isAddress(node)) return false;
    try {
      const signer = await (client as any).readContract({
        address: signerAddress as Address,
        abi: signerAbi,
        functionName: "nodeToSigner",
        args: [node as Address],
        blockNumber: BigInt(blockNumber),
      });
      result.checkedSignerRows += 1;
      const chainSigner = String(signer).toLowerCase();
      const published = publishedSigners.get(node) ?? ZERO_ADDRESS;
      if (chainSigner !== published) errors.push(`signer mismatch for ${node}: chain=${chainSigner} bundle=${published}`);
      return true;
    } catch (error) {
      errors.push(`historical signer check unavailable (archive RPC required): ${briefError(error)}`);
      return false;
    }
  };
  if (signerCheckNodes.length > 0) {
    const firstOk = await checkSigner(signerCheckNodes[0]);
    if (firstOk) await inBatches(signerCheckNodes.slice(1), 12, async (node) => { await checkSigner(node); });
  }

  result.ok = errors.length === 0;
  return result;
}
