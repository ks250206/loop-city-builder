/**
 * Half-year settlement core (docs §2 処理順, §4, §5, §6).
 *
 * `computeSettlement` is pure and RNG-free: it reads the state and returns the
 * full outcome without mutating anything. The command layer applies it, then
 * rolls new city events with the `event` stream. The HUD projection and the
 * placement preview reuse the same function on copies.
 */
import {
  BANKRUPTCY_LINE,
  BASE_SUPPORT,
  BUILDINGS,
  EXPORT_PRICES,
  EXPORT_SLOTS,
  FACTION_IDS,
  FACTION_NAMES,
  PETITION_PENALTY,
  PETITION_THRESHOLD,
  POLLUTION_MAX,
  RECESSION_PRICES,
  STORAGE_CAP,
  cardParam,
} from "./content.ts";
import {
  categoryOf,
  effectiveStats,
  evaluateDistricts,
  evaluateOperations,
  floodedTiles,
  hasTech,
  isActive,
  listBuildings,
  orthBuildings,
  policyActive,
  tileAt,
  tileIndex,
} from "./helpers.ts";
import type { OperationsEval } from "./helpers.ts";
import { rational, toJSON, toRounded } from "./rational.ts";
import type { Rational } from "./rational.ts";
import type {
  BuildingInstance,
  BuildingReport,
  CauseTrace,
  CityEventType,
  DistrictActivation,
  FactionId,
  FactionReport,
  FactionState,
  GameState,
  ProductionIssue,
  SettlementReport,
  StockResource,
} from "./types.ts";

export interface SettlementOutcome {
  report: SettlementReport;
  next: {
    funds: number;
    population: number;
    food: number;
    ore: number;
    steel: number;
    goods: number;
    research: number;
    pollution: number;
    happiness: number;
    congestion: number;
  };
  oreMined: { tile: number; amount: number }[];
  statuses: { id: number; status: BuildingReport["status"]; issue: ProductionIssue | null }[];
  districts: DistrictActivation[];
  exported: number;
  exportRevenue: number;
  researchProduced: number;
  support: Rational;
  factions: Record<FactionId, FactionState>;
  loanRepaid: boolean;
  bankruptcyStreak: number;
  recoveryNeeded: number;
  bankrupt: boolean;
  resolvedEventIds: number[];
  employed: number;
  activeParks: number;
  ops: OperationsEval;
}

export function buildingLabel(b: { id: number; defId: BuildingInstance["defId"] }): string {
  return `${BUILDINGS[b.defId].name}#${b.id}`;
}

const STATUS_TEXT: Record<BuildingReport["status"], string> = {
  active: "稼働",
  disconnected: "道路未接続",
  paused: "休止中",
  flooded: "浸水",
  no_power: "電力不足",
};

const ISSUE_TEXT: Record<ProductionIssue, string> = {
  no_input: "投入欠品",
  storage_full: "満庫",
  ore_depleted: "鉱床枯渇",
};

function recessionActive(state: GameState, turn: number): boolean {
  return state.events.active.some(
    (e) => e.type === "global_recession" && e.startTurn <= turn && turn <= e.endTurn,
  );
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function computeSettlement(state: GameState): SettlementOutcome {
  const turn = state.turn;
  const P = state.resources.population;
  const flooded = floodedTiles(state, turn);

  // 1–2. Connectivity + power
  const ops = evaluateOperations(state, flooded);
  const buildings = listBuildings(state);
  const active = (b: BuildingInstance) => isActive(ops, b);
  const byPriority = (a: BuildingInstance, b: BuildingInstance) => a.priority - b.priority || a.id - b.id;
  const reports = new Map<number, BuildingReport>();
  for (const b of buildings) {
    const st = ops.status.get(b.id) ?? "disconnected";
    reports.set(b.id, {
      id: b.id,
      defId: b.defId,
      x: b.x,
      y: b.y,
      status: st,
      issue: null,
      powerDemand: ops.demandById.get(b.id) ?? effectiveStats(state, b).powerDemand,
      powered: st === "active",
      output: {},
      input: {},
      note: STATUS_TEXT[st],
    });
  }

  // 3. Districts
  const districts = evaluateDistricts(state, ops);
  const districtTax = districts.reduce((a, d) => a + d.taxBonus, 0);
  const researchBonusByAnchor = new Map<number, number>();
  for (const d of districts) {
    if (d.researchBonus > 0) researchBonusByAnchor.set(d.anchorId, (researchBonusByAnchor.get(d.anchorId) ?? 0) + d.researchBonus);
  }

  // 4. Production & supply chain
  let food = state.resources.food;
  let ore = state.resources.ore;
  let steel = state.resources.steel;
  let goods = state.resources.goods;
  let research = state.resources.research;
  const startFood = food;
  let foodProduced = 0;
  let oreProduced = 0;
  let steelProduced = 0;
  let goodsProduced = 0;
  let researchProduced = 0;
  let oreUsed = 0;
  let steelUsed = 0;
  const oreMined: { tile: number; amount: number }[] = [];
  const setIssue = (b: BuildingInstance, issue: ProductionIssue) => {
    const r = reports.get(b.id) as BuildingReport;
    r.issue = issue;
    r.note = `${STATUS_TEXT[r.status]}・${ISSUE_TEXT[issue]}`;
  };

  const ofCat = (cat: ReturnType<typeof categoryOf>) =>
    buildings.filter((b) => categoryOf(b) === cat && active(b)).sort(byPriority);

  for (const b of ofCat("farm")) {
    const amount = effectiveStats(state, b).food;
    const room = Math.max(0, STORAGE_CAP - food);
    const made = Math.min(amount, room);
    food += made;
    foodProduced += made;
    (reports.get(b.id) as BuildingReport).output.food = made;
    if (made < amount) setIssue(b, "storage_full");
  }
  for (const b of ofCat("mine")) {
    const tile = tileAt(state, b.x, b.y);
    const remaining = tile?.oreRemaining ?? 0;
    const amount = effectiveStats(state, b).ore;
    if (remaining <= 0) {
      setIssue(b, "ore_depleted");
      continue;
    }
    const room = Math.max(0, STORAGE_CAP - ore);
    const made = Math.min(amount, remaining, room);
    ore += made;
    oreProduced += made;
    if (made > 0) oreMined.push({ tile: tileIndex(b.x, b.y), amount: made });
    (reports.get(b.id) as BuildingReport).output.ore = made;
    if (made < amount) setIssue(b, room <= 0 ? "storage_full" : remaining < amount ? "ore_depleted" : "storage_full");
  }
  for (const b of ofCat("steel_mill")) {
    if (ore < 2) {
      setIssue(b, "no_input");
      continue;
    }
    if (steel >= STORAGE_CAP) {
      setIssue(b, "storage_full");
      continue;
    }
    ore -= 2;
    oreUsed += 2;
    steel += 1;
    steelProduced += 1;
    const r = reports.get(b.id) as BuildingReport;
    r.input.ore = 2;
    r.output.steel = 1;
  }
  for (const b of ofCat("workshop")) {
    if (steel < 1) {
      setIssue(b, "no_input");
      continue;
    }
    if (goods >= STORAGE_CAP) {
      setIssue(b, "storage_full");
      continue;
    }
    steel -= 1;
    steelUsed += 1;
    goods += 1;
    goodsProduced += 1;
    const r = reports.get(b.id) as BuildingReport;
    r.input.steel = 1;
    r.output.goods = 1;
  }
  for (const b of ofCat("university")) {
    const amount = effectiveStats(state, b).research + (researchBonusByAnchor.get(b.id) ?? 0);
    research += amount;
    researchProduced += amount;
    (reports.get(b.id) as BuildingReport).output.research = amount;
  }

  // 5. Food consumption
  const required = Math.ceil(P / 2);
  const consumed = Math.min(food, required);
  const foodShortage = required - consumed;
  food -= consumed;

  // 6. Export
  const anyActivePort = buildings.some((b) => categoryOf(b) === "port" && active(b));
  const anyPort = buildings.some((b) => categoryOf(b) === "port");
  const recession = recessionActive(state, turn);
  const prices = recession ? RECESSION_PRICES : EXPORT_PRICES;
  let sold = 0;
  let exportRevenue = 0;
  let exportReason = "";
  if (!anyPort) exportReason = "港なし";
  else if (!anyActivePort) exportReason = "港が停止";
  else if (state.holdExports) exportReason = "出荷保留";
  else if (goods <= 0) exportReason = "完成品の在庫なし";
  if (anyActivePort && !state.holdExports) {
    sold = Math.min(EXPORT_SLOTS, goods);
    for (let i = 0; i < sold; i++) exportRevenue += prices[i] ?? 0;
    goods -= sold;
    if (sold > 0) exportReason = recession ? "不況中の半額輸出" : "輸出";
  }

  // 7. Finance
  let operationalHousing = 0;
  let operationalJobs = 0;
  for (const b of buildings) {
    if (!active(b)) continue;
    const s = effectiveStats(state, b);
    operationalHousing += s.housing;
    operationalJobs += s.jobs;
  }
  const training = policyActive(state, "job_training");
  if (training) operationalJobs += cardParam("job_training", training.card.upgraded, "jobs");
  const employed = Math.min(P, operationalJobs);
  const tax = Math.floor(employed / 2);
  const envReg = policyActive(state, "env_regulation");
  let upkeep = 0;
  for (const b of buildings) {
    upkeep += effectiveStats(state, b).upkeep;
    if (envReg && b.defId === "steel_mill") upkeep += cardParam("env_regulation", envReg.card.upgraded, "steelUpkeep");
  }
  if (state.perks.active === "fiscal_discipline") upkeep = Math.max(0, upkeep - 1);
  const corp = policyActive(state, "corporate_attraction");
  const policyIncome = corp ? cardParam("corporate_attraction", corp.card.upgraded, "income") : 0;
  const loanRepayment = state.loan.repayments[0] ?? 0;
  const fundsStart = state.resources.funds;
  const delta = tax + districtTax + exportRevenue + policyIncome - upkeep - loanRepayment;
  const funds = fundsStart + delta;
  let bankruptcyStreak = state.bankruptcyStreak;
  let recoveryNeeded = 0;
  if (funds < BANKRUPTCY_LINE) {
    bankruptcyStreak += 1;
    recoveryNeeded = BANKRUPTCY_LINE - funds;
  } else {
    bankruptcyStreak = 0;
  }
  const bankrupt = bankruptcyStreak >= 2;

  // 8. Migration
  const hadBlackout = ops.unpoweredIds.length > 0;
  let popDelta = 0;
  let migrationReason = "横ばい";
  if (foodShortage > 0 || P > operationalHousing) {
    popDelta = P > 0 ? -1 : 0;
    migrationReason = foodShortage > 0 ? `食料不足${foodShortage}で転出` : `住宅不足（容量${operationalHousing}<人口${P}）で転出`;
  } else if (operationalHousing - P >= 1 && operationalJobs - P >= 1 && !hadBlackout) {
    popDelta = 1;
    migrationReason = "空室・空き雇用があり転入";
  } else {
    const why: string[] = [];
    if (operationalHousing - P < 1) why.push("空室なし");
    if (operationalJobs - P < 1) why.push("空き雇用なし");
    if (hadBlackout) why.push("停電");
    migrationReason = `横ばい（${why.join("・")}）`;
  }
  const population = Math.max(0, P + popDelta);

  // 9. Pollution
  const activeWorkshops = ofCat("workshop").length;
  const activeSteel = ofCat("steel_mill").length;
  let perSteel = 2;
  if (envReg) perSteel -= cardParam("env_regulation", envReg.card.upgraded, "steelEmissionCut");
  if (hasTech(state, "exhaust_scrubber")) perSteel -= 1;
  perSteel = Math.max(0, perSteel);
  const steelEmission = perSteel * activeSteel;
  const activeParks = ofCat("park");
  const parksNearIndustry = activeParks.filter((p) =>
    orthBuildings(state, p.x, p.y).some((n) => BUILDINGS[n.defId].industry),
  ).length;
  const prevPollution = state.resources.pollution;
  const pollution = clamp(prevPollution + activeWorkshops + steelEmission - 1 - parksNearIndustry, 0, POLLUTION_MAX);

  // 10. Congestion & happiness
  const activeStations = ofCat("station").length;
  const congestion = Math.max(0, employed - 6 - 3 * activeStations);
  const happiness = clamp(60 + 2 * activeParks.length - 3 * foodShortage - pollution - congestion, 0, 100);

  // 11. Event deadlines judged this settlement
  const resolvedEventIds: number[] = [];
  const eventsResolved: SettlementReport["eventsResolved"] = [];
  let petitionPenalty = 0;
  for (const ev of state.events.active) {
    if (ev.endTurn !== turn) continue;
    let outcome = "";
    if (ev.type === "pollution_petition") {
      if (pollution < PETITION_THRESHOLD) outcome = `解決（公害${pollution}）`;
      else {
        petitionPenalty += PETITION_PENALTY;
        outcome = `未解決（公害${pollution}）住民派−${PETITION_PENALTY}`;
      }
    } else if (ev.type === "flood") {
      const hit = buildings.filter((b) => (reports.get(b.id) as BuildingReport).status === "flooded");
      outcome = hit.length > 0 ? `浸水停止: ${hit.map(buildingLabel).join("、")}` : "被害なし";
    } else if (ev.type === "global_recession") {
      outcome = "不況終了";
    } else if (ev.type === "startup_offer") {
      outcome = ev.responded ? "対応済み" : "失効";
    }
    resolvedEventIds.push(ev.id);
    eventsResolved.push({ id: ev.id, type: ev.type as CityEventType, outcome });
  }

  // 12. Factions
  const activeIndustry = buildings.filter((b) => BUILDINGS[b.defId].industry && active(b)).length;
  const activeUniversities = ofCat("university").length;
  const mods = state.turnState.supportMods;
  const facReports: FactionReport[] = [];
  const factions = {} as Record<FactionId, FactionState>;
  const lines: Record<FactionId, { label: string; value: number }[]> = {
    union: [],
    capitalists: [],
    residents: [],
    environmentalists: [],
    technocrats: [],
  };
  const weights: Record<FactionId, number> = {
    union: 2 + employed,
    capitalists: 2 + activeIndustry,
    residents: 2 + P,
    environmentalists: 2 + activeParks.length,
    technocrats: 2 + 2 * activeUniversities,
  };
  if (employed >= P && P > 0) lines.union.push({ label: "完全雇用", value: 8 });
  if (foodShortage > 0) lines.union.push({ label: "食料不足", value: -8 });
  if (training) lines.union.push({ label: "職業訓練", value: cardParam("job_training", training.card.upgraded, "union") });
  if (sold > 0) lines.capitalists.push({ label: "当期輸出", value: 8 });
  if (envReg) lines.capitalists.push({ label: "環境規制", value: -cardParam("env_regulation", envReg.card.upgraded, "capitalistsPenalty") });
  if (corp) lines.capitalists.push({ label: "企業誘致", value: cardParam("corporate_attraction", corp.card.upgraded, "capitalists") });
  lines.residents.push({ label: `幸福度${happiness}−50`, value: happiness - 50 });
  if (state.turnState.taxLevies > 0) lines.residents.push({ label: `徴税×${state.turnState.taxLevies}`, value: -2 * state.turnState.taxLevies });
  if (petitionPenalty > 0) lines.residents.push({ label: "公害請願（未解決）", value: -petitionPenalty });
  if (state.perks.active === "steady_support") lines.residents.push({ label: "地域の信頼", value: 4 });
  if (activeParks.length > 0) lines.environmentalists.push({ label: `稼働公園×${activeParks.length}`, value: 2 * activeParks.length });
  if (pollution > 0) lines.environmentalists.push({ label: `公害${pollution}`, value: -pollution });
  if (researchProduced > 0) lines.technocrats.push({ label: "当期研究生産", value: 8 });
  for (const f of FACTION_IDS) {
    if (mods[f]) lines[f].push({ label: "当期カード補正", value: mods[f] });
  }
  let weightSum = 0;
  let weighted = 0;
  for (const f of FACTION_IDS) {
    const support = clamp(BASE_SUPPORT + lines[f].reduce((a, l) => a + l.value, 0), 0, 100);
    factions[f] = { weight: weights[f], support };
    weightSum += weights[f];
    weighted += weights[f] * support;
  }
  const support = rational(weighted, weightSum);
  for (const f of FACTION_IDS) {
    const fs = factions[f];
    facReports.push({
      faction: f,
      weight: fs.weight,
      support: fs.support,
      breakdown: lines[f],
      contribution: Math.round(((fs.weight * fs.support) / weightSum) * 10) / 10,
    });
  }

  // Report & causal traces
  const statuses = buildings.map((b) => {
    const r = reports.get(b.id) as BuildingReport;
    return { id: b.id, status: r.status, issue: r.issue };
  });
  const causes = buildCauses(state, {
    buildings,
    reports,
    ops,
    sold,
    anyPort,
    anyActivePort,
    foodShortage,
    required,
    foodProduced,
    delta,
    tax,
    upkeep,
    exportRevenue,
    loanRepayment,
    migrationReason,
    popDelta,
    pollutionDelta: pollution - prevPollution,
    recession,
  });

  const report: SettlementReport = {
    turn,
    populationStart: P,
    populationEnd: population,
    migration: { delta: popDelta, reason: migrationReason },
    connectivity: { connectedIds: ops.connectedIds, isolatedIds: ops.isolatedIds },
    power: {
      supply: ops.powerSupply,
      demand: ops.powerDemand,
      allocated: ops.powerAllocated,
      unpoweredIds: ops.unpoweredIds,
      blackout: hadBlackout,
    },
    buildings: buildings.map((b) => reports.get(b.id) as BuildingReport),
    districts,
    production: {
      food: foodProduced,
      ore: oreProduced,
      steel: steelProduced,
      goods: goodsProduced,
      research: researchProduced,
      oreUsed,
      steelUsed,
    },
    food: { start: startFood, produced: foodProduced, required, consumed, shortage: foodShortage, end: food },
    exports: { sold, revenue: exportRevenue, prices: prices.slice(), held: state.holdExports, recession, reason: exportReason },
    housing: operationalHousing,
    jobs: operationalJobs,
    employed,
    finance: {
      fundsStart,
      tax,
      districtTax,
      exportRevenue,
      policyIncome,
      upkeep,
      loanRepayment,
      delta,
      fundsEnd: funds,
    },
    pollution: {
      previous: prevPollution,
      workshops: activeWorkshops,
      steelEmission,
      recovery: 1,
      parks: parksNearIndustry,
      next: pollution,
    },
    happiness,
    congestion,
    factions: facReports,
    support: toJSON(support),
    supportDisplay: toRounded(support, 1),
    eventsResolved,
    stocks: { food, ore, steel, goods, research },
    bankruptcy: { streak: bankruptcyStreak, recoveryNeeded },
    causes,
  };

  return {
    report,
    next: { funds, population, food, ore, steel, goods, research, pollution, happiness, congestion },
    oreMined,
    statuses,
    districts,
    exported: sold,
    exportRevenue,
    researchProduced,
    support,
    factions,
    loanRepaid: loanRepayment > 0,
    bankruptcyStreak,
    recoveryNeeded,
    bankrupt,
    resolvedEventIds,
    employed,
    activeParks: activeParks.length,
    ops,
  };
}

interface CauseInput {
  buildings: BuildingInstance[];
  reports: Map<number, BuildingReport>;
  ops: OperationsEval;
  sold: number;
  anyPort: boolean;
  anyActivePort: boolean;
  foodShortage: number;
  required: number;
  foodProduced: number;
  delta: number;
  tax: number;
  upkeep: number;
  exportRevenue: number;
  loanRepayment: number;
  migrationReason: string;
  popDelta: number;
  pollutionDelta: number;
  recession: boolean;
}

function explainBuilding(r: BuildingReport): string {
  return `${buildingLabel(r)} ${r.note}`;
}

/** Builds human-readable causal chains (e.g. 輸出減 ← 鋼材欠品 ← 製鉄所停止 ← 電力不足). */
function buildCauses(state: GameState, c: CauseInput): CauseTrace[] {
  const out: CauseTrace[] = [];
  const rep = (cat: string) =>
    c.buildings.filter((b) => categoryOf(b) === cat).map((b) => c.reports.get(b.id) as BuildingReport);
  const powerNote = `供給${c.ops.powerSupply}／需要${c.ops.powerDemand}`;

  if (c.anyPort) {
    const prevSold = state.lastReport?.exports.sold ?? 0;
    if (c.sold < EXPORT_SLOTS && (c.sold < prevSold || c.sold === 0)) {
      const chain: string[] = [];
      if (!c.anyActivePort) {
        for (const r of rep("port")) chain.push(explainBuilding(r));
      } else if (state.holdExports) {
        chain.push("出荷保留中");
      } else {
        chain.push("完成品の在庫不足");
        for (const w of rep("workshop")) if (w.status !== "active" || w.issue) chain.push(explainBuilding(w) + (w.issue === "no_input" ? "（鋼材欠品）" : ""));
        for (const s of rep("steel_mill")) if (s.status !== "active" || s.issue) chain.push(explainBuilding(s) + (s.issue === "no_input" ? "（鉄鉱石欠品）" : ""));
        for (const m of rep("mine")) if (m.status !== "active" || m.issue) chain.push(explainBuilding(m));
        if (c.ops.unpoweredIds.length > 0) chain.push(`電力不足（${powerNote}）`);
        if (rep("workshop").length === 0) chain.push("工房がない");
      }
      out.push({ topic: "exports", summary: `輸出${c.sold}個${c.sold < prevSold ? `（前期${prevSold}個から減少）` : ""}`, chain });
    }
    if (c.recession && c.sold > 0) out.push({ topic: "exports", summary: "世界不況で輸出単価が半額", chain: ["単価 3・2・1"] });
  }

  if (c.foodShortage > 0) {
    const chain = [`必要${c.required}／生産${c.foodProduced}＋備蓄`];
    for (const f of rep("farm")) if (f.status !== "active") chain.push(explainBuilding(f));
    out.push({ topic: "food", summary: `食料不足${c.foodShortage}`, chain });
  }

  if (c.ops.unpoweredIds.length > 0) {
    const chain = c.ops.unpoweredIds.map((id) => explainBuilding(c.reports.get(id) as BuildingReport));
    out.push({ topic: "power", summary: `電力不足（${powerNote}）`, chain });
  }

  const stoppedProd = c.buildings
    .map((b) => c.reports.get(b.id) as BuildingReport)
    .filter((r) => r.issue && r.issue !== "storage_full");
  if (stoppedProd.length > 0) {
    out.push({ topic: "production", summary: "生産の欠品・枯渇", chain: stoppedProd.map(explainBuilding) });
  }

  if (c.popDelta !== 0) out.push({ topic: "population", summary: `人口${c.popDelta > 0 ? "+" : ""}${c.popDelta}`, chain: [c.migrationReason] });

  if (c.delta < 0) {
    out.push({
      topic: "funds",
      summary: `収支${c.delta}`,
      chain: [`税収${c.tax}＋輸出${c.exportRevenue}`, `維持費${c.upkeep}`, ...(c.loanRepayment > 0 ? [`返済${c.loanRepayment}`] : [])],
    });
  }
  if (c.pollutionDelta > 0) {
    const chain: string[] = [];
    for (const r of [...rep("workshop"), ...rep("steel_mill")]) if (r.status === "active") chain.push(`${buildingLabel(r)} 排出`);
    out.push({ topic: "pollution", summary: `公害+${c.pollutionDelta}`, chain });
  }
  return out;
}

/** Name helper for faction display. */
export function factionName(id: FactionId): string {
  return FACTION_NAMES[id];
}

export type { StockResource };
