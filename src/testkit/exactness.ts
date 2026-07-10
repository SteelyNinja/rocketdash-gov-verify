/**
 * Pure exactness-check helpers shared by the gov-verify node:test suite and the
 * dash-api-side copy of the suite (plan §6 / §15.5). Kept pure (only imports the
 * vendored voting index; no fs, no node:test) so it copies + publishes with the core
 * and both consumers run IDENTICAL scoring logic — the fixture fs-loading + assertions
 * are the only per-consumer glue.
 */
import votingClasses from '../voting';

export interface RawVote {
  choice: unknown;
  vp: number;
}

export interface ScoreResult {
  scores: number[];
  scoresTotal: number;
}

/**
 * Reproduce Snapshot's per-choice scores + scores_total for one proposal from its raw
 * votes, using the vendored snapshot.js class for the proposal type. Single-strategy
 * inputs: balance = vp, scores = [vp] (RP's effective strategy is one value). `selected`
 * is unused by getScores/getScoresTotal, so a type-appropriate dummy is passed.
 */
export function scoreFixture(
  type: string,
  choices: string[],
  votes: RawVote[]
): ScoreResult {
  const VotingClass: any = (votingClasses as any)[type];
  if (!VotingClass) throw new Error(`no vendored voting class for type "${type}"`);

  const mapped = votes.map((v) => ({
    choice: v.choice,
    balance: v.vp,
    scores: [v.vp]
  }));
  const selectedDummy: any =
    type === 'approval' || type === 'ranked-choice'
      ? []
      : type === 'weighted' || type === 'quadratic'
        ? {}
        : 0;

  const engine = new VotingClass({ choices }, mapped, [], selectedDummy);
  return { scores: engine.getScores(), scoresTotal: engine.getScoresTotal() };
}

/**
 * Relative-with-unit-floor closeness, matching the tolerance documented in README.md.
 * The unit floor keeps exact-zero choices (nobody voted for them) from failing on a
 * degenerate 0/0 relative comparison.
 */
export function relClose(got: number, exp: number, relTol = 1e-6): boolean {
  const tol = relTol * Math.max(Math.abs(exp), Math.abs(got), 1);
  return Math.abs(got - exp) <= tol;
}
