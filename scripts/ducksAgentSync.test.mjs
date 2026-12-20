import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_PLAYERS, DEFAULT_PLAYS } from "../src/stats.ts";
import {
  PLAYBOOK_SCHEMA,
  checkSyncArtifacts,
  generateSyncArtifacts,
  parseYamlDocument,
  stableStringify,
  uniquifyPlayIds,
  validatePlaySet,
  writeSyncArtifacts,
} from "./lib/ducksAgentSync.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtureRoot = path.join(repoRoot, "scripts/fixtures/ducks-agent");
const liveSource = ["/tmp/ducks-agent", process.env.DUCKS_AGENT_PATH]
  .filter(Boolean)
  .find((candidate) => fs.existsSync(path.join(candidate, "playbook/sets")));

describe("ducks-agent sync generator", () => {
  it("rejects play YAML that is not duckplay-set-v1", () => {
    expect(() =>
      validatePlaySet(
        {
          schema: "duckplay-v0.2",
          id: "x",
          name: "X",
          kind: "play",
          situation: { phase: "O-set", restart: "corner kick" },
          reads: [{}],
        },
        "bad.yaml",
        "play",
      ),
    ).toThrow(/schema must be duckplay-set-v1/);
  });

  it("uniquifies colliding ps_stats_play_id values by side", () => {
    const uniqued = uniquifyPlayIds([
      { yamlId: "off_sk_close_lw_basic", bridgeId: "offense-side-kick-near-box-basic", side: "L" },
      { yamlId: "off_sk_close_rw_basic", bridgeId: "offense-side-kick-near-box-basic", side: "R" },
    ]);
    expect(uniqued.map((play) => play.id)).toEqual([
      "offense-side-kick-near-box-basic-lw",
      "offense-side-kick-near-box-basic-rw",
    ]);
  });

  it("generates schema-valid fixture artifacts and is idempotent", () => {
    const first = generateSyncArtifacts(fixtureRoot);
    const second = generateSyncArtifacts(fixtureRoot);
    expect(stableStringify(first.files)).toBe(stableStringify(second.files));

    expect(first.playsFile.schema).toBe("ps-stats-plays-v1");
    expect(first.playsFile.count).toBe(3);
    expect(new Set(first.playsFile.plays.map((play) => play.id)).size).toBe(3);
    expect(first.playsFile.plays.every((play) => play.type === "offense" || play.type === "defense")).toBe(true);
    expect(first.playbookFile.schema).toBe("v4-sp-playbook-manifest-v1");
    expect(first.playbookFile.playbook_schema).toBe(PLAYBOOK_SCHEMA);
    expect(first.playbookFile.scouting_count).toBe(1);
    expect(first.playbookFile.scouting_sets[0].active).toBe(false);

    const lola = first.rosterFile.players.find((player) => player.playerId === "lola_grace");
    expect(lola?.jersey).toBe("30");
    expect(lola?.jerseySource).toBe("playbook_personnel");

    const homeStarters = first.playersFile.players.filter((player) => player.team === "home" && player.active);
    expect(homeStarters.map((player) => player.role)).toEqual([
      "1 - Goalie",
      "2 - Center",
      "3 - Near Wing",
      "4 - Far Wing",
    ]);
    expect(homeStarters.find((player) => player.role === "1 - Goalie")?.name).toBe("Max");
    expect(homeStarters.every((player) => Boolean(player.name))).toBe(true);
  });

  it("writes generated files and then reports a clean check", () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ps-stats-sync-"));
    const artifacts = generateSyncArtifacts(fixtureRoot);
    const written = writeSyncArtifacts(tempRoot, artifacts);
    expect(written).toHaveLength(5);
    expect(writeSyncArtifacts(tempRoot, artifacts)).toEqual([]);
    expect(checkSyncArtifacts(tempRoot, artifacts)).toEqual([]);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it("parses fixture YAML as duckplay-set-v1", () => {
    const yamlPath = path.join(fixtureRoot, "playbook/sets/def_ko_v_formation.yaml");
    const doc = parseYamlDocument(fs.readFileSync(yamlPath, "utf8"), yamlPath);
    expect(validatePlaySet(doc, yamlPath, "play").id).toBe("def_ko_v_formation");
  });
});

describe("committed ps-stats defaults", () => {
  it("loads unique generated plays with required PlayDefinition fields", () => {
    expect(DEFAULT_PLAYS.length).toBeGreaterThanOrEqual(26);
    expect(new Set(DEFAULT_PLAYS.map((play) => play.id)).size).toBe(DEFAULT_PLAYS.length);
    for (const play of DEFAULT_PLAYS) {
      expect(play.id).toBeTruthy();
      expect(play.name).toBeTruthy();
      expect(["offense", "defense"]).toContain(play.type);
      expect(play.artUrl).toBeTruthy();
      expect(play.active).toBe(true);
    }
    expect(DEFAULT_PLAYS.some((play) => play.id === "offense-goal-kick-stack")).toBe(false);
    expect(DEFAULT_PLAYS.some((play) => (play.sourceUrl ?? "").includes("docs.google.com"))).toBe(false);
  });

  it("loads the 2026-27 Ducks roster instead of the June sample names", () => {
    const homeNames = DEFAULT_PLAYERS.filter((player) => player.team === "home").map((player) => player.name);
    expect(homeNames).toEqual(expect.arrayContaining(["Bart", "Max B", "Lola", "Kyle"]));
    expect(homeNames).not.toContain("Stan");
    expect(homeNames).not.toContain("Ryan");
    expect(DEFAULT_PLAYERS.filter((player) => player.team === "home" && player.active)).toHaveLength(4);
  });
});

describe.skipIf(!liveSource)("live ducks-agent main sync", () => {
  it("matches committed generated JSON and stays idempotent", () => {
    const first = generateSyncArtifacts(liveSource);
    const second = generateSyncArtifacts(liveSource);
    expect(stableStringify(first.files)).toBe(stableStringify(second.files));
    expect(first.playbookFile.count).toBe(26);
    expect(first.playbookFile.scouting_count).toBe(2);
    expect(first.rosterFile.count).toBe(7);
    expect(checkSyncArtifacts(repoRoot, first)).toEqual([]);
  });
});
