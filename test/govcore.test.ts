/**
 * Tests for the pure gov-core crypto/tally modules (plan §7.1, §8, §10.2):
 *  - canonical JSON key-order rule (incl. the ≥10-choice weighted numeric-key case)
 *  - EIP-712 digest determinism + signature recovery roundtrip
 *  - v8 override tally on a synthetic delegation graph (worked example + D2 edge case)
 *  - D25 batch-of-one preview power
 */
import test from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";

import { canonicalJson } from "../src/canonicalJson";
import {
  computeProposalId,
  recoverGovSigner,
  hashGovMessage,
  domainMatches,
  buildDomain,
  GOV_TYPES,
} from "../src/eip712";
import { computeScores, preview, type PowerRow } from "../src/govTally";

const wei = (rpl: number) => BigInt(Math.round(rpl * 1e18));

test("canonicalJson: numeric keys sort ascending numeric, not lexicographic", () => {
  // "2" must come before "10" (numeric), and integer keys precede string keys.
  assert.equal(
    canonicalJson({ "10": 1, "2": 3, "1": 2 }),
    '{"1":2,"2":3,"10":1}'
  );
  assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
  assert.equal(canonicalJson([3, 1, 2]), "[3,1,2]");
  // whitespace/key-order invariance
  assert.equal(canonicalJson({ "2": 1, "1": 0 }), canonicalJson({ "1": 0, "2": 1 }));
});

test("EIP-712: digest is deterministic and recovery roundtrips", async () => {
  const acct = privateKeyToAccount(
    "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"
  );
  const message = {
    network: "hoodi",
    deploymentId: "rocketdash-gov-v1",
    proposalId: "0xabc",
    choice: canonicalJson(2),
    reason: "",
    app: "rocketdash",
    timestamp: 1_780_000_000,
  };
  const d1 = hashGovMessage("Vote", "hoodi", message);
  const d2 = hashGovMessage("Vote", "hoodi", { ...message });
  assert.equal(d1, d2, "digest must be deterministic");

  const sig = await acct.signTypedData({
    domain: buildDomain("hoodi"),
    types: { Vote: GOV_TYPES.Vote },
    primaryType: "Vote",
    message: { ...message, timestamp: BigInt(message.timestamp) } as any,
  });
  const recovered = await recoverGovSigner("Vote", "hoodi", message, sig);
  assert.equal(recovered, acct.address.toLowerCase());

  // a hoodi signature must NOT recover to the same address under mainnet domain (chainId bind)
  const recoveredWrongNet = await recoverGovSigner("Vote", "mainnet", message, sig);
  assert.notEqual(recoveredWrongNet, acct.address.toLowerCase());
});

test("EIP-712: proposalId is content-addressed + domainMatches guards chainId", () => {
  const msg = {
    network: "hoodi", deploymentId: "rocketdash-gov-v1", title: "t", body: "b",
    discussion: "", voteType: "basic", choicesJson: canonicalJson(["For", "Against", "Abstain"]),
    start: 1, end: 2, snapshotBlock: 3, quorumBps: 1500, app: "rocketdash", timestamp: 4,
  };
  const id = computeProposalId("hoodi", msg);
  assert.match(id, /^0x[0-9a-f]{64}$/);
  assert.equal(id, computeProposalId("hoodi", { ...msg }));
  assert.notEqual(id, computeProposalId("mainnet", msg));
  assert.ok(domainMatches({ name: "RocketDash Governance", version: "1", chainId: 560048 }, "hoodi"));
  assert.ok(!domainMatches({ name: "RocketDash Governance", version: "1", chainId: 1 }, "hoodi"));
});

// Appendix A worked example: A(10),B(20) delegate to X(50); D(5) delegates to Y (idle).
const A = "0x" + "a".repeat(40);
const B = "0x" + "b".repeat(40);
const X = "0x" + "c".repeat(40);
const D = "0x" + "d".repeat(40);
const Y = "0x" + "e".repeat(40);

const graph: PowerRow[] = [
  { node: A, power: wei(10), delegate: X },
  { node: B, power: wei(20), delegate: X },
  { node: X, power: wei(50), delegate: X },
  { node: D, power: wei(5), delegate: Y },
];

test("tally v8: only X votes -> X carries A+B+X = 80", () => {
  const r = computeScores("basic", ["For", "Against", "Abstain"], graph, [{ node: X, choice: 1 }]);
  assert.equal(r.scores[0], 80);
  assert.equal(r.scoresTotal, 80);
});

test("tally v8: A overrides by voting -> X drops to 70, A gets its own 10", () => {
  const r = computeScores("basic", ["For", "Against", "Abstain"], graph, [
    { node: X, choice: 1 },
    { node: A, choice: 2 },
  ]);
  assert.equal(r.scores[0], 70, "For = X's B+X");
  assert.equal(r.scores[1], 10, "Against = A's own");
  assert.equal(r.scoresTotal, 80);
  assert.equal(r.overrides.length, 1);
  assert.equal(r.overrides[0].node, A);
});

test("tally v8: delegate-of-a-delegate edge case (D2) — X's own 50 vanishes", () => {
  // X (50, delegators A,B) itself delegates to Y, then X votes: X carries A+B only (30);
  // X's own 50 is removed from Y and never re-added (fallback never fires).
  const g2: PowerRow[] = [
    { node: A, power: wei(10), delegate: X },
    { node: B, power: wei(20), delegate: X },
    { node: X, power: wei(50), delegate: Y },
    { node: Y, power: wei(100), delegate: Y },
  ];
  const r = computeScores("basic", ["For", "Against", "Abstain"], g2, [{ node: X, choice: 1 }]);
  assert.equal(r.scores[0], 30, "X carries only A+B, not its own 50");
});

test("preview (D25): batch-of-one power, aggregator with zero own power", () => {
  // Zero-own-power aggregator Z with delegators A,B -> preview = 30 (Snapshot accepts).
  const Z = "0x" + "f".repeat(40);
  const g: PowerRow[] = [
    { node: A, power: wei(10), delegate: Z },
    { node: B, power: wei(20), delegate: Z },
  ];
  assert.equal(preview(Z, g), wei(30));
  // self-voting node with no delegators -> own power via fallback
  const solo: PowerRow[] = [{ node: A, power: wei(7), delegate: A }];
  assert.equal(preview(A, solo), wei(7));
  // truly unknown node -> 0 (rejected at submit)
  assert.equal(preview(Y, solo), 0n);
});
