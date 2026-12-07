/**
 * Command layer: the single write entry point `applyCommand(state, command)`.
 *
 * Every command is validated against the current phase and resources; a
 * rejected command returns the original state untouched with a reason. An
 * accepted command operates on a deep copy, so callers may keep old states
 * (undo, replays, previews) safely.
 */
import {
  AP_PER_TURN,
  BUILDINGS,
  CARDS,
  CONTENT_VERSION,
  EVENT_COOLDOWN,
  FACTION_IDS,
  FACTION_REWARD,
  FLOODWALL_COST,
  FRIENDLY_SUPPORT,
  HAND_SIZE,
  LOAN_AMOUNT,
  LOAN_REPAYMENTS,
  MAX_ACTIVE_EVENTS,
  PERK_IDS,
  PETITION_THRESHOLD,
  PLEDGES,
  PLEDGE_IDS,
  ROAD_COST,
  RULES_VERSION,
  SAVE_VERSION,
  SCENARIOS,
  START_FOOD,
  START_POPULATION,
  STARTUP_OFFER_COST,
  TERM_GOAL_PENALTY,
  TERM_LENGTH,
  TECH_IDS,
  TOTAL_TURNS,
  cardCost,
  cardDuration,
  cardParam,
  startingDeckFor,
} from "./content.ts";
import type { GoalContext } from "./content.ts";
import {
  categoryOf,
  currentOperations,
  deckSize,
  deepClone,
  findBuilding,
  isElectionTurn,
  listBuildings,
  orthBuildings,
  policyActive,
  termOfTurn,
  tileAt,
  tileIndex,
  adjacentToRoad,
} from "./helpers.ts";
import { generateMap, orthNeighbors } from "./mapGen.ts";
import { add, div, fromJSON, gte, mul, rational, sub, sum, toJSON, toRounded } from "./rational.ts";
import type { Rational } from "./rational.ts";
import { cursorFor, deriveStreams, normalizeSeed } from "./rng.ts";
import { computeSettlement } from "./settlement.ts";
import type { SettlementOutcome } from "./settlement.ts";
import type {
  ActiveCityEvent,
  BuildingCategory,
  BuildingInstance,
  CardDefId,
  CardInstance,
  CityEventType,
  CommandResult,
  Coord,
  ElectionResult,
  EndReason,
  FactionId,
  GameCommand,
  GameEvent,
  GameState,
  NewRunConfig,
  PerkId,
  PledgeId,
  TechId,
  TurnState,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

function freshTurnState(): TurnState {
  return {
    buildDiscount: 0,
    buildApDiscount: 0,
    taxLevies: 0,
    supportMods: { union: 0, capitalists: 0, residents: 0, environmentalists: 0, technocrats: 0 },
    civicDiscountUsed: false,
    pendingDiscards: 0,
    deadlockAtStart: false,
  };
}

export function createInitialState(config: NewRunConfig): GameState {
  const seed = normalizeSeed(config.seed);
  const scenarioId = config.scenarioId ?? "port_city";
  const mayorId = config.mayorId ?? "developer";
  const scenario = SCENARIOS[scenarioId];
  const rng = deriveStreams(seed);
  const gen = generateMap(cursorFor(rng, "terrain"));

  let nextBuildingId = 1;
  for (const p of gen.initialBuildings) {
    const tile = gen.map.tiles[tileIndex(p.x, p.y)];
    if (!tile) throw new Error("initial building out of bounds");
    tile.building = {
      id: nextBuildingId++,
      defId: p.defId,
      x: p.x,
      y: p.y,
      upgraded: false,
      paused: false,
      priority: 1,
      card: null,
      builtTurn: 0,
      lastStatus: "active",
      lastIssue: null,
    };
  }

  const deckIds = startingDeckFor(mayorId, scenario.extraStartingCards);
  const instances: CardInstance[] = deckIds.map((defId, i) => ({ instanceId: i + 1, defId, upgraded: false }));
  const drawPile = cursorFor(rng, "shuffle").shuffle(instances);

  const eventRng = cursorFor(rng, "event");
  const recessionTurn = scenario.recession ? eventRng.range(19, 22) : null;

  const state: GameState = {
    version: { rules: RULES_VERSION, content: CONTENT_VERSION, save: SAVE_VERSION },
    seed,
    scenarioId,
    mayorId,
    turn: 1,
    phase: "planning",
    seq: 0,
    rng,
    map: gen.map,
    nextBuildingId,
    nextCardInstanceId: instances.length + 1,
    cards: { drawPile, hand: [], playedTemp: [], discardPile: [], activePolicies: [], removedPile: [] },
    techBook: [],
    resources: {
      funds: scenario.startFunds,
      population: START_POPULATION,
      food: START_FOOD,
      ore: 0,
      steel: 0,
      goods: 0,
      research: 0,
      pollution: 0,
      happiness: 60,
      congestion: 0,
    },
    ap: AP_PER_TURN,
    turnState: freshTurnState(),
    holdExports: false,
    loan: { repayments: [] },
    bankruptcyStreak: 0,
    recoveryNeeded: 0,
    cumulativeExports: 0,
    cumulativeResearch: 0,
    everFormedDistricts: [],
    term: {
      index: 1,
      pledgeOptions: [],
      pledge: null,
      supportHistory: [],
      snapshots: [],
      startPopulation: START_POPULATION,
      loansTaken: 0,
    },
    electionsWon: 0,
    elections: [],
    pendingElection: null,
    factions: {
      union: { weight: 2, support: 50 },
      capitalists: { weight: 2, support: 50 },
      residents: { weight: 2, support: 50 },
      environmentalists: { weight: 2, support: 50 },
      technocrats: { weight: 2, support: 50 },
    },
    events: {
      active: [],
      cooldownUntil: {},
      nextEventId: 1,
      recessionTurn,
      forcedFloodTurns: scenario.forcedFloodTurns.slice(),
      history: [],
    },
    rewards: {
      unlocked: scenario.initialUnlocked.slice(),
      guaranteed: [],
      offer: [],
      offeredHistory: [],
    },
    perks: { options: [], active: null, next: null },
    lastReport: null,
    history: [],
    ended: null,
  };
  // Initial faction display = projected first settlement (pure, no RNG).
  state.factions = computeSettlement(state).factions;
  beginTurn(state, []);
  return state;
}

// ---------------------------------------------------------------------------
// Card helpers
// ---------------------------------------------------------------------------

function drawCards(state: GameState, n: number, events: GameEvent[]): CardInstance[] {
  const drawn: CardInstance[] = [];
  const z = state.cards;
  for (let i = 0; i < n; i++) {
    if (z.drawPile.length === 0) {
      if (z.discardPile.length === 0) break;
      z.drawPile = cursorFor(state.rng, "shuffle").shuffle(z.discardPile);
      events.push({ type: "deck_reshuffled", count: z.discardPile.length });
      z.discardPile = [];
    }
    const c = z.drawPile.shift() as CardInstance;
    z.hand.push(c);
    drawn.push(c);
  }
  if (drawn.length > 0) events.push({ type: "cards_drawn", instanceIds: drawn.map((c) => c.instanceId) });
  return drawn;
}

function handSize(state: GameState): number {
  return HAND_SIZE + (state.perks.active === "efficient_admin" ? 1 : 0);
}

export interface PlayCost {
  funds: number;
  ap: number;
  usesCivicDiscount: boolean;
}

/** Effective cost of playing `card` right now (discounts applied). */
export function effectivePlayCost(state: GameState, card: CardInstance): PlayCost {
  const base = cardCost(card.defId, card.upgraded);
  const def = CARDS[card.defId];
  if (def.kind !== "construction") return { funds: base.funds, ap: base.ap, usesCivicDiscount: false };
  let funds = base.funds - state.turnState.buildDiscount;
  let usesCivicDiscount = false;
  const bdef = def.building ? BUILDINGS[def.building] : null;
  if (state.perks.active === "civic_discount" && !state.turnState.civicDiscountUsed && bdef?.publicFacility) {
    funds -= 2;
    usesCivicDiscount = true;
  }
  return {
    funds: Math.max(0, funds),
    ap: Math.max(0, base.ap - state.turnState.buildApDiscount),
    usesCivicDiscount,
  };
}

/** Null when (x, y) is a legal site for the construction card, otherwise the reason. */
export function constructionTargetError(state: GameState, defId: CardDefId, target: Coord | undefined): string | null {
  const def = CARDS[defId];
  if (!def.building) return "建設カードではありません";
  if (!target) return "建設先を指定してください";
  const tile = tileAt(state, target.x, target.y);
  if (!tile) return "盤面の外です";
  if (tile.building) return "既に施設があります";
  if (tile.hasRoad) return "道路があります";
  const need = BUILDINGS[def.building].terrain;
  if (tile.terrain !== need) {
    return need === "ore" ? "鉱山は鉱床に建設します" : need === "waterfront" ? "港は水際に建設します" : "平地に建設します";
  }
  if (!adjacentToRoad(state, target.x, target.y)) return "道路に直交隣接していません";
  return null;
}

function techRequirementError(state: GameState, card: CardInstance): string | null {
  const id = card.defId as TechId;
  if (state.techBook.includes(id)) return "既に技術帳に登録済みです";
  const ops = currentOperations(state);
  const univActive = listBuildings(state).some((b) => categoryOf(b) === "university" && ops.status.get(b.id) === "active");
  if (!univActive) return "稼働中の大学が必要です";
  const need = cardParam(card.defId, card.upgraded, "research");
  if (state.resources.research < need) return `研究${need}が必要です（現在${state.resources.research}）`;
  return null;
}

/** Null when the card can be played with the given target, otherwise the reason. */
export function playCardError(state: GameState, card: CardInstance, target?: Coord): string | null {
  const def = CARDS[card.defId];
  const cost = effectivePlayCost(state, card);
  if (state.ap < cost.ap) return `行政力が足りません（必要${cost.ap}）`;
  if (cost.funds > 0 && state.resources.funds < cost.funds) return `資金が足りません（必要${cost.funds}）`;
  switch (def.kind) {
    case "construction":
      return constructionTargetError(state, card.defId, target);
    case "policy":
      if (state.cards.activePolicies.some((p) => p.card.defId === card.defId)) return "同名の政策が施行中です";
      return null;
    case "tech":
      return techRequirementError(state, card);
    default:
      return null;
  }
}

/** All legal construction sites for a card in hand (empty for non-construction cards). */
export function validTargets(state: GameState, card: CardInstance): Coord[] {
  const def = CARDS[card.defId];
  if (def.kind !== "construction") return [];
  const out: Coord[] = [];
  for (const t of state.map.tiles) {
    if (playCardError(state, card, { x: t.x, y: t.y }) === null) out.push({ x: t.x, y: t.y });
  }
  return out;
}

export function canPlayCardAnywhere(state: GameState, card: CardInstance): boolean {
  if (CARDS[card.defId].kind === "construction") return validTargets(state, card).length > 0;
  return playCardError(state, card) === null;
}

/** True when at least one card in hand has a legal play (used for deadlock metrics). */
export function hasLegalCardPlay(state: GameState): boolean {
  return state.cards.hand.some((c) => canPlayCardAnywhere(state, c));
}

// ---------------------------------------------------------------------------
// Turn flow
// ---------------------------------------------------------------------------

function rollPledgeOptions(state: GameState): PledgeId[] {
  const rng = cursorFor(state.rng, "event");
  const eligible = PLEDGE_IDS.filter((id) => PLEDGES[id].minTerm <= state.term.index);
  const shuffled = rng.shuffle(eligible);
  return shuffled.slice(0, 2).sort((a, b) => PLEDGE_IDS.indexOf(a) - PLEDGE_IDS.indexOf(b));
}

function beginTurn(state: GameState, events: GameEvent[]): void {
  const newTerm = (state.turn - 1) % TERM_LENGTH === 0;
  if (newTerm && state.turn > 1) {
    state.term = {
      index: termOfTurn(state.turn),
      pledgeOptions: [],
      pledge: null,
      supportHistory: [],
      snapshots: [],
      startPopulation: state.resources.population,
      loansTaken: 0,
    };
    state.perks.active = state.perks.next;
    state.perks.next = null;
  }
  state.ap = AP_PER_TURN;
  state.turnState = freshTurnState();
  events.push({ type: "turn_started", turn: state.turn, term: state.term.index });
  drawCards(state, Math.max(0, handSize(state) - state.cards.hand.length), events);
  state.turnState.deadlockAtStart = !hasLegalCardPlay(state);
  if (newTerm) {
    state.term.pledgeOptions = rollPledgeOptions(state);
    state.phase = "pledge_select";
    events.push({ type: "pledge_options", options: state.term.pledgeOptions });
  } else {
    state.phase = "planning";
  }
}

function nextTurn(state: GameState, events: GameEvent[]): void {
  state.turn += 1;
  beginTurn(state, events);
}

function endRun(state: GameState, reason: EndReason, events: GameEvent[]): void {
  state.ended = { reason, turn: state.turn };
  state.phase = "ended";
  events.push({ type: "run_ended", reason, turn: state.turn });
}

function unlockCards(state: GameState, ids: readonly CardDefId[], guarantee: boolean, events: GameEvent[]): void {
  const added: CardDefId[] = [];
  for (const id of ids) {
    if (!state.rewards.unlocked.includes(id)) {
      state.rewards.unlocked.push(id);
      added.push(id);
      if (guarantee && !state.rewards.guaranteed.includes(id)) state.rewards.guaranteed.push(id);
    }
  }
  if (added.length > 0) events.push({ type: "cards_unlocked", defIds: added });
}

function lastStatusCounts(state: GameState): Record<BuildingCategory, number> {
  const counts: Record<BuildingCategory, number> = {
    civic: 0,
    residential: 0,
    farm: 0,
    power: 0,
    park: 0,
    workshop: 0,
    mine: 0,
    steel_mill: 0,
    port: 0,
    university: 0,
    station: 0,
    commercial: 0,
  };
  for (const b of listBuildings(state)) if (b.lastStatus === "active") counts[categoryOf(b)]++;
  return counts;
}

/** Goal context as of the most recent settlement (statuses from that settlement). */
export function settledGoalContext(state: GameState): GoalContext {
  return {
    turn: state.turn,
    term: state.term.index,
    population: state.resources.population,
    funds: state.resources.funds,
    food: state.resources.food,
    pollution: state.resources.pollution,
    research: state.resources.research,
    cumulativeResearch: state.cumulativeResearch,
    cumulativeExports: state.cumulativeExports,
    electionsWon: state.electionsWon,
    everFormedDistricts: state.everFormedDistricts,
    techCount: state.techBook.length,
    activeCounts: lastStatusCounts(state),
    snapshots: state.term.snapshots,
    termStartPopulation: state.term.startPopulation,
    loansTaken: state.term.loansTaken,
  };
}

function applySettlement(state: GameState, o: SettlementOutcome, events: GameEvent[]): void {
  const r = state.resources;
  Object.assign(r, o.next);
  for (const m of o.oreMined) {
    const tile = state.map.tiles[m.tile];
    if (tile && tile.oreRemaining !== undefined) tile.oreRemaining = Math.max(0, tile.oreRemaining - m.amount);
  }
  for (const s of o.statuses) {
    const b = findBuilding(state, s.id);
    if (b) {
      b.lastStatus = s.status;
      b.lastIssue = s.issue;
    }
  }
  if (state.loan.repayments.length > 0) state.loan.repayments.shift();
  state.bankruptcyStreak = o.bankruptcyStreak;
  state.recoveryNeeded = o.recoveryNeeded;
  state.cumulativeExports += o.exported;
  state.cumulativeResearch += o.researchProduced;
  const scenario = SCENARIOS[state.scenarioId];
  for (const d of o.districts) {
    if (!state.everFormedDistricts.includes(d.id)) {
      state.everFormedDistricts.push(d.id);
      unlockCards(state, scenario.unlockOnDistrict[d.id] ?? [], false, events);
    }
  }
  state.factions = o.factions;
  state.term.supportHistory.push(toJSON(o.support));
  state.term.snapshots.push({
    turn: state.turn,
    populationStart: o.report.populationStart,
    population: r.population,
    employed: o.employed,
    food: r.food,
    pollution: r.pollution,
    funds: r.funds,
    exported: o.exported,
    research: o.researchProduced,
    activeParks: o.activeParks,
  });
  // Remove judged events and start cooldowns.
  const resolved = new Set(o.resolvedEventIds);
  for (const ev of state.events.active) {
    if (!resolved.has(ev.id)) continue;
    const line = o.report.eventsResolved.find((e) => e.id === ev.id);
    const outcome = line?.outcome ?? "";
    state.events.history.push({ id: ev.id, type: ev.type, turn: state.turn, outcome });
    state.events.cooldownUntil[ev.type] = state.turn + EVENT_COOLDOWN;
    events.push({ type: "city_event_resolved", eventId: ev.id, eventType: ev.type, outcome });
  }
  state.events.active = state.events.active.filter((e) => !resolved.has(e.id));
  state.lastReport = o.report;
  state.history.push({
    turn: state.turn,
    funds: r.funds,
    fundsDelta: o.report.finance.delta,
    population: r.population,
    food: r.food,
    research: r.research,
    pollution: r.pollution,
    happiness: r.happiness,
    supportDisplay: o.report.supportDisplay,
    exported: o.exported,
    exportRevenue: o.exportRevenue,
    deckSize: deckSize(state),
  });
  events.push({ type: "settlement", report: deepClone(o.report) });
}

function residentialNextToIndustry(state: GameState): boolean {
  return listBuildings(state).some(
    (b) =>
      categoryOf(b) === "residential" &&
      orthBuildings(state, b.x, b.y).some((n) => BUILDINGS[n.defId].industry),
  );
}

function floodTargets(state: GameState): Coord[] {
  const set = new Map<number, Coord>();
  for (const t of state.map.tiles) {
    if (t.terrain !== "waterfront" || !t.building) continue;
    set.set(tileIndex(t.x, t.y), { x: t.x, y: t.y });
    for (const n of orthNeighbors(t.x, t.y, state.map.width)) {
      const nt = tileAt(state, n.x, n.y);
      if (nt && nt.terrain === "waterfront") set.set(tileIndex(n.x, n.y), { x: n.x, y: n.y });
    }
  }
  return [...set.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
}

function announce(
  state: GameState,
  type: CityEventType,
  startTurn: number,
  endTurn: number,
  tiles: Coord[],
  events: GameEvent[],
): void {
  const ev: ActiveCityEvent = {
    id: state.events.nextEventId++,
    type,
    announcedTurn: state.turn,
    startTurn,
    endTurn,
    tiles,
    responded: false,
  };
  state.events.active.push(ev);
  events.push({ type: "city_event_announced", event: deepClone(ev) });
}

/** Step 11 (announcements) — consumes only the `event` stream. */
function rollCityEvents(state: GameState, events: GameEvent[]): void {
  const rng = cursorFor(state.rng, "event");
  const turn = state.turn;
  const scenario = SCENARIOS[state.scenarioId];
  const ev = state.events;
  const isActive = (type: CityEventType) => ev.active.some((e) => e.type === type);
  const cooled = (type: CityEventType) => turn > (ev.cooldownUntil[type] ?? -Infinity);

  // Forced era crisis first (its slot is reserved ahead of time).
  if (ev.recessionTurn !== null && turn === ev.recessionTurn - 2 && ev.recessionTurn <= TOTAL_TURNS) {
    announce(state, "global_recession", ev.recessionTurn, Math.min(TOTAL_TURNS, ev.recessionTurn + 1), [], events);
  }
  for (const ft of ev.forcedFloodTurns) {
    if (turn === ft - 2 && ft <= TOTAL_TURNS && !isActive("flood")) {
      let tiles = floodTargets(state);
      if (tiles.length === 0) {
        tiles = state.map.tiles
          .filter((t) => t.terrain === "waterfront")
          .slice(0, 4)
          .map((t) => ({ x: t.x, y: t.y }));
      }
      announce(state, "flood", ft, ft, tiles, events);
    }
  }
  // Reserve slots for forced crises announced within the next 2 settlements.
  const forcedAnnouncements = [
    ...(ev.recessionTurn !== null ? [ev.recessionTurn - 2] : []),
    ...ev.forcedFloodTurns.map((t) => t - 2),
  ];
  const reserved = forcedAnnouncements.filter((a) => a > turn && a - turn <= 2).length;
  const free = () => MAX_ACTIVE_EVENTS - ev.active.length - reserved;

  // Eligible candidates only.
  if (
    free() > 0 &&
    !isActive("pollution_petition") &&
    cooled("pollution_petition") &&
    state.resources.pollution >= PETITION_THRESHOLD &&
    residentialNextToIndustry(state) &&
    turn < TOTAL_TURNS
  ) {
    announce(state, "pollution_petition", turn + 1, turn + 1, [], events);
  }
  const waterDev = floodTargets(state);
  const randomFloodConflictsForced = ev.forcedFloodTurns.some((ft) => {
    const forcedAnnounce = ft - 2;
    // Exclude random flood if it would still be active or on cooldown when a forced flood must announce
    return forcedAnnounce >= turn && forcedAnnounce <= turn + 2 + EVENT_COOLDOWN;
  });
  if (
    free() > 0 &&
    !isActive("flood") &&
    cooled("flood") &&
    !randomFloodConflictsForced &&
    waterDev.length > 0 &&
    turn >= 3 &&
    turn + 2 <= TOTAL_TURNS
  ) {
    if (rng.chance(scenario.eventChance.flood)) announce(state, "flood", turn + 2, turn + 2, waterDev, events);
  }
  const ops = currentOperations(state);
  const activeCat = (cat: BuildingCategory) =>
    listBuildings(state).some((b) => categoryOf(b) === cat && ops.status.get(b.id) === "active");
  if (
    free() > 0 &&
    !isActive("startup_offer") &&
    cooled("startup_offer") &&
    activeCat("university") &&
    (activeCat("workshop") || activeCat("steel_mill")) &&
    turn + 2 <= TOTAL_TURNS
  ) {
    if (rng.chance(scenario.eventChance.startup)) announce(state, "startup_offer", turn + 2, turn + 2, [], events);
  }
}

function cleanupCards(state: GameState, events: GameEvent[]): void {
  const z = state.cards;
  const keep = [];
  for (const p of z.activePolicies) {
    p.remainingSettlements -= 1;
    if (p.remainingSettlements <= 0) {
      z.discardPile.push(p.card);
      events.push({ type: "policy_expired", defId: p.card.defId });
    } else keep.push(p);
  }
  z.activePolicies = keep;
  z.discardPile.push(...z.playedTemp, ...z.hand);
  z.playedTemp = [];
  z.hand = [];
}

/** 得票 = 0.55A + 0.30S + 0.15K − (任期目標未達 ? 5 : 0), exact. */
export function computeVoteShare(A: Rational, S: Rational, pledgeMet: boolean, termGoalMet: boolean): Rational {
  const K = rational(pledgeMet ? 100 : 0);
  let v = add(add(mul(rational(55, 100), A), mul(rational(30, 100), S)), mul(rational(15, 100), K));
  if (!termGoalMet) v = sub(v, rational(TERM_GOAL_PENALTY));
  return v;
}

export function isWinningShare(v: Rational): boolean {
  return gte(v, rational(50));
}

function circulating(state: GameState): CardInstance[] {
  return [...state.cards.drawPile, ...state.cards.discardPile].sort((a, b) => a.instanceId - b.instanceId);
}

function runElection(state: GameState, events: GameEvent[]): ElectionResult {
  const scenario = SCENARIOS[state.scenarioId];
  const history = state.term.supportHistory.map(fromJSON);
  const A = history.length > 0 ? div(sum(history), rational(history.length)) : rational(0);
  const S = history.length > 0 ? (history[history.length - 1] as Rational) : rational(0);
  const ctx = settledGoalContext(state);
  const pledgeMet = state.term.pledge ? PLEDGES[state.term.pledge].check(ctx) : false;
  const goal = scenario.termGoals[state.term.index - 1] ?? scenario.termGoals[3];
  const termGoalMet = goal.check(ctx);
  const vote = computeVoteShare(A, S, pledgeMet, termGoalMet);
  const won = isWinningShare(vote);
  if (won) state.electionsWon += 1;
  const final = state.turn >= TOTAL_TURNS;
  const scenarioMet = final ? scenario.victory.check({ ...ctx, electionsWon: state.electionsWon }) : null;
  const lastReport = state.lastReport;
  const result: ElectionResult = {
    turn: state.turn,
    term: state.term.index,
    A: toJSON(A),
    S: toJSON(S),
    K: pledgeMet ? 100 : 0,
    pledgeId: state.term.pledge,
    pledgeMet,
    termGoalId: goal.id,
    termGoalMet,
    penalty: termGoalMet ? 0 : TERM_GOAL_PENALTY,
    voteShare: toJSON(vote),
    voteShareDisplay: toRounded(vote, 1),
    won,
    scenarioMet,
    factions: lastReport ? deepClone(lastReport.factions) : [],
  };
  state.elections.push(result);
  state.pendingElection = result;
  events.push({ type: "election", result: deepClone(result) });

  if (won && pledgeMet && state.perks.active === "pledge_reward") {
    const target = circulating(state).find((c) => !c.upgraded);
    if (target) {
      target.upgraded = true;
      events.push({ type: "card_upgraded", instanceId: target.instanceId, defId: target.defId });
    }
  }
  return result;
}

function rollRewardOffer(state: GameState): CardDefId[] {
  const rng = cursorFor(state.rng, "reward");
  const scenario = SCENARIOS[state.scenarioId];
  const unlocked = new Set(state.rewards.unlocked);
  const chosen: CardDefId[] = [];
  const pickFrom = (pool: readonly CardDefId[]): CardDefId | null => {
    const candidates = [...new Set(pool)].filter((id) => !chosen.includes(id));
    return candidates.length > 0 ? rng.pick(candidates) : null;
  };
  const basic = scenario.basicPool.filter((id) => unlocked.has(id));
  const friendly = FACTION_IDS.filter((f) => state.factions[f].support >= FRIENDLY_SUPPORT)
    .map((f: FactionId) => FACTION_REWARD[f])
    .filter((id) => unlocked.has(id));
  const ops = currentOperations(state);
  const activeCats = new Set(
    listBuildings(state)
      .filter((b) => ops.status.get(b.id) === "active")
      .map((b) => categoryOf(b)),
  );
  const operatingIndustryPool = new Set<CardDefId>();
  if (activeCats.has("mine")) {
    operatingIndustryPool.add("mine");
    operatingIndustryPool.add("steel_mill");
    operatingIndustryPool.add("workshop");
  }
  if (activeCats.has("steel_mill")) {
    operatingIndustryPool.add("steel_mill");
    operatingIndustryPool.add("workshop");
    operatingIndustryPool.add("port");
  }
  if (activeCats.has("workshop")) {
    operatingIndustryPool.add("workshop");
    operatingIndustryPool.add("steel_mill");
    operatingIndustryPool.add("port");
    operatingIndustryPool.add("mine");
  }
  if (activeCats.has("port")) {
    operatingIndustryPool.add("port");
    operatingIndustryPool.add("workshop");
    operatingIndustryPool.add("commercial");
    operatingIndustryPool.add("station");
  }
  if (activeCats.has("station") || activeCats.has("commercial")) {
    operatingIndustryPool.add("station");
    operatingIndustryPool.add("commercial");
  }
  if (activeCats.has("university")) {
    operatingIndustryPool.add("university");
    for (const id of state.rewards.unlocked) {
      if (CARDS[id].pool === "tech" && !state.techBook.includes(id as TechId)) {
        operatingIndustryPool.add(id);
      }
    }
  }
  const industry = state.rewards.unlocked.filter((id) => {
    if (!operatingIndustryPool.has(id)) return false;
    const pool = CARDS[id].pool;
    return !(pool === "tech" && state.techBook.includes(id as TechId));
  });
  const all = state.rewards.unlocked.filter((id) => {
    const pool = CARDS[id].pool;
    if (pool === "mayor") return false;
    if (pool === "tech" && state.techBook.includes(id as TechId)) return false;
    return true;
  });
  const takeGuaranteed = (): CardDefId | null => {
    const g = state.rewards.guaranteed.find((id) => !chosen.includes(id));
    if (!g) return null;
    state.rewards.guaranteed = state.rewards.guaranteed.filter((id) => id !== g);
    return g;
  };

  const s1 = pickFrom(basic);
  if (s1) chosen.push(s1);
  const s2 = takeGuaranteed() ?? pickFrom([...industry, ...friendly]) ?? pickFrom(basic);
  if (s2) chosen.push(s2);
  const s3 = takeGuaranteed() ?? pickFrom(all) ?? pickFrom(basic);
  if (s3) chosen.push(s3);
  for (const id of chosen) if (!state.rewards.offeredHistory.includes(id)) state.rewards.offeredHistory.push(id);
  return chosen;
}

function proceedAfterElection(state: GameState, events: GameEvent[]): void {
  if (state.turn % 2 === 0 && state.turn < TOTAL_TURNS) {
    state.rewards.offer = rollRewardOffer(state);
    state.phase = "reward_select";
    events.push({ type: "reward_offered", options: state.rewards.offer.slice() });
  } else {
    nextTurn(state, events);
  }
}

function advanceTurn(state: GameState, events: GameEvent[]): void {
  const outcome = computeSettlement(state);
  applySettlement(state, outcome, events);
  cleanupCards(state, events);
  if (outcome.bankrupt) {
    endRun(state, "bankruptcy", events);
    return;
  }
  if (outcome.bankruptcyStreak === 1) events.push({ type: "bankruptcy_warning", recoveryNeeded: outcome.recoveryNeeded });
  rollCityEvents(state, events);
  if (isElectionTurn(state.turn)) {
    runElection(state, events);
    state.phase = "election";
    return;
  }
  proceedAfterElection(state, events);
}

function rollPerkOptions(state: GameState): PerkId[] {
  const rng = cursorFor(state.rng, "reward");
  return rng
    .shuffle(PERK_IDS)
    .slice(0, 2)
    .sort((a, b) => PERK_IDS.indexOf(a) - PERK_IDS.indexOf(b));
}

// ---------------------------------------------------------------------------
// Command handlers
// ---------------------------------------------------------------------------

type Handler = (state: GameState, events: GameEvent[]) => string | null;

function requirePhase(state: GameState, phase: GameState["phase"]): string | null {
  if (state.phase === "ended") return "ランは終了しています";
  return state.phase === phase ? null : `現在のフェーズ（${state.phase}）では実行できません`;
}

function playCard(state: GameState, events: GameEvent[], instanceId: number, target?: Coord): string | null {
  const z = state.cards;
  const idx = z.hand.findIndex((c) => c.instanceId === instanceId);
  if (idx < 0) return "手札にないカードです";
  const card = z.hand[idx] as CardInstance;
  const err = playCardError(state, card, target);
  if (err) return err;
  const def = CARDS[card.defId];
  const cost = effectivePlayCost(state, card);
  state.resources.funds -= cost.funds;
  state.ap -= cost.ap;
  z.hand.splice(idx, 1);
  events.push({ type: "card_played", instanceId, defId: card.defId, funds: cost.funds, ap: cost.ap });

  switch (def.kind) {
    case "construction": {
      const t = target as Coord;
      const tile = tileAt(state, t.x, t.y);
      if (!tile || !def.building) return "invalid";
      const b: BuildingInstance = {
        id: state.nextBuildingId++,
        defId: def.building,
        x: t.x,
        y: t.y,
        upgraded: card.upgraded,
        paused: false,
        priority: 1,
        card,
        builtTurn: state.turn,
        lastStatus: "active",
        lastIssue: null,
      };
      tile.building = b;
      state.turnState.buildDiscount = 0;
      state.turnState.buildApDiscount = 0;
      if (cost.usesCivicDiscount) state.turnState.civicDiscountUsed = true;
      events.push({ type: "building_placed", buildingId: b.id, defId: b.defId, x: b.x, y: b.y });
      const cat = BUILDINGS[def.building].category;
      unlockCards(state, SCENARIOS[state.scenarioId].unlockOnPlace[cat] ?? [], true, events);
      break;
    }
    case "policy": {
      const remaining = cardDuration(card.defId, card.upgraded);
      z.activePolicies.push({ card, remainingSettlements: remaining });
      events.push({ type: "policy_enacted", defId: card.defId, remainingSettlements: remaining });
      break;
    }
    case "investment": {
      z.playedTemp.push(card);
      const discount = cardParam(card.defId, card.upgraded, "discount");
      const apDiscount = cardParam(card.defId, card.upgraded, "apDiscount");
      state.turnState.buildDiscount += discount;
      state.turnState.buildApDiscount += apDiscount;
      const research = cardParam(card.defId, card.upgraded, "research");
      if (research > 0) {
        state.resources.research += research;
        events.push({ type: "research_changed", delta: research, reason: def.name });
      }
      const tech = cardParam(card.defId, card.upgraded, "technocrats");
      if (tech) state.turnState.supportMods.technocrats += tech;
      break;
    }
    case "tech": {
      const research = cardParam(card.defId, card.upgraded, "research");
      state.resources.research -= research;
      state.techBook.push(card.defId as TechId);
      z.removedPile.push(card);
      events.push({ type: "research_changed", delta: -research, reason: def.name });
      events.push({ type: "tech_registered", defId: card.defId as TechId });
      break;
    }
    case "admin": {
      z.playedTemp.push(card);
      if (card.defId === "tax_levy") {
        const gain = cardParam(card.defId, card.upgraded, "funds");
        state.resources.funds += gain;
        state.turnState.taxLevies += 1;
        events.push({ type: "funds_changed", delta: gain, reason: def.name });
      } else if (card.defId === "municipal_audit") {
        drawCards(state, cardParam(card.defId, card.upgraded, "draw"), events);
        const discard = Math.min(cardParam(card.defId, card.upgraded, "discard"), z.hand.length);
        if (discard > 0) {
          state.turnState.pendingDiscards = discard;
          state.phase = "discard_select";
        }
      } else if (card.defId === "resident_consultation") {
        state.turnState.supportMods.residents += cardParam(card.defId, card.upgraded, "residents");
        state.turnState.supportMods.environmentalists += cardParam(card.defId, card.upgraded, "environmentalists");
        drawCards(state, cardParam(card.defId, card.upgraded, "draw"), events);
      }
      break;
    }
  }
  return null;
}

function roadError(state: GameState, x: number, y: number): string | null {
  const tile = tileAt(state, x, y);
  if (!tile) return "盤面の外です";
  if (tile.hasRoad) return "既に道路があります";
  if (tile.building) return "施設があります";
  const th = state.map.townHall;
  const touches = orthNeighbors(x, y, state.map.width).some(
    (n) => tileAt(state, n.x, n.y)?.hasRoad === true || (n.x === th.x && n.y === th.y),
  );
  if (!touches) return "既存の道路または市庁舎に直交隣接していません";
  if (state.ap < 1) return "行政力が足りません";
  if (state.resources.funds < ROAD_COST) return "資金が足りません";
  return null;
}

export function buildRoadError(state: GameState, x: number, y: number): string | null {
  return requirePhase(state, "planning") ?? roadError(state, x, y);
}

function handle(state: GameState, command: GameCommand, events: GameEvent[]): string | null {
  switch (command.type) {
    case "choose_pledge": {
      const p = requirePhase(state, "pledge_select");
      if (p) return p;
      if (!state.term.pledgeOptions.includes(command.pledgeId)) return "提示されていない公約です";
      state.term.pledge = command.pledgeId;
      state.phase = "planning";
      events.push({ type: "pledge_chosen", pledgeId: command.pledgeId });
      return null;
    }
    case "play_card":
      return requirePhase(state, "planning") ?? playCard(state, events, command.instanceId, command.target);
    case "discard_card": {
      const p = requirePhase(state, "discard_select");
      if (p) return p;
      const z = state.cards;
      const idx = z.hand.findIndex((c) => c.instanceId === command.instanceId);
      if (idx < 0) return "手札にないカードです";
      const [card] = z.hand.splice(idx, 1) as [CardInstance];
      // Hold in playedTemp until turn cleanup so same-turn redraws cannot reshuffle it back.
      z.playedTemp.push(card);
      events.push({ type: "card_discarded", instanceId: card.instanceId, defId: card.defId });
      state.turnState.pendingDiscards -= 1;
      if (state.turnState.pendingDiscards <= 0) {
        state.turnState.pendingDiscards = 0;
        state.phase = "planning";
      }
      return null;
    }
    case "build_road": {
      const err = buildRoadError(state, command.x, command.y);
      if (err) return err;
      const tile = tileAt(state, command.x, command.y) as NonNullable<ReturnType<typeof tileAt>>;
      tile.hasRoad = true;
      state.ap -= 1;
      state.resources.funds -= ROAD_COST;
      events.push({ type: "road_built", x: command.x, y: command.y });
      return null;
    }
    case "toggle_pause": {
      const p = requirePhase(state, "planning");
      if (p) return p;
      const b = findBuilding(state, command.buildingId);
      if (!b) return "施設が見つかりません";
      if (!BUILDINGS[b.defId].pausable) return "この施設は休止できません";
      if (state.ap < 1) return "行政力が足りません";
      b.paused = !b.paused;
      state.ap -= 1;
      events.push({ type: "building_paused", buildingId: b.id, paused: b.paused });
      return null;
    }
    case "sell_building": {
      const p = requirePhase(state, "planning");
      if (p) return p;
      const b = findBuilding(state, command.buildingId);
      if (!b) return "施設が見つかりません";
      if (!BUILDINGS[b.defId].sellable) return "この施設は売却できません";
      if (state.ap < 1) return "行政力が足りません";
      const refund = Math.floor(BUILDINGS[b.defId].buildCost / 2);
      const tile = tileAt(state, b.x, b.y) as NonNullable<ReturnType<typeof tileAt>>;
      tile.building = null;
      if (b.card) state.cards.removedPile.push(b.card);
      state.ap -= 1;
      state.resources.funds += refund;
      events.push({ type: "building_sold", buildingId: b.id, defId: b.defId, refund });
      return null;
    }
    case "take_loan": {
      const p = requirePhase(state, "planning");
      if (p) return p;
      if (state.loan.repayments.length > 0) return "返済中は再借入できません";
      if (state.ap < 1) return "行政力が足りません";
      state.ap -= 1;
      state.resources.funds += LOAN_AMOUNT;
      state.loan.repayments = LOAN_REPAYMENTS.slice();
      state.term.loansTaken += 1;
      events.push({ type: "loan_taken", amount: LOAN_AMOUNT, repayments: state.loan.repayments.slice() });
      return null;
    }
    case "build_floodwall": {
      const p = requirePhase(state, "planning");
      if (p) return p;
      const tile = tileAt(state, command.x, command.y);
      if (!tile) return "盤面の外です";
      if (tile.terrain !== "waterfront") return "堤防は水際にのみ建設できます";
      if (tile.hasFloodwall) return "既に堤防があります";
      if (state.ap < 1) return "行政力が足りません";
      if (state.resources.funds < FLOODWALL_COST) return "資金が足りません";
      tile.hasFloodwall = true;
      state.ap -= 1;
      state.resources.funds -= FLOODWALL_COST;
      events.push({ type: "floodwall_built", x: command.x, y: command.y });
      return null;
    }
    case "set_priority": {
      const p = requirePhase(state, "planning");
      if (p) return p;
      const b = findBuilding(state, command.buildingId);
      if (!b) return "施設が見つかりません";
      if (![0, 1, 2].includes(command.priority)) return "優先度は0〜2です";
      b.priority = command.priority;
      events.push({ type: "priority_set", buildingId: b.id, priority: b.priority });
      return null;
    }
    case "toggle_hold_exports": {
      const p = requirePhase(state, "planning");
      if (p) return p;
      state.holdExports = !state.holdExports;
      events.push({ type: "hold_exports", hold: state.holdExports });
      return null;
    }
    case "respond_event": {
      const p = requirePhase(state, "planning");
      if (p) return p;
      const ev = state.events.active.find((e) => e.id === command.eventId);
      if (!ev) return "イベントが見つかりません";
      if (ev.type !== "startup_offer") return "このイベントには直接対応できません";
      if (ev.responded) return "既に対応済みです";
      if (state.ap < 1) return "行政力が足りません";
      if (state.resources.funds < STARTUP_OFFER_COST) return "資金が足りません";
      ev.responded = true;
      state.ap -= 1;
      state.resources.funds -= STARTUP_OFFER_COST;
      const tech = TECH_IDS.find(
        (id) => !state.techBook.includes(id) && !state.rewards.guaranteed.includes(id),
      );
      if (tech) {
        if (!state.rewards.unlocked.includes(tech)) state.rewards.unlocked.push(tech);
        state.rewards.guaranteed.push(tech);
        events.push({ type: "cards_unlocked", defIds: [tech] });
      }
      events.push({ type: "city_event_responded", eventId: ev.id, eventType: ev.type });
      return null;
    }
    case "advance_turn": {
      const p = requirePhase(state, "planning");
      if (p) return p;
      advanceTurn(state, events);
      return null;
    }
    case "acknowledge_election": {
      const p = requirePhase(state, "election");
      if (p) return p;
      const result = state.pendingElection;
      state.pendingElection = null;
      if (!result || !result.won) {
        endRun(state, "election_loss", events);
        return null;
      }
      if (state.turn >= TOTAL_TURNS) {
        endRun(state, result.scenarioMet ? "victory" : "scenario_failed", events);
        return null;
      }
      state.perks.options = rollPerkOptions(state);
      state.phase = "reelection_perk";
      events.push({ type: "perk_options", options: state.perks.options.slice() });
      return null;
    }
    case "choose_perk": {
      const p = requirePhase(state, "reelection_perk");
      if (p) return p;
      if (!state.perks.options.includes(command.perkId)) return "提示されていない特性です";
      if (command.cardAction) {
        const z = state.cards;
        const inDraw = z.drawPile.find((c) => c.instanceId === command.cardAction?.instanceId);
        const inDiscard = z.discardPile.find((c) => c.instanceId === command.cardAction?.instanceId);
        const target = inDraw ?? inDiscard;
        if (!target) return "循環中のカードではありません";
        if (command.cardAction.kind === "upgrade") {
          if (target.upgraded) return "既に強化済みです";
          target.upgraded = true;
          events.push({ type: "card_upgraded", instanceId: target.instanceId, defId: target.defId });
        } else {
          z.drawPile = z.drawPile.filter((c) => c !== target);
          z.discardPile = z.discardPile.filter((c) => c !== target);
          z.removedPile.push(target);
          events.push({ type: "card_removed", instanceId: target.instanceId, defId: target.defId });
        }
      }
      state.perks.next = command.perkId;
      state.perks.options = [];
      events.push({ type: "perk_chosen", perkId: command.perkId });
      proceedAfterElection(state, events);
      return null;
    }
    case "choose_reward": {
      const p = requirePhase(state, "reward_select");
      if (p) return p;
      let instanceId: number | null = null;
      if (command.defId !== null) {
        if (!state.rewards.offer.includes(command.defId)) return "提示されていないカードです";
        const card: CardInstance = { instanceId: state.nextCardInstanceId++, defId: command.defId, upgraded: false };
        state.cards.discardPile.push(card);
        instanceId = card.instanceId;
      }
      state.rewards.offer = [];
      events.push({ type: "reward_chosen", defId: command.defId, instanceId });
      nextTurn(state, events);
      return null;
    }
  }
}

/**
 * The single write entry point. Returns a new state on success; on failure
 * returns the original state object with `ok: false` and a reason.
 */
export function applyCommand(state: GameState, command: GameCommand): CommandResult {
  const draft = deepClone(state);
  const events: GameEvent[] = [];
  let error: string | null;
  try {
    error = handle(draft, command, events);
  } catch (e) {
    error = e instanceof Error ? `内部エラー: ${e.message}` : "内部エラー";
  }
  if (error !== null) return { ok: false, state, events: [], error };
  draft.seq += 1;
  return { ok: true, state: draft, events };
}

/** Applies a list of commands, stopping at the first rejection. */
export function replayCommands(
  initial: GameState,
  commands: readonly GameCommand[],
): { state: GameState; applied: number; error: string | null } {
  let state = initial;
  for (let i = 0; i < commands.length; i++) {
    const r = applyCommand(state, commands[i] as GameCommand);
    if (!r.ok) return { state, applied: i, error: r.error };
    state = r.state;
  }
  return { state, applied: commands.length, error: null };
}

export { policyActive };
