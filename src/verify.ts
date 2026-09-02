import { isAddress } from "viem";

import { canonicalJson } from "./canonicalJson";
import {
  DEPLOYMENT_ID,
  buildDomain,
  computeProposalId,
  domainMatches,
  hashGovMessage,
  recoverGovSigner,
  type GovNetwork,
} from "./eip712";
import { computeScores, type PowerRow, type VoteRow } from "./govTally";
import { AUDIT_SCHEMA_VERSION, GOV_VERIFY_VERSION, SNAPSHOT_JS_COMMIT } from "./version";

export interface AuditEnvelope {
  domain: unknown;
  message: Record<string, unknown>;
}

export interface AuditBundleV1 {
  schemaVersion: number;
  network: GovNetwork;
  proposal_id: string;
  deployment_id: string;
  domain?: unknown;
  verifier?: { version?: string; snapshot_js_commit?: string };
  proposal: {
    envelope: AuditEnvelope;
    signature: string;
    author?: string;
    vote_type: string;
    choices: string[];
    snapshot_block: number;
    snapshot_block_hash: string;
    rocket_network_voting_address: string;
    signer_registry_address: string;
  };
  power_snapshot: Array<{ node: string; power_wei: string; delegate: string; snapshot_block?: number }>;
  signer_snapshot: Array<{ node: string; signer: string; snapshot_block?: number }>;
  votes: Array<{
    node: string;
    signer: string;
    envelope: AuditEnvelope;
    signature: string;
    envelope_hash: string;
    received_at?: string;
  }>;
  scores: null | {
    scores: number[];
    scores_total: number;
    vote_count: number;
    overrides: unknown[];
  };
}

export interface SignatureResult {
  kind: "proposal" | "vote";
  index?: number;
  node?: string;
  valid: boolean;
  recovered?: string;
  expected?: string;
  digest?: string;
  error?: string;
}

export interface VerificationResult {
  ok: boolean;
  verifierVersion: string;
  schemaVersion?: number;
  network?: GovNetwork;
  proposalId?: { published: string; recomputed?: string; matches: boolean };
  signatures: { proposal?: SignatureResult; votes: SignatureResult[] };
  tally?: {
    recomputedScores: number[];
    recomputedScoresTotal: number;
    recomputedVoteCount: number;
    scoresMatch: boolean;
    scoresTotalMatches: boolean;
    voteCountMatches: boolean;
    overridesMatch: boolean;
  };
  /**
   * Nodes that cast a ballot while absent from `power_snapshot` — they had no voting power
   * OF THEIR OWN at the snapshot block. This does NOT mean the ballot is weightless: under
   * the v8 strategy a node with delegators is scored on Σ own(delegators) and its own power
   * is ignored, so a pure delegate legitimately has zero own power and can still carry the
   * bulk of a vote. Offline the omission cannot be proved; `verifyOnchain` settles it.
   * Exposed so a caller that ran the on-chain check can tell the warnings are answered.
   */
  votersWithoutOwnPower: string[];
  errors: string[];
  warnings: string[];
}

/** Marker shared with the CLI so it can drop these warnings once they are proved on-chain. */
export const OWN_POWER_WARNING_TAG = "no voting power of its own";

/** wei string -> a short human figure, matching the ÷1e18 the scoring boundary applies. */
function formatPower(wei: string): string {
  const value = Number(BigInt(wei)) / 1e18;
  return value.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

const HEX_32 = /^0x[0-9a-fA-F]{64}$/;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

function recordError(result: VerificationResult, message: string): void {
  result.errors.push(message);
}

function asObject(value: unknown, label: string, result: VerificationResult): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    recordError(result, `${label} must be an object`);
    return null;
  }
  return value as Record<string, unknown>;
}

function lowerAddress(value: unknown, label: string, result: VerificationResult): string | null {
  if (typeof value !== "string" || !isAddress(value)) {
    recordError(result, `${label} must be a valid Ethereum address`);
    return null;
  }
  return value.toLowerCase();
}

function relClose(a: number, b: number): boolean {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-6 * Math.max(Math.abs(a), Math.abs(b), 1);
}

function scoreArraysMatch(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((value, index) => relClose(value, b[index]));
}

function stableOverrides(value: unknown): string {
  if (!Array.isArray(value)) return "!not-an-array";
  return canonicalJson(
    value
      .map((row) => row as Record<string, unknown>)
      .sort((a, b) => String(a.node ?? "").localeCompare(String(b.node ?? "")))
  );
}

/**
 * Verify a schema-v1 audit bundle without any RocketDash server or network access.
 * Every historical ballot signature is checked; only the final ballot per node is
 * included in the tally, matching the sequencer's re-vote/upsert semantics.
 */
export async function verify(bundleValue: unknown): Promise<VerificationResult> {
  const result: VerificationResult = {
    ok: false,
    verifierVersion: GOV_VERIFY_VERSION,
    votersWithoutOwnPower: [],
    signatures: { votes: [] },
    errors: [],
    warnings: [],
  };
  const root = asObject(bundleValue, "audit bundle", result);
  if (!root) return result;

  const schemaVersion = Number(root.schemaVersion);
  result.schemaVersion = schemaVersion;
  if (schemaVersion !== AUDIT_SCHEMA_VERSION) {
    recordError(result, `unsupported schemaVersion ${String(root.schemaVersion)}; expected ${AUDIT_SCHEMA_VERSION}`);
    return result;
  }

  const network = root.network;
  if (network !== "mainnet" && network !== "hoodi") {
    recordError(result, "network must be 'mainnet' or 'hoodi'");
    return result;
  }
  result.network = network;
  if (root.deployment_id !== DEPLOYMENT_ID) recordError(result, `deployment_id must be ${DEPLOYMENT_ID}`);
  if (root.domain !== undefined && !domainMatches(root.domain, network)) recordError(result, "top-level EIP-712 domain does not match network");
  if (root.verifier !== undefined) {
    const metadata = asObject(root.verifier, "verifier", result);
    if (metadata && metadata.snapshot_js_commit !== SNAPSHOT_JS_COMMIT) recordError(result, "bundle Snapshot scoring commit does not match this verifier");
  }

  const proposal = asObject(root.proposal, "proposal", result);
  if (!proposal) return result;
  const proposalEnvelope = asObject(proposal.envelope, "proposal.envelope", result);
  const proposalMessage = proposalEnvelope && asObject(proposalEnvelope.message, "proposal.envelope.message", result);
  const publishedId = typeof root.proposal_id === "string" ? root.proposal_id.toLowerCase() : String(root.proposal_id ?? "");
  if (!HEX_32.test(publishedId)) recordError(result, "proposal_id must be a 32-byte hex digest");

  if (proposalEnvelope && proposalMessage) {
    if (!domainMatches(proposalEnvelope.domain, network)) recordError(result, "proposal envelope domain does not match network");
    if (proposalMessage.network !== network) recordError(result, "proposal message network does not match bundle network");
    if (proposalMessage.deploymentId !== DEPLOYMENT_ID) recordError(result, "proposal message deploymentId is invalid");
    let recomputedId: string | undefined;
    try {
      recomputedId = computeProposalId(network, proposalMessage).toLowerCase();
      result.proposalId = { published: publishedId, recomputed: recomputedId, matches: recomputedId === publishedId };
      if (recomputedId !== publishedId) recordError(result, "proposal_id does not match the signed proposal envelope");
    } catch (error) {
      result.proposalId = { published: publishedId, matches: false };
      recordError(result, `proposal envelope cannot be hashed: ${error instanceof Error ? error.message : String(error)}`);
    }

    try {
      const signature = String(proposal.signature ?? "");
      const recovered = await recoverGovSigner("Proposal", network, proposalMessage, signature);
      const expected = proposal.author === undefined ? undefined : lowerAddress(proposal.author, "proposal.author", result) ?? undefined;
      const valid = expected === undefined || recovered === expected;
      result.signatures.proposal = { kind: "proposal", valid, recovered, expected, digest: recomputedId };
      if (!valid) recordError(result, `proposal signature recovered ${recovered}, expected ${expected}`);
      if (expected === undefined) result.warnings.push("proposal.author is absent; the signature is recoverable but author authorization cannot be compared");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.signatures.proposal = { kind: "proposal", valid: false, error: message };
      recordError(result, `proposal signature is invalid: ${message}`);
    }

    const voteType = String(proposal.vote_type ?? "");
    const choices = Array.isArray(proposal.choices) && proposal.choices.every((x) => typeof x === "string")
      ? proposal.choices as string[]
      : [];
    if (proposalMessage.voteType !== voteType) recordError(result, "proposal vote_type does not match its signed envelope");
    if (choices.length === 0) recordError(result, "proposal.choices must be a non-empty string array");
    try {
      const signedChoices = JSON.parse(String(proposalMessage.choicesJson ?? ""));
      if (canonicalJson(signedChoices) !== canonicalJson(choices)) recordError(result, "proposal choices do not match signed choicesJson");
      if (String(proposalMessage.choicesJson) !== canonicalJson(signedChoices)) recordError(result, "proposal choicesJson is not canonical JSON");
    } catch {
      recordError(result, "proposal choicesJson is not valid JSON");
    }
    if (Number(proposal.snapshot_block) !== Number(proposalMessage.snapshotBlock)) recordError(result, "proposal snapshot_block does not match its signed envelope");
  }

  if (!HEX_32.test(String(proposal.snapshot_block_hash ?? ""))) recordError(result, "proposal.snapshot_block_hash must be a block hash");
  lowerAddress(proposal.rocket_network_voting_address, "proposal.rocket_network_voting_address", result);
  lowerAddress(proposal.signer_registry_address, "proposal.signer_registry_address", result);
  const snapshotBlock = Number(proposal.snapshot_block);
  if (!Number.isSafeInteger(snapshotBlock) || snapshotBlock < 0) recordError(result, "proposal.snapshot_block must be a non-negative integer");

  const powerInput = Array.isArray(root.power_snapshot) ? root.power_snapshot : [];
  if (!Array.isArray(root.power_snapshot)) recordError(result, "power_snapshot must be an array");
  else if (powerInput.length === 0) recordError(result, "power_snapshot must not be empty");
  const power: PowerRow[] = [];
  const powerNodes = new Set<string>();
  for (let i = 0; i < powerInput.length; i += 1) {
    const row = asObject(powerInput[i], `power_snapshot[${i}]`, result);
    if (!row) continue;
    const node = lowerAddress(row.node, `power_snapshot[${i}].node`, result);
    const delegate = lowerAddress(row.delegate, `power_snapshot[${i}].delegate`, result);
    if (!node || !delegate) continue;
    if (powerNodes.has(node)) recordError(result, `duplicate power snapshot node ${node}`);
    powerNodes.add(node);
    try {
      const amount = BigInt(String(row.power_wei));
      if (amount < 0n) throw new Error("negative");
      power.push({ node, delegate: delegate === ZERO_ADDRESS ? node : delegate, power: amount });
    } catch {
      recordError(result, `power_snapshot[${i}].power_wei must be a non-negative integer string`);
    }
    if (row.snapshot_block !== undefined && Number(row.snapshot_block) !== snapshotBlock) recordError(result, `power_snapshot[${i}].snapshot_block mismatch`);
  }

  const signerInput = Array.isArray(root.signer_snapshot) ? root.signer_snapshot : [];
  if (!Array.isArray(root.signer_snapshot)) recordError(result, "signer_snapshot must be an array");
  const signerByNode = new Map<string, string>();
  const signerOwners = new Map<string, string>();
  for (let i = 0; i < signerInput.length; i += 1) {
    const row = asObject(signerInput[i], `signer_snapshot[${i}]`, result);
    if (!row) continue;
    const node = lowerAddress(row.node, `signer_snapshot[${i}].node`, result);
    const signer = lowerAddress(row.signer, `signer_snapshot[${i}].signer`, result);
    if (!node || !signer) continue;
    if (signer === ZERO_ADDRESS) recordError(result, `signer snapshot contains zero signer for ${node}`);
    if (signerByNode.has(node)) recordError(result, `duplicate signer snapshot node ${node}`);
    if (signerOwners.has(signer)) recordError(result, `signer ${signer} is assigned to multiple nodes`);
    signerByNode.set(node, signer);
    signerOwners.set(signer, node);
    if (row.snapshot_block !== undefined && Number(row.snapshot_block) !== snapshotBlock) recordError(result, `signer_snapshot[${i}].snapshot_block mismatch`);
  }

  const voteInput = Array.isArray(root.votes) ? root.votes : [];
  if (!Array.isArray(root.votes)) recordError(result, "votes must be an array");
  const latestVotes = new Map<string, VoteRow>();
  const ownPowerless: Array<{ index: number; node: string }> = [];
  for (let i = 0; i < voteInput.length; i += 1) {
    const row = asObject(voteInput[i], `votes[${i}]`, result);
    if (!row) continue;
    const node = lowerAddress(row.node, `votes[${i}].node`, result);
    const signer = lowerAddress(row.signer, `votes[${i}].signer`, result);
    const envelope = asObject(row.envelope, `votes[${i}].envelope`, result);
    const message = envelope && asObject(envelope.message, `votes[${i}].envelope.message`, result);
    const signatureResult: SignatureResult = { kind: "vote", index: i, node: node ?? undefined, valid: false, expected: signer ?? undefined };
    result.signatures.votes.push(signatureResult);
    if (!node || !signer || !envelope || !message) continue;
    if (!domainMatches(envelope.domain, network)) recordError(result, `votes[${i}] domain does not match network`);
    if (message.network !== network || message.deploymentId !== DEPLOYMENT_ID || String(message.proposalId).toLowerCase() !== publishedId) {
      recordError(result, `votes[${i}] message binding is invalid`);
    }
    const frozenSigner = signerByNode.get(node);
    if (frozenSigner !== signer) recordError(result, `votes[${i}] signer does not match frozen signer for ${node}`);
    if (!powerNodes.has(node)) {
      // power_snapshot is sparse by construction: the publisher stores only nodes that had
      // non-zero voting power at the snapshot block. A registered node with zero power can
      // still hold a signalling address and sign a ballot; the ballot stays in the append-only
      // log and contributes nothing to the tally. Offline that is indistinguishable from a node
      // being dropped to suppress its power, so it is a warning here and is proved on-chain by
      // the optional --rpc check (verifyOnchain asserts getVotingPower === 0 for these nodes).
      if (!result.votersWithoutOwnPower.includes(node)) result.votersWithoutOwnPower.push(node);
      // Warned after the tally, so the message can state the delegated power actually carried.
      ownPowerless.push({ index: i, node });
    }
    try {
      const digest = hashGovMessage("Vote", network, message).toLowerCase();
      signatureResult.digest = digest;
      if (String(row.envelope_hash).toLowerCase() !== digest) recordError(result, `votes[${i}] envelope_hash mismatch`);
      const recovered = await recoverGovSigner("Vote", network, message, String(row.signature ?? ""));
      signatureResult.recovered = recovered;
      signatureResult.valid = recovered === signer && frozenSigner === signer;
      if (recovered !== signer) recordError(result, `votes[${i}] signature recovered ${recovered}, expected ${signer}`);
    } catch (error) {
      signatureResult.error = error instanceof Error ? error.message : String(error);
      recordError(result, `votes[${i}] signature is invalid: ${signatureResult.error}`);
    }
    try {
      const choiceText = String(message.choice ?? "");
      const choice = JSON.parse(choiceText);
      if (canonicalJson(choice) !== choiceText) recordError(result, `votes[${i}] choice is not canonical JSON`);
      latestVotes.set(node, { node, choice });
    } catch {
      recordError(result, `votes[${i}] choice is not valid JSON`);
    }
  }

  let effectiveWei: Record<string, string> | undefined;
  const scores = root.scores === null ? null : asObject(root.scores, "scores", result);
  if (scores && proposalMessage) {
    try {
      const recomputed = computeScores(String(proposal.vote_type), proposal.choices as string[], power, [...latestVotes.values()]);
      const publishedScores = Array.isArray(scores.scores) ? scores.scores.map(Number) : [];
      const scoresMatch = scoreArraysMatch(recomputed.scores, publishedScores);
      const scoresTotalMatches = relClose(recomputed.scoresTotal, Number(scores.scores_total));
      const voteCountMatches = recomputed.voteCount === Number(scores.vote_count);
      const overridesMatch = stableOverrides(recomputed.overrides) === stableOverrides(scores.overrides);
      result.tally = {
        recomputedScores: recomputed.scores,
        recomputedScoresTotal: recomputed.scoresTotal,
        recomputedVoteCount: recomputed.voteCount,
        scoresMatch,
        scoresTotalMatches,
        voteCountMatches,
        overridesMatch,
      };
      if (!scoresMatch) recordError(result, "recomputed choice scores do not match published scores");
      if (!scoresTotalMatches) recordError(result, "recomputed scores_total does not match published scores_total");
      if (!voteCountMatches) recordError(result, "recomputed vote_count does not match published vote_count");
      if (!overridesMatch) recordError(result, "recomputed overrides do not match published overrides");
      effectiveWei = recomputed.effectiveWei;
    } catch (error) {
      recordError(result, `tally recomputation failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else if (root.scores === null) {
    recordError(result, "bundle has no published scores to verify");
  }

  // A node absent from power_snapshot had no own power at the snapshot block, but under the
  // v8 strategy a delegate is scored on its delegators' power and its own is ignored — such a
  // ballot can carry most of a vote. Report the weight so the warning cannot be read as
  // "this ballot did not count".
  for (const { index, node } of ownPowerless) {
    const carried = effectiveWei?.[node];
    const detail = carried === undefined
      ? "its delegated weight could not be recomputed"
      : carried === "0"
        ? "and its ballot carries no delegated power either"
        : `but its ballot carries ${formatPower(carried)} of delegated power`;
    result.warnings.push(`votes[${index}] node ${node} has ${OWN_POWER_WARNING_TAG} at the snapshot block (absent from power_snapshot) ${detail}`);
  }

  if (root.verifier === undefined) result.warnings.push("bundle has no verifier version metadata (legacy schema-v1 bundle)");
  if (root.domain === undefined) result.warnings.push("bundle has no top-level domain (envelope domains were still checked)");
  result.ok = result.errors.length === 0;
  return result;
}

export function expectedDomain(network: GovNetwork): unknown {
  return buildDomain(network);
}
