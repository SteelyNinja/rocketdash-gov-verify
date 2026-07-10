/**
 * Delegation + override tally algorithm (plan §8) — an exact line-by-line port of the
 * `rocketpool-node-operator-delegate-v8` Snapshot strategy, INCLUDING its
 * delegate-of-a-delegate edge case (no-drift constraint, §1). Plus the batch-of-one
 * `preview()` power used by the vote submit-gate (D25) and the voter-context card.
 *
 * Pure: consumes a frozen power snapshot + current ballots; no I/O.
 */
import votingClasses from "./voting";

export interface PowerRow {
  node: string; // lowercased node address
  power: bigint; // wei-scale voting power at snapshot block
  delegate: string; // lowercased; self address if self-delegated (0x0 already normalized)
}

export interface VoteRow {
  node: string; // resolved node identity (lowercased)
  choice: unknown; // parsed ballot payload (number | number[] | {idx:weight})
}

export interface OverrideRecord {
  node: string;
  delegate: string;
  power_wei: string;
}

export interface TallyResult {
  scores: number[];
  scoresTotal: number;
  voteCount: number;
  overrides: OverrideRecord[];
  /** effective wei power per voting node (for annotations); float ÷1e18 done at scoring edge */
  effectiveWei: Record<string, string>;
}

interface Maps {
  own: Map<string, bigint>;
  delegate: Map<string, string>;
  delegatorsOf: Map<string, string[]>; // n -> [d : delegate(d) === n]
}

function buildMaps(power: PowerRow[]): Maps {
  const own = new Map<string, bigint>();
  const delegate = new Map<string, string>();
  const delegatorsOf = new Map<string, string[]>();
  for (const r of power) {
    own.set(r.node, r.power);
    delegate.set(r.node, r.delegate);
  }
  for (const r of power) {
    const arr = delegatorsOf.get(r.delegate);
    if (arr) arr.push(r.node);
    else delegatorsOf.set(r.delegate, [r.node]);
  }
  return { own, delegate, delegatorsOf };
}

function ownOf(own: Map<string, bigint>, n: string): bigint {
  return own.get(n) ?? 0n;
}

/**
 * Batch-of-one v8 PREVIEW power for one address (D25): Σ own(d) for d in {d: delegate(d)=n},
 * empty-set fallback → own(n). Ignores every other voter's override — exactly what
 * Snapshot's sequencer computes when it scores only the submitting address at submit time.
 */
export function preview(node: string, power: PowerRow[]): bigint {
  const { own, delegatorsOf } = buildMaps(power);
  const ds = delegatorsOf.get(node);
  if (ds && ds.length > 0) {
    let sum = 0n;
    for (const d of ds) sum += ownOf(own, d);
    return sum;
  }
  return ownOf(own, node);
}

/** Full v8 effective-power computation over the actual voter set (tally-time). */
function computeEffective(power: PowerRow[], votes: VoteRow[]): {
  effective: Map<string, bigint>;
  maps: Maps;
  overrides: OverrideRecord[];
} {
  const maps = buildMaps(power);
  const { own, delegate, delegatorsOf } = maps;
  const voted = new Set(votes.map((v) => v.node));

  // Step 2 removals: each voting node v that delegates away is removed from its delegate's set.
  const removals = new Map<string, Set<string>>();
  const overrides: OverrideRecord[] = [];
  for (const v of voted) {
    const dv = delegate.get(v) ?? v;
    if (dv !== v) {
      let s = removals.get(dv);
      if (!s) {
        s = new Set();
        removals.set(dv, s);
      }
      s.add(v);
      // override badge: a voted delegator whose delegate also voted (display-only, §8)
      if (voted.has(dv)) {
        overrides.push({ node: v, delegate: dv, power_wei: ownOf(own, v).toString() });
      }
    }
  }

  const effective = new Map<string, bigint>();
  for (const n of voted) {
    // Step 1: base delegator set with empty-set fallback.
    const base = delegatorsOf.get(n);
    const set = base && base.length > 0 ? new Set(base) : new Set([n]);
    // Step 2: apply removals for this delegate.
    const rem = removals.get(n);
    if (rem) for (const x of rem) set.delete(x);
    // Step 3: sum own power over the adjusted set.
    let sum = 0n;
    for (const d of set) sum += ownOf(own, d);
    effective.set(n, sum);
  }
  return { effective, maps, overrides };
}

/**
 * Compute Snapshot-exact per-choice scores for a proposal from its frozen power snapshot
 * and current ballots. Float conversion (÷1e18) happens at the scoring-class boundary.
 */
export function computeScores(
  voteType: string,
  choices: string[],
  power: PowerRow[],
  votes: VoteRow[]
): TallyResult {
  const { effective, overrides } = computeEffective(power, votes);

  const engineVotes = votes.map((v) => {
    const bal = Number(effective.get(v.node) ?? 0n) / 1e18;
    return { choice: v.choice, balance: bal, scores: [bal] };
  });

  const VotingClass: any = (votingClasses as any)[voteType];
  if (!VotingClass) throw new Error(`unknown vote type "${voteType}"`);
  const selectedDummy: any =
    voteType === "approval" || voteType === "ranked-choice"
      ? []
      : voteType === "weighted" || voteType === "quadratic"
        ? {}
        : 0;
  const engine = new VotingClass({ choices }, engineVotes, [], selectedDummy);

  const effectiveWei: Record<string, string> = {};
  for (const [k, val] of effective) effectiveWei[k] = val.toString();

  return {
    scores: engine.getScores(),
    scoresTotal: engine.getScoresTotal(),
    voteCount: votes.length,
    overrides,
    effectiveWei,
  };
}
