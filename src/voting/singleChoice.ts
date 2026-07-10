/**
 * Vendored VERBATIM from snapshot-labs/snapshot.js (MIT License).
 * Source: https://github.com/snapshot-labs/snapshot.js/blob/3de3df8cc5de568849e2813929e48bbdb87de38f/src/voting/singleChoice.ts
 * Commit: 3de3df8cc5de568849e2813929e48bbdb87de38f (2025-08-29)
 * Copyright (c) Snapshot Labs. MIT — see ../../LICENSE-SNAPSHOT.
 * Local change: none (byte-for-byte upstream).
 */
import { SingleChoiceVote, Strategy } from './types';

export default class SingleChoiceVoting {
  proposal: { choices: string[] };
  votes: SingleChoiceVote[];
  strategies: Strategy[];
  selected: number;

  constructor(
    proposal: { choices: string[] },
    votes: SingleChoiceVote[],
    strategies: Strategy[],
    selected: number
  ) {
    this.proposal = proposal;
    this.votes = votes;
    this.strategies = strategies;
    this.selected = selected;
  }

  static isValidChoice(voteChoice: number, proposalChoices: string[]): boolean {
    return (
      typeof voteChoice === 'number' &&
      proposalChoices?.[voteChoice - 1] !== undefined
    );
  }

  getValidVotes(): SingleChoiceVote[] {
    return this.votes.filter((vote) =>
      SingleChoiceVoting.isValidChoice(vote.choice, this.proposal.choices)
    );
  }

  getScores(): number[] {
    return this.proposal.choices.map((choice, i) => {
      const votes = this.getValidVotes().filter(
        (vote) => vote.choice === i + 1
      );
      const balanceSum = votes.reduce((a, b) => a + b.balance, 0);
      return balanceSum;
    });
  }

  getScoresByStrategy(): number[][] {
    return this.proposal.choices.map((choice, i) => {
      const scores = this.strategies.map((strategy, sI) => {
        const votes = this.getValidVotes().filter(
          (vote) => vote.choice === i + 1
        );
        const scoreSum = votes.reduce((a, b) => a + b.scores[sI], 0);
        return scoreSum;
      });
      return scores;
    });
  }

  getScoresTotal(): number {
    return this.votes.reduce((a, b) => a + b.balance, 0);
  }

  getChoiceString(): string {
    return this.proposal.choices[this.selected - 1];
  }
}
