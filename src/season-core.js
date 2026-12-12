import { percentage, playerMetrics, trackedPlayerIds, attackingTeamOf, teamMetrics, SHOT_EVENT_TYPES } from "./analysis-core.js";
import { HANDBALL_ID_FIELDS, normalizeHandballNetId } from "./roster.js";

const SHOT_TYPES = SHOT_EVENT_TYPES;

function gamePlayerLookup(game) {
  const players = new Map();
  for (const team of ["home", "away"]) for (const player of game?.state?.[team]?.players || [])
    players.set(String(player.id), {...player, team});
  return id => players.get(String(id)) || null;
}

export function seasonGameSummary(game) {
  const events = game?.state?.events || [];
  const own = game?.ownTeam;
  const opponent = game?.opponentTeam || (own === "home" ? "away" : "home");
  const getPlayer = gamePlayerLookup(game);
  const ownShots = events.filter(event => SHOT_TYPES.includes(event.type) && attackingTeamOf(event,getPlayer) === own);
  const opponentShots = events.filter(event => SHOT_TYPES.includes(event.type) && attackingTeamOf(event,getPlayer) === opponent);
  const metrics = teamMetrics(events,own,getPlayer);
  return {
    goals: metrics.goals,
    against: opponentShots.filter(event => event.type === "goal").length,
    ownShots: ownShots.length,
    oppShots: opponentShots.length,
    saves: metrics.saves,
    errors: metrics.errors,
    shotPct: metrics.shotRate,
    savePct: metrics.saveRate
  };
}

export function seasonAttackTeam(event, getPlayer = () => null) {
  return attackingTeamOf(event,getPlayer);
}

export function seasonTeamAggregate(games = [], role = "own") {
  let decided = 0;
  let goals = 0;
  let misses = 0;
  let saves = 0;
  let against = 0;
  let errors = 0;
  let blocks = 0;
  let steals = 0;
  let penalties = 0;

  for (const game of games) {
    const team = role === "own" ? game.ownTeam : game.opponentTeam;
    const opponent = team === "home" ? "away" : "home";
    const events = game?.state?.events || [];

    const getPlayer = gamePlayerLookup(game);
    const teamShots = events.filter(
      (event) =>
        SHOT_TYPES.includes(event.type) &&
        seasonAttackTeam(event, getPlayer) === team
    );

    decided += teamShots.filter((event) => event.type !== "shot").length;
    goals += teamShots.filter((event) => event.type === "goal").length;
    misses += teamShots.filter((event) => event.type === "miss").length;

    saves += events.filter(
      (event) => event.type === "save" && event.team === team
    ).length;
    against += events.filter(
      (event) => event.type === "goal" && event.team === opponent
    ).length;
    errors += events.filter(
      (event) => event.type === "error" && event.team === team
    ).length;
    blocks += events.filter(
      (event) => event.type === "block" && event.team === team
    ).length;
    steals += events.filter(
      (event) => event.type === "steal" && event.team === team
    ).length;

    for (const event of events) {
      if (event.team !== team) continue;
      if (event.type === "2min" || event.type === "red") penalties += 1;
      else if (event.type === "2plus2") penalties += 2;
    }
  }

  return {
    goals,
    against,
    decidedShots: decided,
    misses,
    shotRate: percentage(goals, decided),
    attackEff: percentage(goals, decided + errors),
    saves,
    saveRate: percentage(saves, saves + against),
    steals,
    blocks,
    errors,
    penalties
  };
}


export function seasonPlayerFallbackKey(player) {
  if (!player) return null;
  const first = String(player.vorname || "").trim().toLocaleLowerCase("de");
  const last = String(player.nachname || "").trim().toLocaleLowerCase("de");
  const nr = String(player.nr ?? "").trim();
  if (!first && !last) return null;
  return [last, first, nr].join("|");
}

export function seasonPlayerNameKey(player) {
  if (!player) return null;
  const first = String(player.vorname || "").trim().toLocaleLowerCase("de");
  const last = String(player.nachname || "").trim().toLocaleLowerCase("de");
  if (!first && !last) return null;
  return [last, first].join("|");
}

function seasonHandballId(player) {
  for (const field of HANDBALL_ID_FIELDS) {
    const id = normalizeHandballNetId(player?.[field]);
    if (id) return id.toLowerCase();
  }
  return "";
}

export function seasonPlayerIdentityKey(player) {
  if (!player) return null;
  const handballNetId = seasonHandballId(player);
  if (handballNetId) return "h360:" + handballNetId;
  const fallback = seasonPlayerFallbackKey(player);
  return fallback ? "legacy:" + fallback : null;
}

function fullPlayerName(player) {
  const first = String(player?.vorname || "").trim();
  const last = String(player?.nachname || "").trim();
  let name = [first, last].filter(Boolean).join(" ");
  if (!first || !last) {
    const parts = name.split(",").map(part => part.trim());
    if (parts.length === 2 && parts.every(Boolean)) name = parts.reverse().join(" ");
    if (name.split(/\s+/).length < 2) return null;
  }
  return name.normalize("NFC").toLocaleLowerCase("de")
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[\s\p{Dash_Punctuation}]+/gu, " ")
    .trim();
}

export function createSeasonPlayerKeyResolver(games = []) {
  const names = new Map();

  for (const game of games) {
    const teams = ["home", "away"].includes(game?.ownTeam) ? [game.ownTeam] : ["home", "away"];
    for (const team of teams) {
      const jerseysByName = new Map();
      for (const player of game?.state?.[team]?.players || []) {
        const fullName = fullPlayerName(player);
        if (!fullName) continue;
        const group = names.get(fullName) || { ids: new Set(), keys: new Set(), splitKeys: new Set(), ambiguous: false };
        names.set(fullName, group);
        const id = seasonHandballId(player);
        if (id) group.ids.add(id);
        const key = seasonPlayerNameKey(player);
        group.keys.add(key);
        if (String(player.vorname || "").trim() && String(player.nachname || "").trim()) group.splitKeys.add(key);

        const jersey = String(player.nr ?? "").trim();
        if (!jersey) continue;
        const entries = jerseysByName.get(fullName) || [];
        entries.push({ id, jersey });
        jerseysByName.set(fullName, entries);
      }
      for (const [name, entries] of jerseysByName) {
        if (entries.some(a => entries.some(b => a.jersey !== b.jersey && (!a.id || a.id !== b.id)))) {
          names.get(name).ambiguous = true;
        }
      }
    }
  }

  const keysByName = new Map();
  for (const [name, group] of names) {
    if (group.ambiguous || group.ids.size > 1) continue;
    const keys = group.splitKeys.size ? group.splitKeys : group.keys;
    keysByName.set(name, group.ids.size ? "h360:" + [...group.ids][0] : "name:" + [...keys].sort()[0]);
  }

  return player => {
    const key = seasonPlayerIdentityKey(player);
    if (!key || key.startsWith("h360:")) return key;
    return keysByName.get(fullPlayerName(player)) || key;
  };
}

export function groupMatchPlayers(gameState, team) {
  const resolve = createSeasonPlayerKeyResolver([{ state: gameState, ownTeam: team }]);
  const groups = new Map();
  for (const player of gameState?.[team]?.players || []) {
    const key = resolve(player) || player;
    const group = groups.get(key) || { player, ids: new Set(), isTW: false };
    group.ids.add(String(player.id));
    group.isTW ||= Boolean(player.isTW);
    if (seasonPlayerLabelPriority(player) > seasonPlayerLabelPriority(group.player)) group.player = player;
    groups.set(key, group);
  }
  return [...groups.values()];
}

function seasonPlayerLabelPriority(player) {
  return (seasonHandballId(player) ? 4 : 0) +
    (String(player.nr ?? "").trim() ? 2 : 0) +
    (String(player.vorname || "").trim() && String(player.nachname || "").trim() ? 1 : 0);
}

/** Stored season-only mappings, never changes a match roster or event. */
export function normalizeSeasonPlayerAliases(aliases = {}) {
  if (!aliases || typeof aliases !== "object" || Array.isArray(aliases)) return {};
  return Object.fromEntries(Object.entries(aliases).filter(([source, target]) =>
    /^(h360:|name:|legacy:)/.test(source) &&
    typeof target === "string" &&
    /^(h360:|name:|legacy:)/.test(target) && source !== target
  ));
}

export function resolveSeasonPlayerAliasKey(key, aliases = {}) {
  if (!key) return null;
  let current = key;
  const visited = new Set();
  while (Object.prototype.hasOwnProperty.call(aliases, current)) {
    if (visited.has(current)) return key; // never follow a corrupt cycle
    visited.add(current);
    current = aliases[current];
  }
  return current;
}

export function setSeasonPlayerAlias(aliases, source, target) {
  const next = normalizeSeasonPlayerAliases(aliases);
  if (!source || !target || source === target) throw new Error("Zwei unterschiedliche Spieler auswählen.");
  const destination = resolveSeasonPlayerAliasKey(target, next);
  if (destination === source || destination === resolveSeasonPlayerAliasKey(source, next)) {
    throw new Error("Diese Zusammenführung würde eine Schleife oder doppelte Zuordnung erzeugen.");
  }
  next[source] = destination;
  return next;
}

export function createAliasedSeasonPlayerKeyResolver(games = [], aliases = {}) {
  const base = createSeasonPlayerKeyResolver(games);
  if (!Object.keys(aliases).length) return base;
  const currentKeys = new Set();
  const oldKeyCandidates = new Map();
  for (const game of games) {
    const teams = ["home", "away"].includes(game?.ownTeam) ? [game.ownTeam] : ["home", "away"];
    for (const team of teams) {
      for (const player of game?.state?.[team]?.players || []) {
        const key = base(player);
        if (!key) continue;
        currentKeys.add(key);
        const name = seasonPlayerNameKey(player);
        if (!name || seasonHandballId(player)) continue;
        const oldKey = "name:" + name;
        const keys = oldKeyCandidates.get(oldKey) || new Set();
        keys.add(key);
        oldKeyCandidates.set(oldKey, keys);
      }
    }
  }
  return player => {
    const key = base(player);
    if (!key) return null;
    const legacyName = seasonPlayerNameKey(player);
    const oldKey = legacyName ? "name:" + legacyName : null;
    const manualSource = !seasonHandballId(player) && oldKeyCandidates.get(oldKey)?.size === 1 &&
      Object.hasOwn(aliases, oldKey) && !Object.hasOwn(aliases, key) ? oldKey : key;
    const target = resolveSeasonPlayerAliasKey(manualSource, aliases);
    if (currentKeys.has(target)) return target;
    const candidates = oldKeyCandidates.get(target);
    return candidates?.size === 1 ? [...candidates][0] : target;
  };
}


export function seasonPlayerAggregate(
  games = [],
  {
    playerKey,
    participantsOnly = false,
    playerLabel = (player) =>
      [player?.vorname, player?.nachname].filter(Boolean).join(" ").trim() || "Unbekannt"
  } = {}
) {
  if (typeof playerKey !== "function") {
    throw new TypeError("seasonPlayerAggregate benötigt eine playerKey-Funktion.");
  }

  const aggregated = new Map();

  for (const game of games) {
    const ownTeam = game?.ownTeam;
    const state = game?.state;
    if (!state || !ownTeam) continue;

    const allPlayers = [
      ...(state.home?.players || []).map((player) => ({ ...player, team: "home" })),
      ...(state.away?.players || []).map((player) => ({ ...player, team: "away" }))
    ];
    const getPlayer = (id) =>
      allPlayers.find((player) => String(player.id) === String(id)) || null;

    const roster = state[ownTeam]?.players || [];
    const tracked = participantsOnly ? trackedPlayerIds(state.events, ownTeam) : null;
    const confirmedKeys = tracked
      ? new Set(roster.filter(player => tracked.has(String(player.id))).map(playerKey))
      : null;
    for (const player of roster) {
      const key = playerKey(player);
      if (!key || (confirmedKeys && !confirmedKeys.has(key))) continue;

      const stats = playerMetrics({
        player,
        team: ownTeam,
        ownTeam,
        events: state.events || [],
        gameState: state,
        getPlayer
      });

      if (!aggregated.has(key)) {
        aggregated.set(key, {
          key,
          label: playerLabel(player),
          labelPriority: seasonPlayerLabelPriority(player),
          isTW: Boolean(player.isTW),
          games: new Set(),
          shots: 0,
          decidedShots: 0,
          goals: 0,
          assists: 0,
          saves: 0,
          against: 0,
          penalties: 0,
          errors: 0
        });
      }

      const target = aggregated.get(key);
      const priority = seasonPlayerLabelPriority(player);
      if (priority > target.labelPriority) {
        target.label = playerLabel(player);
        target.labelPriority = priority;
      }
      target.isTW = target.isTW || Boolean(player.isTW);
      target.games.add(game.id);

      if (!player.isTW) {
        target.shots += Number(stats.attempts) || 0;
        target.decidedShots += Number(stats.decidedAttempts) || 0;
        target.goals += Number(stats.goals) || 0;
      }

      target.assists += Number(stats.assists) || 0;
      target.saves += Number(stats.saves) || 0;
      target.against += Number(stats.conceded) || 0;
      target.penalties += Number(stats.penalties) || 0;
      target.errors += Number(stats.errors) || 0;
    }
  }

  return [...aggregated.values()].map((player) => ({
    ...player,
    rate: player.isTW
      ? percentage(player.saves, player.saves + player.against)
      : percentage(player.goals, player.decidedShots),
    value: player.isTW ? player.saves : player.goals
  }));
}


export function seasonEventPlayerKey(event, game, playerKey) {
  if (!event || !game?.state || typeof playerKey !== "function") return null;

  const players = [
    ...(game.state.home?.players || []),
    ...(game.state.away?.players || [])
  ];

  const id =
    event.type === "save"
      ? event.pId ?? event.throwerId
      : event.pId ?? event.throwerId ?? event.attackerId;

  const player = players.find((candidate) => String(candidate.id) === String(id));
  if (player) return playerKey(player);

  const name = String(
    event.pName || event.throwerName || event.attackerName || ""
  )
    .trim()
    .toLocaleLowerCase("de");

  return name ? name + "|event" : null;
}

export function seasonEventMatchesTeam(event, game, filter) {
  if (filter === "all") return true;
  const team = filter === "own" ? game?.ownTeam : game?.opponentTeam;
  return (
    event?.team === team ||
    (event?.playerTags || []).some((tag) => tag.team === team)
  );
}

export function seasonEventMatchesPlayer(event, game, key, playerKey) {
  if (key === "all") return true;
  if (!event || typeof playerKey !== "function") return false;
  const teams = ["home", "away"].includes(game?.ownTeam) ? [game.ownTeam] : ["home", "away"];
  const players = teams.flatMap(team => game?.state?.[team]?.players || []);
  const primaryId = event.type === "save"
    ? event.pId ?? event.throwerId
    : event.pId ?? event.throwerId ?? event.attackerId;
  const references = [primaryId, ...(event.playerTags || []).map(tag => tag.pId)]
    .filter(id => id !== undefined && id !== null).map(String);
  return players.some(player => references.includes(String(player.id)) && playerKey(player) === key);
}

export function seasonMatchesType(event, type) {
  return (
    type === "all" ||
    (type === "shot" &&
      ["shot", "goal", "miss", "save", "block"].includes(event?.type)) ||
    (type === "2min" && ["2min", "2plus2"].includes(event?.type)) ||
    event?.type === type
  );
}

export function seasonDimension(value, filter) {
  return (
    filter === "all" ||
    (filter === "OT" && ["OTL", "OTM", "OTR"].includes(String(value ?? ""))) ||
    String(value ?? "") === String(filter)
  );
}

export function filterSeasonEntries(
  games = [],
  {
    team = "all",
    player = "all",
    type = "all",
    zone = "all",
    target = "all",
    phase = "all",
    tag = "all",
    playerKey
  } = {}
) {
  const out = [];

  for (const game of games) {
    for (const event of game?.state?.events || []) {
      const tags = Array.isArray(event.tags) ? event.tags.map(String) : [];

      if (
        !seasonEventMatchesTeam(event, game, team) ||
        !seasonEventMatchesPlayer(event, game, player, playerKey) ||
        !seasonMatchesType(event, type) ||
        !seasonDimension(event.z, zone) ||
        !seasonDimension(event.gz, target) ||
        !seasonDimension(event.attackPhase, phase) ||
        (tag !== "all" && !tags.includes(tag))
      ) {
        continue;
      }

      out.push({ game, event });
    }
  }

  return out;
}

export function filterSeasonShots(
  games = [],
  role = "all",
  {
    team = "all",
    player = "all",
    zone = "all",
    target = "all",
    phase = "all",
    tag = "all",
    playerKey
  } = {}
) {
  const out = [];

  for (const game of games) {
    for (const event of game?.state?.events || []) {
      if (!SHOT_TYPES.includes(event?.type)) continue;

      const attackTeam = seasonAttackTeam(event, gamePlayerLookup(game));
      const wanted =
        role === "own"
          ? game.ownTeam
          : role === "opponent"
            ? game.opponentTeam
            : null;

      if (wanted && attackTeam !== wanted) continue;
      if (team !== "all" && !seasonEventMatchesTeam(event, game, team)) continue;
      if (!seasonEventMatchesPlayer(event, game, player, playerKey)) continue;
      if (!seasonDimension(event.z, zone)) continue;
      if (!seasonDimension(event.gz, target)) continue;
      if (!seasonDimension(event.attackPhase, phase)) continue;

      const tags = Array.isArray(event.tags) ? event.tags.map(String) : [];
      if (tag !== "all" && !tags.includes(tag)) continue;

      out.push({ game, event });
    }
  }

  return out;
}
