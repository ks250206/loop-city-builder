/**
 * Headless bot strategies for autoplay balance checks (docs §7).
 *
 * Bots read the state only through the public rules (applyCommand,
 * projections, valid targets) and break ties by card id, then (y, x).
 * The `random` strategy uses its own seeded stream, never Math.random.
 */
import { BUILDINGS, CARDS, TERM_LENGTH, TOTAL_TURNS } from "./content.ts";
import {
  adjacentToRoad,
  categoryOf,
  currentOperations,
  deckSize,
  listBuildings,
  orthBuildings,
  roadComponent,
  tileAt,
  tileIndex,
} from "./helpers.ts";
import { orthNeighbors } from "./mapGen.ts";
import { computeNextTurnProjection } from "./queries.ts";
import { standaloneRng } from "./rng.ts";
import type { RngCursor } from "./rng.ts";
import {
  applyCommand,
  canPlayCardAnywhere,
  createInitialState,
  hasLegalCardPlay,
  validTargets,
} from "./simulation.ts";
import type {
  BuildingCategory,
  BuildingInstance,
  CardDefId,
  CardInstance,
  CommandResult,
  Coord,
  EndReason,
  GameCommand,
  GameState,
  MayorId,
  PerkId,
  PledgeId,
  ScenarioId,
  Tile,
  TurnProjection,
} from "./types.ts";

export type StrategyId = "industrial" | "science" | "balanced" | "random" | "passive" | "reckless";
export const STRATEGY_IDS: readonly StrategyId[] = ["industrial", "science", "balanced", "random", "passive"];

interface Memory {
  rng: RngCursor;
  turn: number;
  actionsThisTurn: number;
}

type OkResult = Extract<CommandResult, { ok: true }>;

function tryCommand(state: GameState, command: GameCommand): OkResult | null {
  const r = applyCommand(state, command);
  return r.ok ? r : null;
}

// ---------------------------------------------------------------------------
// Board knowledge
// ---------------------------------------------------------------------------

interface Knowledge {
  proj: TurnProjection;
  P: number;
  turnsLeftInTerm: number;
  board: Record<BuildingCategory, number>;
  active: Record<BuildingCategory, number>;
  pledge: PledgeId | null;
}

function emptyCounts(): Record<BuildingCategory, number> {
  return {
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
}

function knowledge(state: GameState): Knowledge {
  const ops = currentOperations(state);
  const board = emptyCounts();
  const active = emptyCounts();
  for (const b of listBuildings(state)) {
    const cat = categoryOf(b);
    board[cat]++;
    if (ops.status.get(b.id) === "active") active[cat]++;
  }
  return {
    proj: computeNextTurnProjection(state),
    P: state.resources.population,
    turnsLeftInTerm: TERM_LENGTH - ((state.turn - 1) % TERM_LENGTH),
    board,
    active,
    pledge: state.term.pledge,
  };
}

function handCards(state: GameState, ...ids: CardDefId[]): CardInstance[] {
  return state.cards.hand
    .filter((c) => ids.includes(c.defId))
    .sort((a, b) => ids.indexOf(a.defId) - ids.indexOf(b.defId) || a.instanceId - b.instanceId);
}

function ownedCount(state: GameState, id: CardDefId): number {
  const z = state.cards;
  const zones = [z.drawPile, z.hand, z.playedTemp, z.discardPile];
  let n = 0;
  for (const zone of zones) for (const c of zone) if (c.defId === id) n++;
  for (const p of z.activePolicies) if (p.card.defId === id) n++;
  for (const b of listBuildings(state)) if (b.card?.defId === id) n++;
  return n;
}

function isIndustryAt(state: GameState, x: number, y: number): boolean {
  const b = tileAt(state, x, y)?.building;
  return !!b && BUILDINGS[b.defId].industry;
}

function nbCats(state: GameState, c: Coord): BuildingCategory[] {
  return orthBuildings(state, c.x, c.y).map(categoryOf);
}

function freePlainsNeighbors(state: GameState, c: Coord): number {
  return orthNeighbors(c.x, c.y, state.map.width).filter((n) => {
    const t = tileAt(state, n.x, n.y);
    return t && t.terrain === "plains" && !t.building && !t.hasRoad;
  }).length;
}

/** Placement score for a construction card at c (higher is better). */
function siteScore(state: GameState, defId: CardDefId, c: Coord): number {
  const cats = nbCats(state, c);
  const industryNb = orthNeighbors(c.x, c.y, state.map.width).filter((n) => isIndustryAt(state, n.x, n.y)).length;
  const has = (cat: BuildingCategory) => cats.includes(cat);
  switch (defId) {
    case "house":
    case "public_housing":
      return (has("station") ? 4 : 0) - 6 * industryNb - (has("power") ? 0 : 0);
    case "farm":
      return -industryNb;
    case "park":
      return 6 * industryNb + (has("residential") ? 1 : 0);
    case "workshop":
      return (has("university") ? 5 : 0) - (has("residential") ? 6 : 0) + (has("steel_mill") ? 1 : 0) + freePlainsNeighbors(state, c);
    case "steel_mill":
      return -(has("residential") ? 6 : 0) + freePlainsNeighbors(state, c);
    case "university":
      return has("workshop") ? 6 : freePlainsNeighbors(state, c);
    case "station":
      return (has("residential") ? 3 : 0) + (has("commercial") ? 3 : 0) + freePlainsNeighbors(state, c);
    case "commercial":
      return has("station") ? 4 : 0;
    case "mine": {
      const t = tileAt(state, c.x, c.y);
      return (t?.oreRemaining ?? 0) / 4 - (has("residential") ? 6 : 0);
    }
    case "power_plant":
      return -freePlainsNeighbors(state, c) * 0.5;
    default:
      return 0;
  }
}

function bestSite(state: GameState, card: CardInstance): Coord | null {
  const targets = validTargets(state, card);
  let best: Coord | null = null;
  let bestScore = -Infinity;
  for (const t of targets) {
    const s = siteScore(state, card.defId, t);
    if (s > bestScore || (s === bestScore && best && (t.y < best.y || (t.y === best.y && t.x < best.x)))) {
      best = t;
      bestScore = s;
    }
  }
  return best;
}

function buildableCount(state: GameState): number {
  let n = 0;
  for (const t of state.map.tiles) {
    if (t.terrain === "plains" && !t.building && !t.hasRoad && adjacentToRoad(state, t.x, t.y)) n++;
  }
  return n;
}

/** First road step of a shortest plains path that makes a goal tile serviceable. */
export function roadStepToward(state: GameState, isGoal: (t: Tile) => boolean): Coord | null {
  // Already serviceable?
  for (const t of state.map.tiles) if (isGoal(t) && adjacentToRoad(state, t.x, t.y)) return null;
  const comp = roadComponent(state);
  const th = state.map.townHall;
  const w = state.map.width;
  const parent = new Map<number, number>();
  const queue: number[] = [];
  const sources = new Set<number>([...comp, tileIndex(th.x, th.y)]);
  for (const s of sources) {
    parent.set(s, -1);
    queue.push(s);
  }
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head] as number;
    const cx = cur % w;
    const cy = Math.floor(cur / w);
    for (const n of orthNeighbors(cx, cy, w)) {
      const ni = tileIndex(n.x, n.y);
      if (parent.has(ni)) continue;
      const t = tileAt(state, n.x, n.y);
      if (!t || t.building || t.hasRoad || t.terrain !== "plains") continue;
      parent.set(ni, cur);
      queue.push(ni);
      const servesGoal = orthNeighbors(n.x, n.y, w).some((m) => {
        const mt = tileAt(state, m.x, m.y);
        return !!mt && isGoal(mt);
      });
      if (servesGoal) {
        // walk back to the first step
        let step = ni;
        while (!sources.has(parent.get(step) as number)) step = parent.get(step) as number;
        return { x: step % w, y: Math.floor(step / w) };
      }
    }
  }
  return null;
}

export const oreGoal = (t: Tile) => t.terrain === "ore" && !t.building && !t.hasRoad && (t.oreRemaining ?? 0) > 0;
export const waterGoal = (t: Tile) => t.terrain === "waterfront" && !t.building && !t.hasRoad;

function expansionRoad(state: GameState): Coord | null {
  let best: Coord | null = null;
  let bestGain = 0;
  for (const t of state.map.tiles) {
    if (t.building || t.hasRoad || t.terrain !== "plains") continue;
    const touches = orthNeighbors(t.x, t.y, state.map.width).some((n) => {
      const nt = tileAt(state, n.x, n.y);
      return nt?.hasRoad || (n.x === state.map.townHall.x && n.y === state.map.townHall.y);
    });
    if (!touches) continue;
    const gain = orthNeighbors(t.x, t.y, state.map.width).filter((n) => {
      const nt = tileAt(state, n.x, n.y);
      return nt && nt.terrain === "plains" && !nt.building && !nt.hasRoad && !adjacentToRoad(state, n.x, n.y);
    }).length;
    if (gain > bestGain) {
      best = { x: t.x, y: t.y };
      bestGain = gain;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Targets per scenario (population the bot grows toward in each term)
// ---------------------------------------------------------------------------

const POP_TARGETS: Record<ScenarioId, readonly number[]> = {
  port_city: [6, 8, 9, 10],
  science_city: [6, 7, 8, 8],
  eco_city: [6, 7, 8, 9],
  survival_city: [5, 6, 7, 8],
};

function popTarget(state: GameState): number {
  const t = POP_TARGETS[state.scenarioId];
  return t[Math.min(t.length, state.term.index) - 1] ?? 10;
}

function isIndustrial(strategy: StrategyId): boolean {
  return strategy === "industrial" || strategy === "reckless";
}

// ---------------------------------------------------------------------------
// Card valuation (rewards, discards)
// ---------------------------------------------------------------------------

function cardValue(state: GameState, strategy: StrategyId, id: CardDefId): number {
  const k = knowledge(state);
  const owned = (d: CardDefId) => ownedCount(state, d);
  const target = popTarget(state);
  const farmsOut = listBuildings(state).filter((b) => categoryOf(b) === "farm").length * 3;
  const foodTight = farmsOut < Math.ceil(target / 2) || k.proj.foodShortage > 0;
  const housingTight = k.proj.housing < target + 1 && owned("house") + owned("public_housing") < 2;
  const powerTight = k.proj.powerSupply - k.proj.powerDemand < 2 && owned("power_plant") < 2;
  const ind = isIndustrial(strategy);
  const sci = strategy === "science";
  const bal = strategy === "balanced";
  switch (id) {
    case "mine":
      return owned("mine") === 0 ? (ind ? 10 : bal ? 8 : 6) : owned("mine") < owned("steel_mill") ? 5 : 0;
    case "steel_mill":
      return owned("steel_mill") === 0 ? 10 : 0;
    case "port":
      return owned("port") === 0 ? 11 : 0;
    case "workshop":
      return owned("workshop") < Math.max(1, owned("steel_mill")) ? 6 : 0;
    case "university":
      return sci ? (owned("university") === 0 ? 10 : owned("university") === 1 ? 5 : 0) : 0;
    case "research_subsidy":
      return sci ? (owned("research_subsidy") === 0 ? 8 : 1) : 0;
    case "low_power_furnace":
      return owned("university") > 0 && owned("steel_mill") > 0 ? 5 : 0;
    case "battery_grid":
    case "exhaust_scrubber":
      return sci ? 6 : 0;
    case "house":
      return housingTight ? 6 : 0;
    case "public_housing":
      return housingTight ? 6 : 1;
    case "farm":
      return foodTight && owned("farm") < 2 ? 7 : 0;
    case "power_plant":
      return powerTight ? 5 : 0;
    case "park":
      return bal ? (owned("park") < 3 ? 5 : 0) : owned("park") < 2 && owned("steel_mill") > 0 ? 3 : 0;
    case "commercial":
      return bal ? 4 : k.proj.jobs < target + 1 ? 4 : 0;
    case "station":
      return bal && owned("station") === 0 ? 4 : 0;
    case "env_regulation":
      return owned("steel_mill") > 0 && owned("env_regulation") === 0 ? 4 : 0;
    case "job_training":
      return k.proj.jobs < target + 1 ? 3 : 0;
    case "corporate_attraction":
      return owned("corporate_attraction") < 2 ? 5 : 1;
    case "tax_levy":
      return 4;
    case "public_investment":
    case "construction_grant":
      return 3;
    case "municipal_audit":
      return 1;
    case "research_grant":
      return sci ? 5 : 1;
    case "resident_consultation":
      return 3;
  }
}

// ---------------------------------------------------------------------------
// Choice phases
// ---------------------------------------------------------------------------

function netPollutionPerTurn(state: GameState, k: Knowledge): number {
  const parks = listBuildings(state).filter(
    (b) => categoryOf(b) === "park" && orthBuildings(state, b.x, b.y).some((n) => BUILDINGS[n.defId].industry),
  ).length;
  return k.board.workshop + 2 * k.board.steel_mill - 1 - parks;
}

/** Feasibility estimate 0..10 for a pledge over the coming term. */
function pledgeScore(state: GameState, strategy: StrategyId, id: PledgeId): number {
  const k = knowledge(state);
  const owned = (d: CardDefId) => ownedCount(state, d);
  const target = popTarget(state);
  const farmsOut = listBuildings(state).filter((b) => categoryOf(b) === "farm").length * 3;
  switch (id) {
    case "food_reserve":
      return farmsOut >= Math.ceil(target / 2) ? 8 : owned("farm") > 0 ? 6 : 3;
    case "clean_air": {
      const end = Math.max(0, state.resources.pollution + TERM_LENGTH * netPollutionPerTurn(state, k));
      const plansSteel = isIndustrial(strategy) && k.board.steel_mill === 0 && owned("steel_mill") > 0;
      return end <= 3 && !plansSteel ? 9 : end <= 6 ? 3 : 1;
    }
    case "full_employment":
      return k.proj.jobs >= target ? 7 : 4;
    case "sound_finances": {
      const spending = isIndustrial(strategy) && k.board.port === 0 ? 14 : 0;
      return state.resources.funds + 6 * k.proj.fundsDelta - spending >= 14 ? 7 : 2;
    }
    case "export_drive":
      return k.board.port > 0 && k.board.steel_mill > 0 && k.board.mine > 0 ? 9 : k.board.steel_mill > 0 && owned("port") > 0 ? 5 : 0;
    case "research_drive":
      return k.board.university > 0 ? 9 : owned("university") > 0 && strategy === "science" ? 5 : 0;
    case "green_spaces":
      return k.active.park >= 2 ? 9 : k.board.park + owned("park") >= 2 ? 5 : 1;
    case "population_growth":
      return target - k.P >= 2 ? 6 : 1;
    case "no_debt":
      return state.loan.repayments.length === 0 && state.resources.funds >= 10 && k.proj.fundsDelta >= -1 ? 6 : 1;
  }
}

function choosePledge(state: GameState, strategy: StrategyId, mem: Memory): PledgeId {
  const opts = state.term.pledgeOptions;
  if (strategy === "random") return mem.rng.pick(opts);
  if (strategy === "passive" || strategy === "reckless") return opts[0] as PledgeId;
  let best = opts[0] as PledgeId;
  for (const o of opts) if (pledgeScore(state, strategy, o) > pledgeScore(state, strategy, best)) best = o;
  return best;
}

const PERK_PREF: readonly PerkId[] = ["fiscal_discipline", "steady_support", "efficient_admin", "civic_discount", "pledge_reward"];

function choosePerk(state: GameState, strategy: StrategyId, mem: Memory): GameCommand {
  const opts = state.perks.options;
  if (strategy === "random") return { type: "choose_perk", perkId: mem.rng.pick(opts) };
  if (strategy === "passive" || strategy === "reckless") return { type: "choose_perk", perkId: opts[0] as PerkId };
  const perkId = [...opts].sort((a, b) => PERK_PREF.indexOf(a) - PERK_PREF.indexOf(b))[0] as PerkId;
  // Upgrade the most valuable circulating card that is not upgraded yet.
  const pool = [...state.cards.drawPile, ...state.cards.discardPile].filter((c) => !c.upgraded);
  const pref: CardDefId[] = ["tax_levy", "corporate_attraction", "farm", "house", "power_plant", "public_investment", "construction_grant"];
  pool.sort((a, b) => {
    const ia = pref.indexOf(a.defId);
    const ib = pref.indexOf(b.defId);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.instanceId - b.instanceId;
  });
  const target = pool[0];
  return target
    ? { type: "choose_perk", perkId, cardAction: { kind: "upgrade", instanceId: target.instanceId } }
    : { type: "choose_perk", perkId };
}

function chooseReward(state: GameState, strategy: StrategyId, mem: Memory): GameCommand {
  const offer = state.rewards.offer;
  if (strategy === "passive") return { type: "choose_reward", defId: null };
  if (strategy === "random") {
    const options: (CardDefId | null)[] = [...offer, null];
    return { type: "choose_reward", defId: mem.rng.pick(options) };
  }
  let best: CardDefId | null = null;
  let bestV = 2; // below this, skipping keeps the deck lean
  for (const id of offer) {
    const v = cardValue(state, strategy, id);
    if (v > bestV) {
      best = id;
      bestV = v;
    }
  }
  return { type: "choose_reward", defId: best };
}

function chooseDiscard(state: GameState, strategy: StrategyId, mem: Memory): GameCommand {
  const hand = state.cards.hand;
  if (strategy === "random") return { type: "discard_card", instanceId: mem.rng.pick(hand).instanceId };
  let worst = hand[0] as CardInstance;
  let worstV = Infinity;
  for (const c of hand) {
    const playable = canPlayCardAnywhere(state, c) ? 0 : -5;
    const v = cardValue(state, strategy, c.defId) + playable;
    if (v < worstV) {
      worst = c;
      worstV = v;
    }
  }
  return { type: "discard_card", instanceId: worst.instanceId };
}

// ---------------------------------------------------------------------------
// Planning rules
// ---------------------------------------------------------------------------

function playBest(state: GameState, card: CardInstance): GameCommand | null {
  if (CARDS[card.defId].kind === "construction") {
    const site = bestSite(state, card);
    return site ? { type: "play_card", instanceId: card.instanceId, target: site } : null;
  }
  return { type: "play_card", instanceId: card.instanceId };
}

/** Plays a construction, first spending a discount card when one is in hand and AP allows. */
function buildWithDiscount(state: GameState, card: CardInstance): GameCommand[] {
  const cmd = playBest(state, card);
  if (!cmd) return [];
  const out: GameCommand[] = [];
  const cost = CARDS[card.defId].cost;
  if (state.turnState.buildDiscount === 0 && cost >= 4) {
    for (const d of handCards(state, "construction_grant", "public_investment")) {
      const extraAp = d.defId === "construction_grant" ? 0 : 1;
      if (state.ap >= CARDS[card.defId].ap + extraAp) out.push({ type: "play_card", instanceId: d.instanceId });
    }
  }
  out.push(cmd);
  return out;
}

/** Funds to keep after any discretionary purchase. */
function reserveFor(k: Knowledge): number {
  let reserve = Math.max(3, -2 * k.proj.fundsDelta + 2);
  if (k.pledge === "sound_finances") reserve = Math.max(reserve, 11 - Math.min(0, k.proj.fundsDelta) * k.turnsLeftInTerm);
  if (k.pledge === "no_debt") reserve = Math.max(reserve, 2 - Math.min(0, k.proj.fundsDelta) * k.turnsLeftInTerm);
  return reserve;
}

function canAfford(state: GameState, card: CardInstance, reserve: number): boolean {
  const cost = Math.max(0, CARDS[card.defId].cost - state.turnState.buildDiscount);
  return state.resources.funds - cost >= reserve;
}

function demandOf(state: GameState, defId: BuildingInstance["defId"]): number {
  if (defId === "steel_mill" && state.techBook.includes("low_power_furnace")) return 1;
  return BUILDINGS[defId].stats.powerDemand;
}

function roadCmd(c: Coord | null): GameCommand | null {
  return c ? { type: "build_road", x: c.x, y: c.y } : null;
}

function planningCandidates(state: GameState, strategy: StrategyId): GameCommand[] {
  const k = knowledge(state);
  const out: GameCommand[] = [];
  const push = (c: GameCommand | null | undefined) => {
    if (c) out.push(c);
  };
  const CHAIN: CardDefId[] = ["mine", "steel_mill", "workshop", "port", "farm", "power_plant"];
  const build = (ids: CardDefId[], reserve: number) => {
    for (const c of handCards(state, ...ids)) {
      if (!canAfford(state, c, reserve)) continue;
      // Solvency guard: no discretionary upkeep while the city is already bleeding.
      const def = CARDS[c.defId];
      const addedUpkeep = def.building ? BUILDINGS[def.building].stats.upkeep : 0;
      if (!CHAIN.includes(c.defId) && reserve > 0 && k.proj.fundsDelta - addedUpkeep < -4) continue;
      out.push(...buildWithDiscount(state, c));
    }
  };
  const proj = k.proj;
  const P = k.P;
  const owned = (d: CardDefId) => ownedCount(state, d);
  const portPending = owned("steel_mill") > 0 && k.board.port === 0;
  const reserve = reserveFor(k) + (portPending ? 7 : 0);
  const ind = isIndustrial(strategy);
  const sci = strategy === "science";
  const bal = strategy === "balanced";
  const target = popTarget(state);
  const turnsLeftRun = TOTAL_TURNS - state.turn + 1;

  // 0. City events
  for (const ev of state.events.active) {
    if (ev.type === "startup_offer" && !ev.responded && state.resources.funds >= 4 + reserve && (sci || turnsLeftRun > 6)) {
      push({ type: "respond_event", eventId: ev.id });
    }
    if (ev.type === "flood" && ev.startTurn >= state.turn) {
      for (const c of ev.tiles) {
        const t = tileAt(state, c.x, c.y);
        if (t?.building && !t.hasFloodwall && state.resources.funds >= 4) push({ type: "build_floodwall", x: c.x, y: c.y });
      }
    }
  }
  const recessionNow = state.events.active.some(
    (e) => e.type === "global_recession" && e.startTurn <= state.turn && state.turn <= e.endTurn,
  );
  const wantHold = recessionNow && state.resources.goods <= 8 && turnsLeftRun > 3 && state.resources.funds > 0;
  if (wantHold !== state.holdExports) push({ type: "toggle_hold_exports" });

  // 1. More options first
  if (state.ap >= 2) for (const c of handCards(state, "municipal_audit")) push(playBest(state, c));

  // 2. Funds emergency
  if (proj.fundsEnd < 2 || state.resources.funds < 3) for (const c of handCards(state, "tax_levy")) push(playBest(state, c));
  if (proj.fundsEnd < -6 && state.loan.repayments.length === 0 && (k.pledge !== "no_debt" || proj.fundsEnd < -9)) {
    push({ type: "take_loan" });
  }

  // 3. Power: build supply, else pause the unpowered facility; unpause when it fits again.
  const pledgePause = k.pledge === "clean_air" && k.turnsLeftInTerm <= 2;
  const slack = proj.powerSupply - proj.powerDemand;
  const pausedForPower = listBuildings(state).filter((b) => b.paused && demandOf(state, b.defId) > 0 && !pledgePause);
  if (proj.unpoweredIds.length > 0 || pausedForPower.length > 0) build(["power_plant"], 0);
  if (proj.unpoweredIds.length > 0) {
    for (const id of [...proj.unpoweredIds].sort((a, b) => b - a)) push({ type: "toggle_pause", buildingId: id });
  }
  if (!pledgePause) {
    for (const b of listBuildings(state)) {
      if (b.paused && slack >= demandOf(state, b.defId)) push({ type: "toggle_pause", buildingId: b.id });
    }
  }

  // 4. Food (two-turn lookahead)
  const farmsOut = listBuildings(state).filter((b) => categoryOf(b) === "farm" && !b.paused).length * 3;
  const reqNext = Math.ceil(Math.max(proj.populationNext, Math.min(target, proj.populationNext + 1)) / 2);
  const foodNeed = k.pledge === "food_reserve" && k.turnsLeftInTerm <= 4 ? 4 : 0;
  if (proj.foodShortage > 0 || proj.foodEnd + farmsOut - reqNext < foodNeed) build(["farm"], 0);

  // 5. Pledge pursuit
  if (k.pledge === "clean_air" && proj.pollutionNext > 3 && k.turnsLeftInTerm <= 3) {
    for (const c of handCards(state, "park", "env_regulation")) push(playBest(state, c));
    if (pledgePause) {
      for (const b of listBuildings(state)) {
        if ((b.defId === "steel_mill" || b.defId === "workshop") && !b.paused) push({ type: "toggle_pause", buildingId: b.id });
      }
    }
  }
  if (k.pledge === "green_spaces" && k.active.park < 2) build(["park"], 0);
  if (k.pledge === "research_drive") build(["university"], 2);

  // 6. Growth toward the term's population target (just in time, never beyond it)
  if (proj.populationNext < target || P < target) {
    if (proj.housing < Math.min(target, proj.populationNext + 1)) build(["house", "public_housing"], reserve);
    if (proj.jobs < Math.min(target, proj.populationNext + 1)) {
      const jobCards: CardDefId[] = ind
        ? ["mine", "workshop", "commercial"]
        : sci
          ? ["workshop", "commercial", "mine"]
          : ["mine", "commercial", "workshop", "station"];
      build(jobCards, reserve);
      for (const c of handCards(state, "job_training")) push(playBest(state, c));
    }
  }
  if (k.pledge === "full_employment" && proj.jobs < P) {
    build(["commercial", "workshop", "mine"], 0);
    for (const c of handCards(state, "job_training")) push(playBest(state, c));
  }

  // 7. Strategy development: mine → workshop → water route → (power) → steel mill → port
  const chainTime = ind ? state.turn >= 4 : state.turn >= 9;
  if (chainTime || owned("mine") > 0) {
    const steelPower = demandOf(state, "steel_mill");
    const waterReady = k.board.port > 0 || state.map.tiles.some((t) => waterGoal(t) && adjacentToRoad(state, t.x, t.y));
    if (k.board.mine === 0) build(["mine"], 2);
    if (k.board.mine > 0 && k.board.workshop === 0) {
      if (slack >= 1) build(["workshop"], ind ? 2 : reserve);
      else build(["power_plant"], 2);
    }
    // Finish the road to the water before paying for the steel mill.
    if (k.board.mine > 0 && !waterReady && state.resources.funds >= 2) push(roadCmd(roadStepToward(state, waterGoal)));
    if (k.board.workshop > 0 && k.board.steel_mill === 0 && waterReady) {
      if (slack >= steelPower) build(["steel_mill"], 2);
      else if (owned("steel_mill") > 0) build(["power_plant"], 2);
    }
    if (k.board.steel_mill > 0 && k.board.port === 0) {
      build(["port"], 0);
      const port = handCards(state, "port")[0];
      if (port && state.resources.funds < CARDS.port.cost && state.loan.repayments.length === 0 && validTargets(state, port).length > 0) {
        push({ type: "take_loan" });
      }
    }
    // Road toward ore once a mine card is owned.
    if (k.board.mine === 0 && owned("mine") > 0 && state.resources.funds >= 2) push(roadCmd(roadStepToward(state, oreGoal)));
  }
  if (sci || (bal && state.turn >= 9)) {
    if (k.board.university === 0) build(["university"], reserve + (sci ? 2 : 8));
    if (k.board.university > 0 && k.board.workshop === 0) build(["workshop"], reserve);
    if (k.board.university > 0 && k.board.workshop > 0) for (const c of handCards(state, "research_subsidy")) push(playBest(state, c));
    if (state.resources.funds >= reserve + 2) for (const c of handCards(state, "research_grant")) push(playBest(state, c));
  }
  if (bal && k.board.station === 0 && state.turn >= 9 && k.board.port > 0) build(["station"], reserve + 6);
  if (bal && k.board.station > 0 && k.board.port > 0) build(["commercial"], reserve + 6);
  for (const c of handCards(state, "low_power_furnace", "battery_grid", "exhaust_scrubber")) {
    if (canAfford(state, c, reserve)) push(playBest(state, c));
  }

  // 8. Pollution management
  const petition = state.events.active.some((e) => e.type === "pollution_petition");
  const pollutionHigh = proj.pollutionNext >= 6 || petition;
  if (pollutionHigh || (bal && k.board.steel_mill > 0 && k.board.port > 0)) {
    for (const c of handCards(state, "park")) {
      const site = bestSite(state, c);
      if (site && siteScore(state, "park", site) >= 6 && canAfford(state, c, pollutionHigh ? 0 : reserve)) out.push(...buildWithDiscount(state, c));
    }
  }
  if (pollutionHigh && k.active.steel_mill > 0) for (const c of handCards(state, "env_regulation")) push(playBest(state, c));
  if (petition && proj.pollutionNext >= 8) {
    for (const b of listBuildings(state)) if (b.defId === "workshop" && !b.paused && k.board.steel_mill === 0) push({ type: "toggle_pause", buildingId: b.id });
  }

  // 9. Income policies & support
  for (const c of handCards(state, "corporate_attraction")) if (state.resources.funds >= CARDS[c.defId].cost + 1) push(playBest(state, c));
  for (const c of handCards(state, "resident_consultation")) push(playBest(state, c));

  // 10. Insolvency triage: sell the least essential upkeep when bankruptcy looms
  if (strategy !== "reckless" && (state.bankruptcyStreak >= 1 || proj.fundsEnd < -8)) {
    const slackNow = proj.powerSupply - proj.powerDemand;
    const expendable = (b: BuildingInstance): number => {
      switch (b.defId) {
        case "university":
          return k.pledge === "research_drive" ? 0 : 4;
        case "station":
        case "park":
          return 3;
        case "steel_mill":
          return k.board.port === 0 && owned("port") === 0 ? 3 : 0;
        case "power_plant":
          return slackNow >= BUILDINGS.power_plant.stats.powerSupply ? 3 : 0;
        case "commercial":
          return 1;
        default:
          return 0;
      }
    };
    const victims = listBuildings(state)
      .filter((b) => expendable(b) > 0)
      .sort((a, b) => expendable(b) - expendable(a) || b.id - a.id);
    if (victims[0]) push({ type: "sell_building", buildingId: victims[0].id });
  }

  // 11. Sell dead weight (depleted mines)
  for (const b of listBuildings(state)) {
    if (b.defId === "mine" && (tileAt(state, b.x, b.y)?.oreRemaining ?? 0) === 0) push({ type: "sell_building", buildingId: b.id });
  }

  // 12. Levy into funds (skip on the last turn of a term when support matters most)
  const lastOfTerm = k.turnsLeftInTerm === 1;
  if (!lastOfTerm && state.resources.funds < 40) for (const c of handCards(state, "tax_levy")) push(playBest(state, c));

  // 13. Keep land available for planned builds
  const wantsLand = state.cards.hand.some((c) => CARDS[c.defId].kind === "construction" && BUILDINGS[CARDS[c.defId].building ?? "house"].terrain === "plains");
  if (wantsLand && buildableCount(state) < 2 && state.resources.funds >= reserve + 1) push(roadCmd(expansionRoad(state)));

  return out;
}

function recklessCandidates(state: GameState): GameCommand[] {
  const out: GameCommand[] = [];
  if (state.loan.repayments.length === 0) out.push({ type: "take_loan" });
  const order: CardDefId[] = ["steel_mill", "power_plant", "university", "workshop", "station", "commercial", "park", "house", "farm", "mine", "port"];
  for (const c of handCards(state, ...order)) {
    const cmd = playBest(state, c);
    if (cmd) out.push(cmd);
  }
  for (const c of handCards(state, "env_regulation", "research_subsidy", "job_training")) out.push({ type: "play_card", instanceId: c.instanceId });
  const road = expansionRoad(state);
  if (road) out.push({ type: "build_road", ...road });
  return out;
}

function randomCandidates(state: GameState, mem: Memory): GameCommand[] {
  if (mem.rng.chance(0.2)) return [];
  const cmds: GameCommand[] = [];
  for (const c of state.cards.hand) {
    if (CARDS[c.defId].kind === "construction") {
      const t = validTargets(state, c);
      if (t.length > 0) cmds.push({ type: "play_card", instanceId: c.instanceId, target: mem.rng.pick(t) });
    } else cmds.push({ type: "play_card", instanceId: c.instanceId });
  }
  const road = expansionRoad(state);
  if (road && mem.rng.chance(0.3)) cmds.push({ type: "build_road", ...road });
  if (mem.rng.chance(0.05)) cmds.push({ type: "take_loan" });
  return mem.rng.shuffle(cmds);
}

// ---------------------------------------------------------------------------
// Step & run
// ---------------------------------------------------------------------------

const MAX_ACTIONS_PER_TURN = 16;

/** Chooses and applies one command. Always returns an accepted command. */
export function botStep(state: GameState, strategy: StrategyId, mem: Memory): { command: GameCommand; result: OkResult } {
  const attempt = (cmd: GameCommand) => {
    const r = tryCommand(state, cmd);
    return r ? { command: cmd, result: r } : null;
  };
  if (mem.turn !== state.turn) {
    mem.turn = state.turn;
    mem.actionsThisTurn = 0;
  }
  switch (state.phase) {
    case "pledge_select": {
      const r = attempt({ type: "choose_pledge", pledgeId: choosePledge(state, strategy, mem) });
      if (r) return r;
      break;
    }
    case "discard_select": {
      const r = attempt(chooseDiscard(state, strategy, mem));
      if (r) return r;
      break;
    }
    case "election": {
      const r = attempt({ type: "acknowledge_election" });
      if (r) return r;
      break;
    }
    case "reelection_perk": {
      const r = attempt(choosePerk(state, strategy, mem)) ?? attempt({ type: "choose_perk", perkId: state.perks.options[0] as PerkId });
      if (r) return r;
      break;
    }
    case "reward_select": {
      const r = attempt(chooseReward(state, strategy, mem)) ?? attempt({ type: "choose_reward", defId: null });
      if (r) return r;
      break;
    }
    case "planning": {
      if (strategy !== "passive" && mem.actionsThisTurn < MAX_ACTIONS_PER_TURN) {
        const candidates =
          strategy === "random"
            ? randomCandidates(state, mem)
            : strategy === "reckless"
              ? recklessCandidates(state)
              : planningCandidates(state, strategy);
        for (const cmd of candidates) {
          const r = attempt(cmd);
          if (r) {
            mem.actionsThisTurn++;
            return r;
          }
        }
      }
      const r = attempt({ type: "advance_turn" });
      if (r) return r;
      break;
    }
    case "ended":
      break;
  }
  throw new Error(`bot stuck in phase ${state.phase} at turn ${state.turn}`);
}

export interface TurnMetrics {
  turn: number;
  funds: number;
  netIncome: number;
  research: number;
  pollution: number;
  support: number;
  deckSize: number;
  population: number;
}

export interface AutoplayResult {
  seed: number;
  scenarioId: ScenarioId;
  mayorId: MayorId;
  strategy: StrategyId;
  endReason: EndReason | "unfinished";
  endTurn: number;
  electionsReached: number[];
  electionsLost: number[];
  bankruptcyWarnings: number;
  recoveredFromWarning: boolean;
  deadlockTurns: number;
  planningTurns: number;
  checkpoints: Record<number, TurnMetrics | null>;
  commands: GameCommand[];
  finalState: GameState;
  cardsOffered: Partial<Record<CardDefId, number>>;
  cardsPicked: Partial<Record<CardDefId, number>>;
  cardsPlayed: Partial<Record<CardDefId, number>>;
  cardsHeld: Partial<Record<CardDefId, number>>;
}

export interface AutoplayOptions {
  seed: number;
  scenarioId?: ScenarioId;
  mayorId?: MayorId;
  strategy: StrategyId;
  maxCommands?: number;
}

const CHECKPOINTS = [8, 16, 24, 32];

export function runAutoplay(opts: AutoplayOptions): AutoplayResult {
  let state = createInitialState({ seed: opts.seed, scenarioId: opts.scenarioId, mayorId: opts.mayorId });
  const mem: Memory = { rng: standaloneRng((opts.seed ^ 0x5bd1e995) >>> 0), turn: 0, actionsThisTurn: 0 };
  const commands: GameCommand[] = [];
  const checkpoints: Record<number, TurnMetrics | null> = { 8: null, 16: null, 24: null, 32: null };
  const electionsReached: number[] = [];
  const electionsLost: number[] = [];
  let warnings = 0;
  let recovered = false;
  let deadlockTurns = 0;
  let planningTurns = 0;
  let lastCountedTurn = 0;
  const cardsOffered: Partial<Record<CardDefId, number>> = {};
  const cardsPicked: Partial<Record<CardDefId, number>> = {};
  const cardsPlayed: Partial<Record<CardDefId, number>> = {};
  const cardsHeld: Partial<Record<CardDefId, number>> = {};
  const bump = (m: Partial<Record<CardDefId, number>>, id: CardDefId) => {
    m[id] = (m[id] ?? 0) + 1;
  };
  const max = opts.maxCommands ?? 5000;

  while (state.phase !== "ended" && commands.length < max) {
    if (state.phase === "planning" && lastCountedTurn !== state.turn) {
      lastCountedTurn = state.turn;
      planningTurns++;
      if (state.turnState.deadlockAtStart || !hasLegalCardPlay(state)) deadlockTurns++;
      for (const c of state.cards.hand) bump(cardsHeld, c.defId);
    }
    const { command, result } = botStep(state, opts.strategy, mem);
    commands.push(command);
    state = result.state;
    for (const ev of result.events) {
      if (ev.type === "card_played") bump(cardsPlayed, ev.defId);
      if (ev.type === "cards_drawn" && command.type === "play_card") {
        for (const id of ev.instanceIds) {
          const c = state.cards.hand.find((h) => h.instanceId === id);
          if (c) bump(cardsHeld, c.defId);
        }
      }
      if (ev.type === "reward_offered") for (const id of ev.options) bump(cardsOffered, id);
      if (ev.type === "reward_chosen" && ev.defId) bump(cardsPicked, ev.defId);
      if (ev.type === "bankruptcy_warning") warnings++;
      if (ev.type === "election") {
        electionsReached.push(ev.result.turn);
        if (!ev.result.won) electionsLost.push(ev.result.turn);
      }
      if (ev.type === "settlement") {
        if (warnings > 0 && ev.report.bankruptcy.streak === 0) recovered = true;
        if (CHECKPOINTS.includes(ev.report.turn)) {
          checkpoints[ev.report.turn] = {
            turn: ev.report.turn,
            funds: ev.report.finance.fundsEnd,
            netIncome: ev.report.finance.delta,
            research: ev.report.stocks.research,
            pollution: ev.report.pollution.next,
            support: ev.report.supportDisplay,
            deckSize: deckSize(state),
            population: ev.report.populationEnd,
          };
        }
      }
    }
  }
  return {
    seed: opts.seed,
    scenarioId: state.scenarioId,
    mayorId: state.mayorId,
    strategy: opts.strategy,
    endReason: state.ended ? state.ended.reason : "unfinished",
    endTurn: state.turn,
    electionsReached,
    electionsLost,
    bankruptcyWarnings: warnings,
    recoveredFromWarning: recovered,
    deadlockTurns,
    planningTurns,
    checkpoints,
    commands,
    finalState: state,
    cardsOffered,
    cardsPicked,
    cardsPlayed,
    cardsHeld,
  };
}

