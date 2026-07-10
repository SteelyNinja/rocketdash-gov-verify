/**
 * Adapted from snapshot-labs/snapshot.js (MIT License), src/voting/index.ts
 * Source: https://github.com/snapshot-labs/snapshot.js/blob/3de3df8cc5de568849e2813929e48bbdb87de38f/src/voting/index.ts
 * Commit: 3de3df8cc5de568849e2813929e48bbdb87de38f (2025-08-29)
 * Copyright (c) Snapshot Labs. MIT — see ../../LICENSE-SNAPSHOT.
 * Local change: dropped the `copeland` type — Rocket Pool governance has never used it
 * and it is outside this package's five vendored types (basic/single-choice/approval/
 * weighted/ranked-choice/quadratic). No other change.
 */
import singleChoice from './singleChoice';
import approval from './approval';
import quadratic from './quadratic';
import rankedChoice from './rankedChoice';
import weighted from './weighted';

export default {
  'single-choice': singleChoice,
  approval,
  quadratic,
  'ranked-choice': rankedChoice,
  weighted,
  basic: singleChoice
};
