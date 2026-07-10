/**
 * Tally-exactness regression suite (plan §6, §10.1 — Phase 1 gate).
 *
 * Feeds the raw historical votes of all 64 rocketpool-dao.eth Snapshot proposals into
 * our vendored snapshot.js scoring engine and asserts the recomputed per-choice scores
 * (and scores_total) match the hub's published values within a 1e-6 relative tolerance.
 *
 * If any fixture fails, the ENGINE is wrong — fix the engine, never the fixture.
 *
 * Numeric note: the historical `vp` values are the exact floats Snapshot itself scored
 * with (single effective strategy), so we feed them as `balance` directly and compare to
 * the hub's stored float scores. Tolerance is relative-with-unit-floor (see REL_TOL /
 * assertClose) to absorb float summation-ordering noise; this matches the conversion
 * documented in README.md ("Numeric determinism & tolerance").
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { scoreFixture, relClose } from '../src/testkit/exactness';

const REL_TOL = 1e-6;

const FIXTURE_DIR = path.join(__dirname, '..', '..', '__fixtures__');

interface Fixture {
  network: string;
  proposal_id: string;
  title: string;
  type: string;
  choices: string[];
  hub_scores: number[];
  hub_scores_total: number;
  hub_quorum: number | null;
  votes_count: number;
  votes: { choice: unknown; vp: number }[];
}

const EXPECTED_TYPE_COUNTS: Record<string, number> = {
  basic: 49,
  weighted: 9,
  'single-choice': 4,
  'ranked-choice': 1,
  approval: 1
};
const EXPECTED_TOTAL_VOTES = 10690;

function assertClose(got: number, exp: number, ctx: string): void {
  assert.ok(
    relClose(got, exp, REL_TOL),
    `${ctx}: got ${got}, expected ${exp} (|Δ|=${Math.abs(got - exp)})`
  );
}

function loadFixtures(): Fixture[] {
  assert.ok(
    fs.existsSync(FIXTURE_DIR),
    `fixtures dir missing at ${FIXTURE_DIR} — run: npm run export-fixtures`
  );
  const files = fs
    .readdirSync(FIXTURE_DIR)
    .filter((f) => f.endsWith('.json') && f !== 'manifest.json');
  return files.map(
    (f) => JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, f), 'utf8')) as Fixture
  );
}

const fixtures = loadFixtures();

test('fixture set composition matches the known RP history (49/9/4/1/1, 10690 votes)', () => {
  const counts: Record<string, number> = {};
  let votes = 0;
  for (const fx of fixtures) {
    counts[fx.type] = (counts[fx.type] ?? 0) + 1;
    votes += fx.votes.length;
    assert.equal(
      fx.votes.length,
      fx.votes_count,
      `${fx.proposal_id}: vote rows != votes_count`
    );
  }
  assert.deepEqual(counts, EXPECTED_TYPE_COUNTS);
  assert.equal(votes, EXPECTED_TOTAL_VOTES);
  assert.equal(fixtures.length, 64);
});

for (const fx of fixtures) {
  test(`${fx.type} :: ${fx.title.slice(0, 60)} (${fx.proposal_id.slice(0, 12)})`, () => {
    const { scores, scoresTotal } = scoreFixture(fx.type, fx.choices, fx.votes);

    assert.equal(
      scores.length,
      fx.hub_scores.length,
      `${fx.proposal_id}: score array length mismatch`
    );
    scores.forEach((s, i) =>
      assertClose(s, fx.hub_scores[i], `${fx.proposal_id} choice[${i}] "${fx.choices[i]}"`)
    );

    assertClose(scoresTotal, fx.hub_scores_total, `${fx.proposal_id} scores_total`);
  });
}
