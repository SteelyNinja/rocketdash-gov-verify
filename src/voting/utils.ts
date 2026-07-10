/**
 * getNumberWithOrdinal extracted VERBATIM from snapshot-labs/snapshot.js (MIT License).
 * Source: https://github.com/snapshot-labs/snapshot.js/blob/3de3df8cc5de568849e2813929e48bbdb87de38f/src/utils.ts
 * Commit: 3de3df8cc5de568849e2813929e48bbdb87de38f (2025-08-29)
 * Copyright (c) Snapshot Labs. MIT — see ../../LICENSE-SNAPSHOT.
 * Extracted into voting/ so the vendored rankedChoice.ts keeps a local import
 * without pulling the whole snapshot.js utils module (which has non-pure deps).
 */
export function getNumberWithOrdinal(n) {
  const s = ['th', 'st', 'nd', 'rd'],
    v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
