#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { verify } from "./verify";
import { verifyOnchain } from "./onchain";

function usage(): string {
  return [
    "Usage: gov-verify <audit-bundle.json> [--rpc <url>] [--json]",
    "",
    "Verifies proposal/vote signatures and recomputes the final tally offline.",
    "With --rpc, also checks block hash, voting power, delegation, and signer state on-chain.",
  ].join("\n");
}

function parseArgs(argv: string[]): { file: string; rpc?: string; json: boolean } {
  let file = "";
  let rpc: string | undefined;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") json = true;
    else if (arg === "--rpc") {
      rpc = argv[++i];
      if (!rpc) throw new Error("--rpc requires a URL");
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(usage() + "\n");
      process.exit(0);
    } else if (arg.startsWith("-")) throw new Error(`unknown option ${arg}`);
    else if (!file) file = arg;
    else throw new Error(`unexpected argument ${arg}`);
  }
  if (!file) throw new Error("audit bundle path is required");
  return { file, rpc, json };
}

async function main(): Promise<void> {
  let args: ReturnType<typeof parseArgs>;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n${usage()}\n`);
    process.exitCode = 2;
    return;
  }

  let bundle: unknown;
  try {
    bundle = JSON.parse(await readFile(resolve(args.file), "utf8"));
  } catch (error) {
    process.stderr.write(`Cannot read audit bundle: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
    return;
  }

  const offline = await verify(bundle);
  const onchain = args.rpc && offline.schemaVersion === 1
    ? await verifyOnchain(bundle as any, args.rpc)
    : undefined;
  const ok = offline.ok && (onchain?.ok ?? true);

  if (args.json) {
    process.stdout.write(JSON.stringify({ ok, offline, onchain }, null, 2) + "\n");
  } else {
    const mark = (value: boolean) => value ? "PASS" : "FAIL";
    process.stdout.write(`RocketDash governance audit: ${mark(ok)}\n`);
    process.stdout.write(`Proposal ID: ${mark(offline.proposalId?.matches === true)}\n`);
    process.stdout.write(`Proposal signature: ${mark(offline.signatures.proposal?.valid === true)}\n`);
    process.stdout.write(`Vote signatures: ${mark(offline.signatures.votes.every((row) => row.valid))} (${offline.signatures.votes.length})\n`);
    process.stdout.write(`Tally: ${mark(Boolean(offline.tally?.scoresMatch && offline.tally?.scoresTotalMatches && offline.tally?.voteCountMatches && offline.tally?.overridesMatch))}\n`);
    if (onchain) {
      const zeroPower = onchain.checkedZeroPowerVoters > 0 ? `, ${onchain.checkedZeroPowerVoters} zero-power voters` : "";
      process.stdout.write(`On-chain snapshot: ${mark(onchain.ok)} (${onchain.checkedPowerRows} power, ${onchain.checkedSignerRows} signer rows${zeroPower})\n`);
    }
    for (const warning of offline.warnings) process.stdout.write(`Warning: ${warning}\n`);
    for (const error of offline.errors) process.stdout.write(`Error: ${error}\n`);
    for (const error of onchain?.errors ?? []) process.stdout.write(`On-chain error: ${error}\n`);
  }
  process.exitCode = ok ? 0 : 1;
}

void main();

