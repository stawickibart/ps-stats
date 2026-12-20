#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SyncValidationError,
  checkSyncArtifacts,
  generateSyncArtifacts,
  resolveDucksAgentSource,
  writeSyncArtifacts,
} from "./lib/ducksAgentSync.mjs";

function parseArgs(argv) {
  const args = { check: false, source: "", cloneIfMissing: true };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--check") {
      args.check = true;
    } else if (token === "--no-clone") {
      args.cloneIfMissing = false;
    } else if (token === "--source") {
      args.source = argv[i + 1] ?? "";
      i += 1;
    } else if (token === "--help" || token === "-h") {
      args.help = true;
    } else {
      throw new SyncValidationError(`unknown argument: ${token}`);
    }
  }
  return args;
}

function printHelp() {
  console.log(`Usage: npm run sync:ducks-agent -- [--source <ducks-agent-root>] [--check] [--no-clone]

Reads stawickibart/ducks-agent playbook/sets (finalized + scouting) and team roster
files, validates duckplay-set-v1 YAML, and regenerates ps-stats JSON data files.
`);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

try {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    process.exit(0);
  }
  const sourceRoot = resolveDucksAgentSource({
    source: args.source,
    cwd: repoRoot,
    cloneIfMissing: args.cloneIfMissing,
  });
  const artifacts = generateSyncArtifacts(sourceRoot);
  if (args.check) {
    const mismatches = checkSyncArtifacts(repoRoot, artifacts);
    if (mismatches.length) {
      console.error("ducks-agent sync check failed:");
      for (const mismatch of mismatches) {
        console.error(`- ${mismatch}`);
      }
      process.exit(1);
    }
    console.log(
      `sync check ok: ${artifacts.playbookFile.count} sets, ${artifacts.playbookFile.scouting_count} scouting, ${artifacts.rosterFile.count} roster`,
    );
    process.exit(0);
  }
  const written = writeSyncArtifacts(repoRoot, artifacts);
  console.log(
    `synced ${artifacts.playbookFile.count} sets, ${artifacts.playbookFile.scouting_count} scouting, ${artifacts.rosterFile.count} roster from ${sourceRoot}`,
  );
  if (written.length) {
    console.log(`updated:\n${written.map((file) => `- ${file}`).join("\n")}`);
  } else {
    console.log("already up to date");
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exit(1);
}
