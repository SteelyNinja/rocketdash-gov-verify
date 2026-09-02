import test from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";

import { canonicalJson } from "../src/canonicalJson";
import { buildDomain, computeProposalId, GOV_TYPES, hashGovMessage } from "../src/eip712";
import { computeScores, type PowerRow } from "../src/govTally";
import { verify, OWN_POWER_WARNING_TAG, type AuditBundleV1 } from "../src/verify";
import { GOV_VERIFY_VERSION, SNAPSHOT_JS_COMMIT } from "../src/version";

const author = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const voter = privateKeyToAccount("0x8b3a350cf5c34c9194ca3a545d5d4f506b8a334b6f7f6c5b6a63f2f63fbd1f67");
const zeroPowerVoter = privateKeyToAccount("0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356");
const delegatorNode = "0x" + "a".repeat(40);
const voterNode = "0x" + "b".repeat(40);
const votingContract = "0x" + "c".repeat(40);
const signerContract = "0x" + "d".repeat(40);
const blockHash = "0x" + "e".repeat(64);
const power: PowerRow[] = [
  { node: delegatorNode, delegate: voterNode, power: 10n * 10n ** 18n },
  { node: voterNode, delegate: voterNode, power: 20n * 10n ** 18n },
];

async function makeBundle(): Promise<AuditBundleV1> {
  const proposalMessage = {
    network: "hoodi",
    deploymentId: "rocketdash-gov-v1",
    title: "Verifier test",
    body: "Synthetic audit bundle",
    discussion: "",
    voteType: "basic",
    choicesJson: canonicalJson(["For", "Against", "Abstain"]),
    start: 1_780_000_000,
    end: 1_780_604_800,
    snapshotBlock: 123,
    quorumBps: 1500,
    app: "rocketdash",
    timestamp: 1_780_000_000,
  };
  const proposalId = computeProposalId("hoodi", proposalMessage);
  const proposalSignature = await author.signTypedData({
    domain: buildDomain("hoodi"),
    types: { Proposal: GOV_TYPES.Proposal },
    primaryType: "Proposal",
    message: proposalMessage as any,
  });

  const makeVote = async (choice: number, timestamp: number) => {
    const message = {
      network: "hoodi",
      deploymentId: "rocketdash-gov-v1",
      proposalId,
      choice: canonicalJson(choice),
      reason: "",
      app: "rocketdash",
      timestamp,
    };
    const signature = await voter.signTypedData({
      domain: buildDomain("hoodi"),
      types: { Vote: GOV_TYPES.Vote },
      primaryType: "Vote",
      message: message as any,
    });
    return {
      node: voterNode,
      signer: voter.address.toLowerCase(),
      envelope: { domain: buildDomain("hoodi"), message },
      signature,
      envelope_hash: hashGovMessage("Vote", "hoodi", message),
      received_at: new Date(timestamp * 1000).toISOString(),
    };
  };
  const votes = [await makeVote(1, 1_780_000_100), await makeVote(2, 1_780_000_200)];
  const tally = computeScores("basic", ["For", "Against", "Abstain"], power, [{ node: voterNode, choice: 2 }]);

  return {
    schemaVersion: 1,
    network: "hoodi",
    proposal_id: proposalId,
    deployment_id: "rocketdash-gov-v1",
    domain: buildDomain("hoodi"),
    verifier: { version: GOV_VERIFY_VERSION, snapshot_js_commit: SNAPSHOT_JS_COMMIT },
    proposal: {
      envelope: { domain: buildDomain("hoodi"), message: proposalMessage },
      signature: proposalSignature,
      author: author.address.toLowerCase(),
      vote_type: "basic",
      choices: ["For", "Against", "Abstain"],
      snapshot_block: 123,
      snapshot_block_hash: blockHash,
      rocket_network_voting_address: votingContract,
      signer_registry_address: signerContract,
    },
    power_snapshot: power.map((row) => ({
      node: row.node,
      delegate: row.delegate,
      power_wei: row.power.toString(),
      snapshot_block: 123,
    })),
    signer_snapshot: [{ node: voterNode, signer: voter.address.toLowerCase(), snapshot_block: 123 }],
    votes,
    scores: {
      scores: tally.scores,
      scores_total: tally.scoresTotal,
      vote_count: tally.voteCount,
      overrides: tally.overrides,
    },
  };
}

test("verify: validates signatures and tallies only the latest ballot per node", async () => {
  const result = await verify(await makeBundle());
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(result.signatures.proposal?.valid, true);
  assert.equal(result.signatures.votes.length, 2);
  assert.ok(result.signatures.votes.every((row) => row.valid));
  assert.deepEqual(result.tally?.recomputedScores, [0, 30, 0]);
  assert.equal(result.tally?.recomputedVoteCount, 1);
});

test("verify: a node with no own power warns instead of failing, and reports delegated weight", async () => {
  // power_snapshot is sparse — the publisher omits nodes with no OWN voting power at the
  // snapshot block. Such a node can still hold a signalling address and cast a ballot.
  const bundle = await makeBundle();
  const zeroPowerNode = "0x" + "f".repeat(40);
  const message = {
    network: "hoodi",
    deploymentId: "rocketdash-gov-v1",
    proposalId: bundle.proposal_id,
    choice: canonicalJson(1),
    reason: "",
    app: "rocketdash",
    timestamp: 1_780_000_300,
  };
  const signature = await zeroPowerVoter.signTypedData({
    domain: buildDomain("hoodi"),
    types: { Vote: GOV_TYPES.Vote },
    primaryType: "Vote",
    message: message as any,
  });
  bundle.votes.push({
    node: zeroPowerNode,
    signer: zeroPowerVoter.address.toLowerCase(),
    envelope: { domain: buildDomain("hoodi"), message },
    signature,
    envelope_hash: hashGovMessage("Vote", "hoodi", message),
    received_at: new Date(1_780_000_300 * 1000).toISOString(),
  });
  bundle.signer_snapshot.push({ node: zeroPowerNode, signer: zeroPowerVoter.address.toLowerCase(), snapshot_block: 123 });
  // This node has no delegators either, so the ballot is participation without weight.
  bundle.scores!.vote_count += 1;

  const result = await verify(bundle);
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.ok(result.warnings.some((warning) => warning.includes(OWN_POWER_WARNING_TAG)));
  assert.ok(result.warnings.some((warning) => warning.includes("carries no delegated power")));
  // Exposed structurally so a caller that ran --rpc can tell the warning was answered.
  assert.deepEqual(result.votersWithoutOwnPower, [zeroPowerNode]);
  assert.deepEqual(result.tally?.recomputedScores, [0, 30, 0]);
  assert.equal(result.tally?.recomputedVoteCount, 2);
  assert.equal(result.tally?.scoresMatch, true);
});

test("verify: a pure delegate has no own power yet carries its delegators' weight", async () => {
  // The common real case, and the one the warning must not misdescribe: a node with nothing
  // staked on itself is absent from power_snapshot, but under v8 a node with delegators is
  // scored on Σ own(delegators) — so its ballot can carry the bulk of a vote.
  const bundle = await makeBundle();
  const delegateNode = "0x" + "f".repeat(40);
  const backerNode = "0x" + "9".repeat(40);
  bundle.power_snapshot.push({
    node: backerNode,
    delegate: delegateNode,
    power_wei: (40n * 10n ** 18n).toString(),
    snapshot_block: 123,
  });

  const message = {
    network: "hoodi",
    deploymentId: "rocketdash-gov-v1",
    proposalId: bundle.proposal_id,
    choice: canonicalJson(1),
    reason: "",
    app: "rocketdash",
    timestamp: 1_780_000_300,
  };
  const signature = await zeroPowerVoter.signTypedData({
    domain: buildDomain("hoodi"),
    types: { Vote: GOV_TYPES.Vote },
    primaryType: "Vote",
    message: message as any,
  });
  bundle.votes.push({
    node: delegateNode,
    signer: zeroPowerVoter.address.toLowerCase(),
    envelope: { domain: buildDomain("hoodi"), message },
    signature,
    envelope_hash: hashGovMessage("Vote", "hoodi", message),
    received_at: new Date(1_780_000_300 * 1000).toISOString(),
  });
  bundle.signer_snapshot.push({ node: delegateNode, signer: zeroPowerVoter.address.toLowerCase(), snapshot_block: 123 });

  const powerRows: PowerRow[] = bundle.power_snapshot.map((row) => ({
    node: row.node,
    delegate: row.delegate,
    power: BigInt(row.power_wei),
  }));
  const tally = computeScores("basic", ["For", "Against", "Abstain"], powerRows, [
    { node: voterNode, choice: 2 },
    { node: delegateNode, choice: 1 },
  ]);
  bundle.scores = {
    scores: tally.scores,
    scores_total: tally.scoresTotal,
    vote_count: tally.voteCount,
    overrides: tally.overrides,
  };

  const result = await verify(bundle);
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.deepEqual(result.votersWithoutOwnPower, [delegateNode]);
  // 40 delegated to it, versus the 30 the self-delegated voter carries.
  assert.deepEqual(result.tally?.recomputedScores, [40, 30, 0]);
  const warning = result.warnings.find((row) => row.includes(OWN_POWER_WARNING_TAG));
  assert.ok(warning, "expected a warning for the delegate");
  // The warning must state the weight carried, not imply the ballot was ignored.
  assert.match(warning, /carries 40 of delegated power/);
});

test("verify: rejects a tampered proposal ID", async () => {
  const bundle = await makeBundle();
  bundle.proposal_id = "0x" + "0".repeat(64);
  const result = await verify(bundle);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes("proposal_id does not match")));
});

test("verify: rejects a signer mismatch even when the signature itself is recoverable", async () => {
  const bundle = await makeBundle();
  bundle.votes[0].signer = author.address.toLowerCase();
  const result = await verify(bundle);
  assert.equal(result.ok, false);
  assert.equal(result.signatures.votes[0].valid, false);
  assert.ok(result.errors.some((error) => error.includes("frozen signer")));
});

test("verify: rejects published tally tampering", async () => {
  const bundle = await makeBundle();
  bundle.scores!.scores[1] += 1;
  const result = await verify(bundle);
  assert.equal(result.ok, false);
  assert.equal(result.tally?.scoresMatch, false);
});

test("verify: rejects an unsupported schema version", async () => {
  const bundle = await makeBundle();
  bundle.schemaVersion = 2;
  const result = await verify(bundle);
  assert.equal(result.ok, false);
  assert.match(result.errors[0], /unsupported schemaVersion/);
});

test("verify: malformed schema-v1 input returns errors instead of throwing", async () => {
  const result = await verify({
    schemaVersion: 1,
    network: "hoodi",
    deployment_id: "rocketdash-gov-v1",
    proposal_id: "not-a-hash",
    proposal: { envelope: { domain: buildDomain("hoodi"), message: {} }, signature: "bad" },
    power_snapshot: [],
    signer_snapshot: [],
    votes: [],
    scores: null,
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.length > 3);
});
