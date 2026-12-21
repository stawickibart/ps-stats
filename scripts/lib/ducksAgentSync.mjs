import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

export const PLAYBOOK_SCHEMA = "duckplay-set-v1";
export const MANIFEST_SCHEMA = "v4-sp-playbook-manifest-v1";
export const GENERATED_PLAYS_SCHEMA = "ps-stats-plays-v1";
export const GENERATED_PLAYERS_SCHEMA = "ps-stats-players-v1";
export const GENERATED_ROSTER_SCHEMA = "ps-stats-roster-v1";
export const DUCKS_AGENT_REPO = "https://github.com/stawickibart/ducks-agent.git";
export const DUCKS_AGENT_BLOB_BASE =
  "https://github.com/stawickibart/ducks-agent/blob/main";

const ROLE_SLOTS = [
  { id: "home-goalie", role: "1 - Goalie", playbookRoles: ["G"] },
  { id: "home-center", role: "2 - Center", playbookRoles: ["C", "K"] },
  { id: "home-near-wing", role: "3 - Near Wing", playbookRoles: ["NW"] },
  { id: "home-far-wing", role: "4 - Far Wing", playbookRoles: ["WW"] },
];

const AWAY_PLACEHOLDERS = [
  { id: "away-goalie", name: "Away Goalie", team: "away", role: "1 - Goalie", active: true },
  { id: "away-center", name: "Away Center", team: "away", role: "2 - Center", active: true },
  { id: "away-near-wing", name: "Away Near Wing", team: "away", role: "3 - Near Wing", active: true },
  { id: "away-far-wing", name: "Away Far Wing", team: "away", role: "4 - Far Wing", active: true },
  { id: "away-sub-1", name: "Away Sub 1", team: "away", role: "Substitute", active: false },
  { id: "away-sub-2", name: "Away Sub 2", team: "away", role: "Substitute", active: false },
];

export class SyncValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "SyncValidationError";
  }
}

export function stableStringify(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function parseYamlDocument(text, sourcePath) {
  try {
    const parsed = YAML.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new SyncValidationError(`${sourcePath}: expected a YAML mapping`);
    }
    return parsed;
  } catch (error) {
    if (error instanceof SyncValidationError) {
      throw error;
    }
    throw new SyncValidationError(`${sourcePath}: YAML parse failed: ${error.message}`);
  }
}

function extractTopLevelScalars(frontmatterText) {
  const result = {};
  for (const rawLine of frontmatterText.split(/\r?\n/)) {
    if (!rawLine || rawLine.startsWith(" ") || rawLine.startsWith("\t") || rawLine.startsWith("#")) {
      continue;
    }
    const match = rawLine.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (!match) {
      continue;
    }
    let value = match[2].replace(/\s+#.*$/, "").trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[match[1]] = value;
  }
  return result;
}

export function parseFrontmatter(text, sourcePath) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) {
    throw new SyncValidationError(`${sourcePath}: missing YAML frontmatter`);
  }
  try {
    return parseYamlDocument(match[1], sourcePath);
  } catch {
    const scalars = extractTopLevelScalars(match[1]);
    if (!scalars.player_id || !scalars.name) {
      throw new SyncValidationError(
        `${sourcePath}: frontmatter YAML is invalid and required roster scalars are missing`,
      );
    }
    return scalars;
  }
}

function listYamlFiles(dir) {
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".yaml") || name.endsWith(".yml"))
    .sort((a, b) => a.localeCompare(b))
    .map((name) => path.join(dir, name));
}

function requireString(value, label, sourcePath) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new SyncValidationError(`${sourcePath}: missing ${label}`);
  }
  return value;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function githubSourceUrl(relativePath) {
  return `${DUCKS_AGENT_BLOB_BASE}/${relativePath.replaceAll("\\", "/")}`;
}

function sideSuffix(side) {
  if (side === "L") return "lw";
  if (side === "R") return "rw";
  if (side === "C") return "c";
  return "";
}

export function uniquifyPlayIds(plays) {
  const counts = new Map();
  for (const play of plays) {
    counts.set(play.bridgeId, (counts.get(play.bridgeId) ?? 0) + 1);
  }
  const used = new Set();
  return plays.map((play) => {
    let id = play.bridgeId;
    if (!id || (counts.get(id) ?? 0) > 1) {
      const suffix = sideSuffix(play.side) || play.yamlId.replaceAll("_", "-");
      id = `${play.bridgeId || play.yamlId.replaceAll("_", "-")}-${suffix}`;
    }
    if (used.has(id)) {
      id = play.yamlId.replaceAll("_", "-");
    }
    if (used.has(id)) {
      throw new SyncValidationError(`duplicate generated play id ${id} from ${play.yamlId}`);
    }
    used.add(id);
    return { ...play, id };
  });
}

function readTags(setDoc) {
  const tags = asArray(setDoc.stats_bridge?.v4_read_tags).filter((tag) => typeof tag === "string");
  if (tags.length) {
    return tags;
  }
  const fromReads = asArray(setDoc.reads)
    .map((read) => read?.code)
    .filter((code) => typeof code === "string");
  return ["Quick", ...fromReads];
}

function mapReads(setDoc) {
  return asArray(setDoc.reads).map((read, index) => ({
    n: typeof read?.n === "number" ? read.n : index + 1,
    code: read?.code ?? `R${index + 1}`,
    label: read?.label ?? "",
    kick_type: read?.kick_type ?? "",
    spin_dir: read?.spin_dir ?? "",
    priority_color: read?.priority_color ?? "",
    spw_plus_target: Boolean(read?.spw_plus_target),
    mustard_pct: typeof read?.mustard_pct === "number" ? read.mustard_pct : null,
  }));
}

function legalPassed(setDoc) {
  if (setDoc.legal?.passed === false) {
    return false;
  }
  return Boolean(setDoc.legal);
}

function legalSummary(setDoc) {
  if (typeof setDoc.legal?.summary === "string" && setDoc.legal.summary) {
    return setDoc.legal.summary;
  }
  return legalPassed(setDoc) ? "LEGAL — legality block present" : "UNCHECKED";
}

export function validatePlaySet(setDoc, sourcePath, expectedKind) {
  if (setDoc.schema !== PLAYBOOK_SCHEMA) {
    throw new SyncValidationError(
      `${sourcePath}: schema must be ${PLAYBOOK_SCHEMA}, got ${JSON.stringify(setDoc.schema)}`,
    );
  }
  requireString(setDoc.id, "id", sourcePath);
  requireString(setDoc.name, "name", sourcePath);
  if (setDoc.kind !== expectedKind) {
    throw new SyncValidationError(
      `${sourcePath}: kind must be ${expectedKind}, got ${JSON.stringify(setDoc.kind)}`,
    );
  }
  if (!setDoc.situation || typeof setDoc.situation !== "object") {
    throw new SyncValidationError(`${sourcePath}: missing situation`);
  }
  requireString(setDoc.situation.phase, "situation.phase", sourcePath);
  requireString(setDoc.situation.restart, "situation.restart", sourcePath);
  if (expectedKind === "play") {
    if (!setDoc.stats_bridge || typeof setDoc.stats_bridge !== "object") {
      throw new SyncValidationError(`${sourcePath}: missing stats_bridge`);
    }
    requireString(setDoc.stats_bridge.ps_stats_play_id, "stats_bridge.ps_stats_play_id", sourcePath);
    const type = setDoc.stats_bridge.ps_stats_type;
    if (type !== "offense" && type !== "defense") {
      throw new SyncValidationError(`${sourcePath}: stats_bridge.ps_stats_type must be offense or defense`);
    }
    requireString(
      setDoc.stats_bridge.ps_stats_set_piece_code,
      "stats_bridge.ps_stats_set_piece_code",
      sourcePath,
    );
  }
  if (!Array.isArray(setDoc.reads) || setDoc.reads.length === 0) {
    throw new SyncValidationError(`${sourcePath}: reads must be a non-empty array`);
  }
  return setDoc;
}

function loadSets(setsDir, expectedKind, relativePrefix) {
  const files = listYamlFiles(setsDir);
  if (expectedKind === "play" && files.length === 0) {
    throw new SyncValidationError(`${setsDir}: no finalized playbook YAML files found`);
  }
  const ids = new Set();
  return files.map((filePath) => {
    const relativePath = `${relativePrefix}/${path.basename(filePath)}`;
    const setDoc = validatePlaySet(
      parseYamlDocument(fs.readFileSync(filePath, "utf8"), relativePath),
      relativePath,
      expectedKind,
    );
    if (ids.has(setDoc.id)) {
      throw new SyncValidationError(`${relativePath}: duplicate set id ${setDoc.id}`);
    }
    ids.add(setDoc.id);
    const fileStem = path.basename(filePath).replace(/\.ya?ml$/, "");
    if (setDoc.id !== fileStem) {
      throw new SyncValidationError(
        `${relativePath}: id ${setDoc.id} does not match filename ${fileStem}`,
      );
    }
    return { filePath, relativePath, setDoc };
  });
}

function personnelName(raw) {
  if (typeof raw !== "string") {
    return "";
  }
  return raw.replace(/\s*\(#\d+\)\s*$/, "").trim();
}

function personnelJersey(raw) {
  if (typeof raw !== "string") {
    return null;
  }
  const match = raw.match(/\(#(\d+)\)\s*$/);
  return match ? match[1].padStart(2, "0") : null;
}

function collectPersonnelIndex(playSets) {
  const byLabel = new Map();
  const mention = /\b([A-Z][A-Za-z]+(?:\s+[A-Z])?)\s*\(#(\d+)\)/g;

  function add(label, jersey) {
    if (!label) return;
    const current = byLabel.get(label) ?? { jerseys: new Set(), labels: new Set() };
    current.labels.add(label);
    if (jersey) current.jerseys.add(jersey);
    byLabel.set(label, current);
  }

  for (const { setDoc, filePath } of playSets) {
    const groups = [
      setDoc.personnel_2026_27?.with_kyle,
      setDoc.personnel_2026_27?.without_kyle,
    ];
    for (const group of groups) {
      if (!group || typeof group !== "object") continue;
      for (const value of Object.values(group)) {
        add(personnelName(value), personnelJersey(value));
      }
    }
    const text = fs.readFileSync(filePath, "utf8");
    for (const match of text.matchAll(mention)) {
      add(match[1].trim(), match[2].padStart(2, "0"));
    }
  }
  return byLabel;
}

function normalizeJersey(value) {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  if (!raw || raw.toUpperCase() === "TBD" || raw.toLowerCase() === "null") return null;
  if (!/^\d+$/.test(raw)) {
    throw new SyncValidationError(`invalid jersey ${JSON.stringify(value)}`);
  }
  return raw.padStart(2, "0");
}

function shortDisplayName(player, roster) {
  const parts = player.name.trim().split(/\s+/);
  const first = parts[0];
  const sameFirst = roster.filter((other) => other.name.trim().split(/\s+/)[0] === first);
  if (sameFirst.length > 1 && parts.length > 1) {
    return `${first} ${parts[parts.length - 1][0]}`;
  }
  return first;
}

function matchPersonnelLabel(player, personnelIndex) {
  const first = player.name.trim().split(/\s+/)[0];
  const lastInitial = player.name.trim().split(/\s+/).at(-1)?.[0];
  const candidates = [
    player.name,
    player.shortName,
    first,
    lastInitial ? `${first} ${lastInitial}` : null,
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (personnelIndex.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function loadRoster(sourceRoot) {
  const playersDir = path.join(sourceRoot, "team", "players");
  if (!fs.existsSync(playersDir)) {
    throw new SyncValidationError(`${playersDir}: roster player directory missing`);
  }
  const files = fs
    .readdirSync(playersDir)
    .filter((name) => name.endsWith(".md") && !name.startsWith("_"))
    .sort((a, b) => a.localeCompare(b));
  if (files.length === 0) {
    throw new SyncValidationError(`${playersDir}: no roster player files found`);
  }

  const roster = files.map((name) => {
    const sourcePath = `team/players/${name}`;
    const frontmatter = parseFrontmatter(fs.readFileSync(path.join(playersDir, name), "utf8"), sourcePath);
    const playerId = requireString(frontmatter.player_id, "player_id", sourcePath);
    const playerName = requireString(frontmatter.name, "name", sourcePath);
    const status = requireString(String(frontmatter.status ?? ""), "status", sourcePath)
      .split("#")[0]
      .trim();
    return {
      playerId,
      name: playerName,
      jersey: normalizeJersey(frontmatter.jersey),
      jerseySource: normalizeJersey(frontmatter.jersey) ? "player_frontmatter" : "unspecified",
      status,
      season: frontmatter.season ? String(frontmatter.season) : "",
      sourcePath,
    };
  });

  const ids = new Set();
  for (const player of roster) {
    if (ids.has(player.playerId)) {
      throw new SyncValidationError(`duplicate roster player_id ${player.playerId}`);
    }
    ids.add(player.playerId);
  }

  const ratingsPath = path.join(sourceRoot, "team", "ratings", "player_ratings_2026-27.yaml");
  let ratings = {};
  if (fs.existsSync(ratingsPath)) {
    const ratingsDoc = parseYamlDocument(fs.readFileSync(ratingsPath, "utf8"), "team/ratings/player_ratings_2026-27.yaml");
    ratings = ratingsDoc.players && typeof ratingsDoc.players === "object" ? ratingsDoc.players : {};
  }

  return roster
    .map((player) => ({
      ...player,
      shortName: shortDisplayName(player, roster),
      ratings: ratings[player.playerId] ?? null,
    }))
    .sort((a, b) => a.playerId.localeCompare(b.playerId));
}

function applyPersonnelJerseys(roster, personnelIndex) {
  return roster.map((player) => {
    if (player.jersey) {
      return player;
    }
    const label = matchPersonnelLabel(player, personnelIndex);
    const jerseys = label ? [...personnelIndex.get(label).jerseys] : [];
    if (jerseys.length === 1) {
      return { ...player, jersey: jerseys[0], jerseySource: "playbook_personnel" };
    }
    return player;
  });
}

function countRoleAssignments(playSets, roster) {
  const counts = new Map(roster.map((player) => [player.playerId, { G: 0, C: 0, K: 0, NW: 0, WW: 0, total: 0 }]));
  const labelToPlayer = new Map();
  for (const player of roster) {
    const parts = player.name.trim().split(/\s+/);
    const first = parts[0];
    const lastInitial = parts.at(-1)?.[0];
    for (const label of [player.name, player.shortName, first, lastInitial ? `${first} ${lastInitial}` : ""]) {
      if (label) {
        labelToPlayer.set(label, player.playerId);
      }
    }
  }

  for (const { setDoc } of playSets) {
    const group = setDoc.personnel_2026_27?.with_kyle;
    if (!group || typeof group !== "object") continue;
    for (const [role, raw] of Object.entries(group)) {
      const label = personnelName(raw);
      const playerId = labelToPlayer.get(label);
      if (!playerId || !counts.has(playerId)) continue;
      const bucket = counts.get(playerId);
      if (role in bucket) {
        bucket[role] += 1;
      }
      bucket.total += 1;
    }
  }
  return counts;
}

function pickPlayerForSlot(slot, remaining, roleCounts) {
  const ranked = [...remaining].sort((a, b) => {
    const aCount = roleCounts.get(a.playerId);
    const bCount = roleCounts.get(b.playerId);
    const aScore = slot.playbookRoles.reduce((sum, role) => sum + (aCount?.[role] ?? 0), 0);
    const bScore = slot.playbookRoles.reduce((sum, role) => sum + (bCount?.[role] ?? 0), 0);
    if (bScore !== aScore) return bScore - aScore;
    if ((bCount?.total ?? 0) !== (aCount?.total ?? 0)) return (bCount?.total ?? 0) - (aCount?.total ?? 0);
    return a.playerId.localeCompare(b.playerId);
  });
  return ranked[0];
}

export function buildDefaultPlayers(roster, playSets) {
  const activeRoster = roster.filter((player) => player.status === "active" || player.status === "fly_in");
  if (activeRoster.length < 4) {
    throw new SyncValidationError(`roster has ${activeRoster.length} active players; need at least 4`);
  }
  const roleCounts = countRoleAssignments(playSets, activeRoster);
  const remaining = [...activeRoster];
  const starters = [];
  for (const slot of ROLE_SLOTS) {
    const picked = pickPlayerForSlot(slot, remaining, roleCounts);
    remaining.splice(
      remaining.findIndex((player) => player.playerId === picked.playerId),
      1,
    );
    starters.push({
      id: slot.id,
      name: picked.shortName,
      team: "home",
      role: slot.role,
      active: true,
      playerId: picked.playerId,
      jersey: picked.jersey,
    });
  }
  const subs = remaining
    .sort((a, b) => a.playerId.localeCompare(b.playerId))
    .map((player, index) => ({
      id: `home-sub-${index + 1}`,
      name: player.shortName,
      team: "home",
      role: "Substitute",
      active: false,
      playerId: player.playerId,
      jersey: player.jersey,
    }));
  return [...starters, ...subs, ...AWAY_PLACEHOLDERS];
}

function toPlayRecord(entry, uniqued) {
  const { setDoc, relativePath } = entry;
  const sourceUrl = githubSourceUrl(relativePath);
  return {
    id: uniqued.id,
    playId: setDoc.id,
    name: setDoc.name,
    type: setDoc.stats_bridge.ps_stats_type,
    artUrl: sourceUrl,
    gifUrl: "",
    sourceUrl,
    setPieceCode: setDoc.stats_bridge.ps_stats_set_piece_code,
    reads: readTags(setDoc),
    active: true,
  };
}

function toManifestPlay(entry, uniqued) {
  const { setDoc, relativePath } = entry;
  return {
    play_id: setDoc.id,
    ps_stats_play_id: uniqued.id,
    ps_stats_play_id_source: setDoc.stats_bridge.ps_stats_play_id,
    name: setDoc.name,
    status: setDoc.status ?? "",
    phase: setDoc.situation.phase,
    restart: setDoc.situation.restart,
    zone: setDoc.situation.zone ?? "",
    side: setDoc.situation.side ?? "",
    formation: setDoc.situation.formation ?? "",
    set_piece_code: setDoc.stats_bridge.ps_stats_set_piece_code,
    comms: {
      call_word: setDoc.comms?.call_word ?? "",
      caller: setDoc.comms?.caller ?? "",
      trigger_word: setDoc.comms?.trigger_word ?? "",
      reset_cue: setDoc.comms?.reset_cue ?? "",
    },
    read_tags: readTags(setDoc),
    reads: mapReads(setDoc),
    personnel_2026_27: setDoc.personnel_2026_27 ?? {},
    film_clips: asArray(setDoc.film_clips),
    legal_passed: legalPassed(setDoc),
    legal_summary: legalSummary(setDoc),
    yaml_path: `ducks-agent/${relativePath}`,
  };
}

function toScoutingRecord(entry) {
  const { setDoc, relativePath } = entry;
  return {
    id: setDoc.id,
    name: setDoc.name,
    kind: "scouting",
    team: setDoc.team ?? "",
    perspective: setDoc.perspective ?? "",
    status: setDoc.status ?? "",
    restart: setDoc.situation?.restart ?? "",
    zone: setDoc.situation?.zone ?? "",
    side: setDoc.situation?.side ?? "",
    reads: readTags(setDoc),
    scouting_roster: setDoc.scouting_roster ?? {},
    sourceUrl: githubSourceUrl(relativePath),
    yaml_path: `ducks-agent/${relativePath}`,
    active: false,
  };
}

function readSourceCommit(sourceRoot) {
  try {
    return execFileSync("git", ["-C", sourceRoot, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

export function generateSyncArtifacts(sourceRoot) {
  const resolved = path.resolve(sourceRoot);
  const setsDir = path.join(resolved, "playbook", "sets");
  const scoutingDir = path.join(setsDir, "scouting");
  if (!fs.existsSync(setsDir)) {
    throw new SyncValidationError(`${setsDir}: playbook/sets directory missing`);
  }

  const playSets = loadSets(setsDir, "play", "playbook/sets");
  const scoutingSets = loadSets(scoutingDir, "scouting", "playbook/sets/scouting");
  const personnelIndex = collectPersonnelIndex(playSets);
  const roster = applyPersonnelJerseys(loadRoster(resolved), personnelIndex);
  const players = buildDefaultPlayers(roster, playSets);

  const bridgePlays = playSets.map((entry) => ({
    yamlId: entry.setDoc.id,
    bridgeId: entry.setDoc.stats_bridge.ps_stats_play_id,
    side: entry.setDoc.situation.side ?? "",
    entry,
  }));
  const uniqued = uniquifyPlayIds(bridgePlays);
  const uniquedByYamlId = new Map(uniqued.map((play) => [play.yamlId, play]));

  const defaultPlays = playSets.map((entry) => toPlayRecord(entry, uniquedByYamlId.get(entry.setDoc.id)));
  const playIds = defaultPlays.map((play) => play.id);
  if (new Set(playIds).size !== playIds.length) {
    throw new SyncValidationError("generated DEFAULT_PLAYS ids are not unique");
  }

  const playsFile = {
    schema: GENERATED_PLAYS_SCHEMA,
    source: "ducks-agent/playbook/sets",
    count: defaultPlays.length,
    plays: defaultPlays,
  };

  const playersFile = {
    schema: GENERATED_PLAYERS_SCHEMA,
    source: "ducks-agent/team/players",
    homeTeam: "Ducks",
    count: players.length,
    players,
  };

  const rosterFile = {
    schema: GENERATED_ROSTER_SCHEMA,
    source: "ducks-agent/team/players",
    season: "2026-27",
    count: roster.length,
    players: roster.map((player) => ({
      playerId: player.playerId,
      name: player.name,
      shortName: player.shortName,
      jersey: player.jersey,
      jerseySource: player.jerseySource,
      status: player.status,
      season: player.season,
      sourcePath: player.sourcePath,
    })),
  };

  const playbookFile = {
    schema: MANIFEST_SCHEMA,
    playbook_schema: PLAYBOOK_SCHEMA,
    source_repo: "stawickibart/ducks-agent",
    source_commit: readSourceCommit(resolved),
    count: playSets.length,
    scouting_count: scoutingSets.length,
    ps_stats_default_plays: defaultPlays,
    v4_sp_playbook: playSets.map((entry) => toManifestPlay(entry, uniquedByYamlId.get(entry.setDoc.id))),
    scouting_sets: scoutingSets.map(toScoutingRecord),
  };

  const metaFile = {
    schema: "ps-stats-ducks-agent-sync-meta-v1",
    source_repo: "stawickibart/ducks-agent",
    source_commit: playbookFile.source_commit,
    finalized_set_count: playSets.length,
    scouting_set_count: scoutingSets.length,
    roster_count: roster.length,
    outputs: [
      "src/data/plays.generated.json",
      "src/data/players.generated.json",
      "src/data/roster.generated.json",
      "src/data/playbook.generated.json",
      "src/data/sync-meta.generated.json",
    ],
  };

  return {
    playsFile,
    playersFile,
    rosterFile,
    playbookFile,
    metaFile,
    files: {
      "src/data/plays.generated.json": playsFile,
      "src/data/players.generated.json": playersFile,
      "src/data/roster.generated.json": rosterFile,
      "src/data/playbook.generated.json": playbookFile,
      "src/data/sync-meta.generated.json": metaFile,
    },
  };
}

export function writeSyncArtifacts(repoRoot, artifacts) {
  const written = [];
  for (const [relativePath, value] of Object.entries(artifacts.files)) {
    const outputPath = path.join(repoRoot, relativePath);
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const next = stableStringify(value);
    const previous = fs.existsSync(outputPath) ? fs.readFileSync(outputPath, "utf8") : null;
    if (previous !== next) {
      fs.writeFileSync(outputPath, next);
      written.push(relativePath);
    }
  }
  return written;
}

export function checkSyncArtifacts(repoRoot, artifacts) {
  const mismatches = [];
  for (const [relativePath, value] of Object.entries(artifacts.files)) {
    const outputPath = path.join(repoRoot, relativePath);
    const expected = stableStringify(value);
    if (!fs.existsSync(outputPath)) {
      mismatches.push(`${relativePath} is missing`);
      continue;
    }
    const actual = fs.readFileSync(outputPath, "utf8");
    if (actual !== expected) {
      mismatches.push(`${relativePath} is stale`);
    }
  }
  return mismatches;
}

export function resolveDucksAgentSource({ source, cwd = process.cwd(), cloneIfMissing = true } = {}) {
  const candidates = [
    source,
    process.env.DUCKS_AGENT_PATH,
    "/tmp/ducks-agent",
    path.resolve(cwd, "../ducks-agent"),
    path.resolve(cwd, ".cache/ducks-agent"),
  ].filter(Boolean);

  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (fs.existsSync(path.join(resolved, "playbook", "sets"))) {
      return resolved;
    }
  }

  if (!cloneIfMissing) {
    throw new SyncValidationError(
      "ducks-agent source not found. Pass --source, set DUCKS_AGENT_PATH, or clone stawickibart/ducks-agent.",
    );
  }

  const cloneTarget = "/tmp/ducks-agent";
  execFileSync("git", ["clone", "--depth", "1", "--branch", "main", DUCKS_AGENT_REPO, cloneTarget], {
    stdio: "inherit",
  });
  return cloneTarget;
}
