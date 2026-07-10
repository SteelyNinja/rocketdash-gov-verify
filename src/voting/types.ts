/**
 * Vendored VERBATIM from snapshot-labs/snapshot.js (MIT License).
 * Source: https://github.com/snapshot-labs/snapshot.js/blob/3de3df8cc5de568849e2813929e48bbdb87de38f/src/voting/types.ts
 * Commit: 3de3df8cc5de568849e2813929e48bbdb87de38f (2025-08-29)
 * Copyright (c) Snapshot Labs. MIT — see ../../LICENSE-SNAPSHOT.
 * Local change: none (byte-for-byte upstream).
 */
export interface Strategy {
  name: string;
  network: string;
  params: Record<string, unknown>;
}

interface BaseVote<TChoice> {
  choice: TChoice;
  balance: number;
  scores: number[];
}

export type ChoiceMap = { [key: string]: number };
export type SingleChoiceVote = BaseVote<number>;
export type ApprovalVote = BaseVote<number[]>;
export type RankedChoiceVote = BaseVote<number[]>;
export type QuadraticVote = BaseVote<ChoiceMap>;
export type WeightedVote = BaseVote<ChoiceMap>;
