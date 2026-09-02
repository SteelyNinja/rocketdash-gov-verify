# rocketdash-gov-verify

An independent verifier for RocketDash governance audit bundles. It checks every
EIP-712 signature, recomputes the content-addressed proposal ID, applies Rocket Pool's
delegation and override rules, and recomputes the published tally without contacting a
RocketDash server.

The package is MIT licensed and has one runtime dependency: `viem` for Ethereum hashing,
signature recovery, and the optional on-chain checks.

## Quick start

```sh
git clone https://github.com/SteelyNinja/rocketdash-gov-verify.git
cd rocketdash-gov-verify
npm ci
npm run build

# Download a proposal's bundle from RocketDash, then verify it offline.
node dist/src/cli.js proposal-audit.json
```

When installed through npm or `npm link`, the same command is:

```sh
gov-verify proposal-audit.json
```

A successful report looks like:

```text
RocketDash governance audit: PASS
Proposal ID: PASS
Proposal signature: PASS
Vote signatures: PASS (12)
Tally: PASS
```

The command exits `0` on success, `1` when verification fails, and `2` for CLI or file
errors. Use `--json` for a machine-readable report.

## What the offline verifier checks

- `schemaVersion` and network/deployment binding;
- the EIP-712 domain on the proposal and every ballot;
- the proposal ID against the hash of its signed proposal envelope;
- the proposal signature against the published author;
- every ballot signature against both its published signer and the frozen signer map;
- every ballot's stored envelope hash and canonical JSON choice;
- snapshot and proposal metadata consistency;
- duplicate snapshot nodes or signer assignments;
- the final tally, participation total, vote count, and delegation override records.

The audit bundle contains the complete append-only ballot log. Every historical ballot
is signature-checked. When a node voted more than once, only its last logged ballot is
included in the recomputed tally, matching RocketDash's re-vote semantics.

### Voters absent from the power snapshot

`power_snapshot` is sparse: it carries only the nodes that had non-zero voting power **of
their own** at the snapshot block. A node with nothing staked on itself is therefore
absent from it, yet can still hold a signalling address and cast a valid ballot.

**Such a ballot is not weightless.** Under the `rocketpool-node-operator-delegate-v8`
strategy a node with delegators is scored on the sum of its delegators' power and its own
power is ignored entirely. A pure delegate — nothing staked on the node itself, but power
delegated to it — legitimately has zero own power while carrying a large share of the vote.
This is the common case, not an edge case: on a recent mainnet proposal, 9 of 16 ballots
came from nodes absent from `power_snapshot` and together carried 76% of the total weight.

Omitting these nodes is lossless for the tally: their own power is zero, and their
delegators' rows are present in the snapshot, so the recomputed scores are unaffected.

Offline, such a voter is reported as a warning rather than a failure, because an honest
omission is indistinguishable from a node being dropped to suppress its power. Each warning
states the delegated weight the ballot carries. Run with `--rpc` to settle it: the on-chain
check requires `getVotingPower(node, snapshotBlock)` — which returns *own* power, delegation
being applied by the strategy rather than the contract — to be exactly zero for each of
those nodes, and fails the audit otherwise. Once proved, the warnings are not printed.

## Optional on-chain snapshot check

Offline verification proves that the signed ballots and published snapshot produce the
published result. To also compare that snapshot with Ethereum:

```sh
gov-verify proposal-audit.json --rpc https://your-hoodi-or-mainnet-rpc.example
```

This additionally checks:

- the snapshot block hash;
- every node's `getVotingPower(node, snapshotBlock)` result;
- every node's `getDelegate(node, snapshotBlock)` result;
- every `nodeToSigner(node)` value at the snapshot block;
- that every voting node absent from `power_snapshot` really had zero power of its own.

Power and delegation are checkpointed contract reads. Historical signer verification
uses contract state at the snapshot block and therefore requires an archive-capable RPC.
The RPC URL is used locally and is never sent to RocketDash.

## Audit bundle schema (version 1)

The verifier accepts `schemaVersion: 1`. Additive fields may be introduced without a
version bump; incompatible changes require a new schema version.

| Field | Meaning |
|---|---|
| `schemaVersion` | Integer audit contract version; currently `1`. |
| `network` | `mainnet` or `hoodi`. |
| `deployment_id` | Signed governance deployment identifier. |
| `domain` | Expected EIP-712 domain for the network. |
| `verifier` | Verifier version and pinned Snapshot scoring commit. |
| `proposal_id` | EIP-712 digest of the proposal message. |
| `proposal.envelope` | Full signed proposal domain and message. |
| `proposal.signature` / `author` | Proposal signature and expected recovered author. |
| `proposal.vote_type` / `choices` | Voting method and ordered choices. |
| `proposal.snapshot_block` / `_hash` | Frozen execution block and canonical hash. |
| `proposal.rocket_network_voting_address` | Voting-power/delegation contract used for optional RPC checks. |
| `proposal.signer_registry_address` | Signalling-address registry used for optional historical RPC checks. |
| `power_snapshot[]` | `{node, power_wei, delegate, snapshot_block}` rows used by the tally. Sparse: nodes with zero power *of their own* are omitted, including pure delegates. |
| `signer_snapshot[]` | Complete non-zero `{node, signer, snapshot_block}` signalling map. |
| `votes[]` | Append-only `{node, signer, envelope, signature, envelope_hash, received_at}` ballot history. |
| `scores` | Published choice scores, participation total, current vote count, and override records. |

Integer voting power is carried as a decimal `power_wei` string. It is converted to a
JavaScript number divided by `1e18` only at the vendored Snapshot scoring boundary. Score
comparisons use a relative tolerance of `1e-6` with a unit floor.

Legacy schema-v1 bundles that predate the public verifier may omit the top-level `domain`,
verifier metadata, per-row `snapshot_block`, or `proposal.author`. Envelope domains and
signatures are still checked, but the CLI reports warnings for checks that cannot be made.

## Voting semantics

The scoring classes under `src/voting/` are vendored from `snapshot-labs/snapshot.js` at
commit `3de3df8cc5de568849e2813929e48bbdb87de38f`.

| Type | Ballot payload | Scoring |
|---|---|---|
| `basic` | number 1–3 | For / Against / Abstain |
| `single-choice` | 1-based choice number | Full effective power to one choice |
| `approval` | distinct 1-based choice numbers | Full effective power to every selected choice |
| `weighted` | `{ "idx": weight }` | Effective power split proportionally |
| `ranked-choice` | full ordered choice list | Instant-runoff voting |

Delegation and direct-voter overrides follow the Rocket Pool v8 strategy behavior used by
RPIP-4 voting. This includes the delegate-of-a-delegate edge case reproduced in the test
suite.

## Tests and provenance

```sh
npm test
```

The suite includes verifier tamper tests and exactness fixtures for 64 historical Rocket
Pool Snapshot proposals containing 10,690 ballots: 49 basic, 9 weighted, 4 single-choice,
1 ranked-choice, and 1 approval proposal. All published scores must match within the
documented tolerance.

The package and RocketDash tally additions are MIT licensed (`LICENSE`). Vendored Snapshot
scoring code retains its upstream MIT notice (`LICENSE-SNAPSHOT`). "Snapshot-compatible"
describes behavior only; this project is not affiliated with Snapshot Labs.

## Trust boundary

Passing offline verification proves that the bundle's signed ballots, frozen delegation
state, and published tally are internally consistent. It cannot prove that a sequencer
published every ballot it received. Use `--rpc` to independently verify the frozen
on-chain power, delegation, signer state, and block hash.
