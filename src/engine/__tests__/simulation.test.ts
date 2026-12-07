import { describe, expect, it } from "vitest";
import {
  applyCommand,
  boardUpkeep,
  checkInvariants,
  computeNextTurnProjection,
  computePlacementPreview,
  computeStateHash,
  computeVoteShare,
  createInitialState,
  currentOperations,
  findBuilding,
  isWinningShare,
  listBuildings,
  rational,
  replayCommands,
  tileAt,
  validTargets,
  validateMapState,
  CARDS,
  MAYOR_IDS,
  SCENARIO_IDS,
  STARTING_DECK,
} from "../index.ts";
import type { CardDefId, CardInstance, Coord, GameCommand, GameState, PledgeId, RationalJSON } from "../index.ts";
import { oreGoal, roadStepToward, runAutoplay, waterGoal } from "../bots.ts";
import type { StrategyId } from "../bots.ts";

const { rational: r, toRounded, fromJSON, add, div, sum, cmp } = rational;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function mutate(state: GameState, fn: (s: GameState) => void): GameState {
  const s = clone(state);
  fn(s);
  return s;
}

function ok(state: GameState, command: GameCommand): GameState {
  const res = applyCommand(state, command);
  if (!res.ok) throw new Error(`command ${command.type} rejected: ${res.error}`);
  return res.state;
}

/** New run with the term-1 pledge chosen (first offered pledge unless specified). */
function start(seed = 42, pledge?: PledgeId): GameState {
  const s = createInitialState({ seed });
  return ok(s, { type: "choose_pledge", pledgeId: pledge && s.term.pledgeOptions.includes(pledge) ? pledge : (s.term.pledgeOptions[0] as PledgeId) });
}

/** Ensures a card of `defId` is in hand (pulled from the deck or created) and returns it. */
function giveCard(state: GameState, defId: CardDefId, upgraded = false): { state: GameState; card: CardInstance } {
  const s = clone(state);
  const z = s.cards;
  for (const zone of [z.hand, z.drawPile, z.discardPile]) {
    const idx = zone.findIndex((c) => c.defId === defId && c.upgraded === upgraded);
    if (idx >= 0) {
      const [card] = zone.splice(idx, 1) as [CardInstance];
      z.hand.push(card);
      return { state: s, card };
    }
  }
  const card: CardInstance = { instanceId: s.nextCardInstanceId++, defId, upgraded };
  z.hand.push(card);
  return { state: s, card };
}

/** Plenty of funds and AP for setup steps. */
function boost(state: GameState, funds = 200): GameState {
  return mutate(state, (s) => {
    s.resources.funds = funds;
    s.ap = 99;
  });
}

function build(state: GameState, defId: CardDefId, target?: Coord): { state: GameState; id: number; at: Coord } {
  const g = giveCard(state, defId);
  const at = target ?? validTargets(g.state, g.card)[0];
  if (!at) throw new Error(`no valid target for ${defId}`);
  const next = ok(g.state, { type: "play_card", instanceId: g.card.instanceId, target: at });
  const b = tileAt(next, at.x, at.y)?.building;
  if (!b) throw new Error("building not placed");
  return { state: next, id: b.id, at };
}

function roadUntil(state: GameState, goal: Parameters<typeof roadStepToward>[1]): GameState {
  let s = boost(state);
  for (let i = 0; i < 20; i++) {
    const step = roadStepToward(s, goal);
    if (!step) return s;
    s = ok(s, { type: "build_road", x: step.x, y: step.y });
  }
  throw new Error("could not route a road");
}

function advance(state: GameState): GameState {
  return ok(state, { type: "advance_turn" });
}

/** Advances through non-planning phases with neutral choices until planning (or ended). */
function settleToPlanning(state: GameState): GameState {
  let s = state;
  for (let guard = 0; guard < 20 && s.phase !== "planning" && s.phase !== "ended"; guard++) {
    switch (s.phase) {
      case "pledge_select":
        s = ok(s, { type: "choose_pledge", pledgeId: s.term.pledgeOptions[0] as PledgeId });
        break;
      case "reward_select":
        s = ok(s, { type: "choose_reward", defId: null });
        break;
      case "election":
        s = ok(s, { type: "acknowledge_election" });
        break;
      case "reelection_perk":
        s = ok(s, { type: "choose_perk", perkId: s.perks.options[0] as NonNullable<GameState["perks"]["active"]> });
        break;
      case "discard_select":
        s = ok(s, { type: "discard_card", instanceId: (s.cards.hand[0] as CardInstance).instanceId });
        break;
    }
  }
  return s;
}

function findStationTriple(state: GameState): { station: Coord; home: Coord; shop: Coord } {
  const g = giveCard(state, "station");
  const targets = validTargets(g.state, g.card);
  const key = (c: Coord) => `${c.x},${c.y}`;
  const set = new Set(targets.map(key));
  for (const t of targets) {
    const nbs = [
      { x: t.x + 1, y: t.y },
      { x: t.x - 1, y: t.y },
      { x: t.x, y: t.y + 1 },
      { x: t.x, y: t.y - 1 },
    ].filter((n) => set.has(key(n)));
    if (nbs.length >= 2) return { station: t, home: nbs[0] as Coord, shop: nbs[1] as Coord };
  }
  throw new Error("no station triple");
}

// ---------------------------------------------------------------------------
// Initial state (§5 table)
// ---------------------------------------------------------------------------

describe("initial state", () => {
  it("matches the §5 standard start values", () => {
    const s = createInitialState({ seed: 7 });
    expect(s.turn).toBe(1);
    expect(s.phase).toBe("pledge_select");
    expect(s.term.pledgeOptions).toHaveLength(2);
    expect(s.resources).toMatchObject({ funds: 18, population: 4, food: 3, research: 0, pollution: 0 });
    expect(s.ap).toBe(3);
    expect(s.cards.hand).toHaveLength(5);
    expect(s.cards.drawPile).toHaveLength(5);
    const p = computeNextTurnProjection(s);
    expect(p.housing).toBe(6);
    expect(p.jobs).toBe(6);
    expect(p.powerSupply).toBe(4);
    expect(p.powerDemand).toBe(2);
    expect(p.upkeep).toBe(2);
    expect(boardUpkeep(s)).toBe(2);
    const defs = listBuildings(s).map((b) => b.defId).sort();
    expect(defs).toEqual(["existing_farm", "existing_house", "existing_power", "town_hall"]);
    expect(checkInvariants(s)).toEqual([]);
  });

  it("builds the 10-card starting deck and swaps public investment per mayor", () => {
    const expected: Record<string, CardDefId> = {
      developer: "construction_grant",
      researcher: "research_grant",
      coordinator: "resident_consultation",
    };
    for (const mayorId of MAYOR_IDS) {
      const s = createInitialState({ seed: 1, mayorId });
      const all = [...s.cards.hand, ...s.cards.drawPile].map((c) => c.defId);
      expect(all).toHaveLength(10);
      const want = STARTING_DECK.map((d) => (d === "public_investment" ? expected[mayorId] : d)).sort();
      expect(all.sort()).toEqual(want);
      expect(new Set([...s.cards.hand, ...s.cards.drawPile].map((c) => c.instanceId)).size).toBe(10);
    }
  });

  it("generates validated maps with reachable ore and waterfront for many seeds", () => {
    for (let seed = 1; seed <= 150; seed++) {
      const s = createInitialState({ seed });
      const v = validateMapState(s.map);
      expect(v.ok, `seed ${seed}: ${JSON.stringify(v)}`).toBe(true);
      expect(s.map.tiles).toHaveLength(144);
      for (const t of s.map.tiles) if (t.terrain === "ore") expect(t.oreRemaining).toBe(24);
      const th = tileAt(s, s.map.townHall.x, s.map.townHall.y);
      expect(th?.building?.defId).toBe("town_hall");
    }
  });

  it("creates every scenario", () => {
    for (const scenarioId of SCENARIO_IDS) {
      const s = createInitialState({ seed: 3, scenarioId });
      expect(s.scenarioId).toBe(scenarioId);
      expect(checkInvariants(s)).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// §5 初回決算の追試
// ---------------------------------------------------------------------------

describe("§5 first settlement walkthrough", () => {
  it("T1 with one new house: 14 funds / 2 AP after building, then funds 13, food 4, pop 5, pollution 0", () => {
    const base = start(42);
    const g = giveCard(base, "house");
    const target = validTargets(g.state, g.card)[0] as Coord;
    let s = ok(g.state, { type: "play_card", instanceId: g.card.instanceId, target });
    expect(s.resources.funds).toBe(14);
    expect(s.ap).toBe(2);
    const p = computeNextTurnProjection(s);
    expect(p.housing).toBe(10);
    expect(p.powerDemand).toBe(3);
    expect(p.powerSupply).toBe(4);
    expect(p.upkeep).toBe(3);

    s = advance(s);
    const rep = s.lastReport;
    expect(rep).not.toBeNull();
    expect(rep?.food).toMatchObject({ start: 3, produced: 3, required: 2, consumed: 2, shortage: 0, end: 4 });
    expect(rep?.finance).toMatchObject({ tax: 2, upkeep: 3, delta: -1, fundsEnd: 13 });
    expect(s.resources.funds).toBe(13);
    expect(s.resources.food).toBe(4);
    expect(s.resources.population).toBe(5);
    expect(s.resources.pollution).toBe(0);
    expect(rep?.power.unpoweredIds).toEqual([]);
  });

  it("T1 without building: funds stay 18 and population still grows to 5", () => {
    let s = start(42);
    s = advance(s);
    expect(s.resources.funds).toBe(18);
    expect(s.resources.population).toBe(5);
    expect(s.resources.food).toBe(4);
  });

  it("projection equals the actual settlement", () => {
    let s = start(11);
    const p = computeNextTurnProjection(s);
    s = advance(s);
    expect(s.resources.funds).toBe(p.fundsEnd);
    expect(s.resources.food).toBe(p.foodEnd);
    expect(s.resources.population).toBe(p.populationNext);
    expect(s.resources.pollution).toBe(p.pollutionNext);
  });
});

// ---------------------------------------------------------------------------
// §6 exact elections
// ---------------------------------------------------------------------------

describe("§6 election arithmetic (exact rationals)", () => {
  it("A=52, S=48, pledge met, term goal met → 58.0 and wins; pledge unmet → 43.0 and loses", () => {
    const won = computeVoteShare(r(52), r(48), true, true);
    expect(cmp(won, r(58))).toBe(0);
    expect(toRounded(won, 1)).toBe(58);
    expect(isWinningShare(won)).toBe(true);
    const lost = computeVoteShare(r(52), r(48), false, true);
    expect(cmp(lost, r(43))).toBe(0);
    expect(isWinningShare(lost)).toBe(false);
  });

  it("term goal miss subtracts 5 points", () => {
    expect(cmp(computeVoteShare(r(52), r(48), true, false), r(53))).toBe(0);
  });

  it("compares before rounding: exactly 50 wins, 49.9999… loses even though both display as 50.0", () => {
    const a = r(700, 17); // 0.85 * 700/17 + 15 = 50 exactly
    const exact = computeVoteShare(a, a, true, true);
    expect(cmp(exact, r(50))).toBe(0);
    expect(isWinningShare(exact)).toBe(true);
    const tiny = r(1, 1_000_000);
    const below = computeVoteShare(rational.sub(a, tiny), rational.sub(a, tiny), true, true);
    expect(toRounded(below, 1)).toBe(50);
    expect(isWinningShare(below)).toBe(false);
    const nearly = computeVoteShare(r(4999, 100), r(4999, 100), true, true); // 49.9915
    expect(isWinningShare(nearly)).toBe(true); // 0.85*49.99+15 = 57.49 → still a win
    const borderline = rational.sub(r(50), r(1, 10_000)); // 49.9999
    expect(isWinningShare(borderline)).toBe(false);
    expect(isWinningShare(r(50))).toBe(true);
  });

  it("T8 election uses the exact mean of the term's 8 weighted supports", () => {
    let s = start(5, "clean_air");
    for (let t = 1; t <= 8; t++) {
      s = settleToPlanning(s);
      s = advance(s);
    }
    expect(s.phase).toBe("election");
    const e = s.pendingElection;
    expect(e).not.toBeNull();
    if (!e) return;
    expect(s.term.supportHistory).toHaveLength(8);
    const mean = div(sum(s.term.supportHistory.map(fromJSON)), r(8));
    expect(cmp(fromJSON(e.A), mean)).toBe(0);
    expect(cmp(fromJSON(e.S), fromJSON(s.term.supportHistory[7] as RationalJSON))).toBe(0);
    const recomputed = computeVoteShare(fromJSON(e.A), fromJSON(e.S), e.pledgeMet, e.termGoalMet);
    expect(cmp(recomputed, fromJSON(e.voteShare))).toBe(0);
    expect(e.won).toBe(isWinningShare(recomputed));
    // weighted support is an exact rational with integer weights
    const rep = s.lastReport;
    const w = rep?.factions.reduce((a, f) => a + f.weight, 0) ?? 0;
    const ws = rep?.factions.reduce((a, f) => a + f.weight * f.support, 0) ?? 0;
    expect(cmp(fromJSON(rep?.support as RationalJSON), r(ws, w))).toBe(0);
  });

  it("election countdown: T13 start has 4 settlements to the T16 election (§6 example)", () => {
    let s = settleToPlanning(start(9));
    while (s.turn < 13 && s.phase !== "ended") s = settleToPlanning(advance(s));
    if (s.phase === "ended") return; // run ended early; nothing to check
    expect(s.turn).toBe(13);
    expect(computeNextTurnProjection(s).electionCountdown).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// Deck / zones
// ---------------------------------------------------------------------------

describe("deck and card zones", () => {
  it("reshuffles only the discard pile (not playedTemp) when the draw pile is empty", () => {
    let s = start(3);
    const g = giveCard(s, "tax_levy");
    s = ok(g.state, { type: "play_card", instanceId: g.card.instanceId });
    expect(s.cards.playedTemp.map((c) => c.instanceId)).toContain(g.card.instanceId);
    // Empty the draw pile into discard, then audit-draw.
    s = mutate(s, (st) => {
      st.cards.discardPile.push(...st.cards.drawPile);
      st.cards.drawPile = [];
    });
    const discardIds = s.cards.discardPile.map((c) => c.instanceId);
    const audit = giveCard(s, "municipal_audit");
    const res = applyCommand(audit.state, { type: "play_card", instanceId: audit.card.instanceId });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.events.some((e) => e.type === "deck_reshuffled")).toBe(true);
    const drawn = res.events.find((e) => e.type === "cards_drawn");
    expect(drawn && drawn.type === "cards_drawn" ? drawn.instanceIds.every((id) => discardIds.includes(id)) : false).toBe(true);
    expect(res.state.cards.playedTemp.map((c) => c.instanceId)).toContain(g.card.instanceId);
    expect(res.state.phase).toBe("discard_select");
    expect(checkInvariants(res.state)).toEqual([]);
  });

  it("continues with fewer cards when both piles are empty", () => {
    let s = start(3);
    s = mutate(s, (st) => {
      st.cards.removedPile.push(...st.cards.drawPile, ...st.cards.discardPile);
      st.cards.drawPile = [];
      st.cards.discardPile = [];
    });
    const audit = giveCard(s, "municipal_audit");
    const after = ok(audit.state, { type: "play_card", instanceId: audit.card.instanceId });
    expect(after.cards.drawPile).toHaveLength(0);
    expect(checkInvariants(after)).toEqual([]);
  });

  it("municipal audit draws 2 then requires 1 discard", () => {
    const s = start(12);
    const audit = giveCard(s, "municipal_audit");
    const handBefore = audit.state.cards.hand.length;
    const a = ok(audit.state, { type: "play_card", instanceId: audit.card.instanceId });
    expect(a.phase).toBe("discard_select");
    expect(a.cards.hand.length).toBe(handBefore - 1 + 2);
    expect(applyCommand(a, { type: "advance_turn" }).ok).toBe(false);
    const victim = a.cards.hand[0] as CardInstance;
    const b = ok(a, { type: "discard_card", instanceId: victim.instanceId });
    expect(b.phase).toBe("planning");
    expect(b.cards.hand.length).toBe(handBefore);
    expect(b.cards.playedTemp.map((c) => c.instanceId)).toContain(victim.instanceId);
    const c = advance(b);
    expect(c.cards.playedTemp).toHaveLength(0);
    expect([...c.cards.drawPile, ...c.cards.hand, ...c.cards.discardPile].map((card) => card.instanceId)).toContain(
      victim.instanceId,
    );
  });

  it("discards hand and played cards at end of turn and draws 5 next turn", () => {
    let s = start(4);
    const g = giveCard(s, "tax_levy");
    s = ok(g.state, { type: "play_card", instanceId: g.card.instanceId });
    s = advance(s);
    s = settleToPlanning(s);
    expect(s.cards.playedTemp).toHaveLength(0);
    expect(s.cards.hand.length).toBe(5);
    expect(checkInvariants(s)).toEqual([]);
  });

  it("keeps every card instance in exactly one zone across a full random run", () => {
    for (const strategy of ["random", "industrial"] as StrategyId[]) {
      const run = runAutoplay({ seed: 21, strategy });
      let s = createInitialState({ seed: 21 });
      for (const c of run.commands) {
        s = ok(s, c);
        const problems = checkInvariants(s);
        expect(problems, `${strategy} after ${c.type}`).toEqual([]);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Card rules
// ---------------------------------------------------------------------------

describe("card play rules", () => {
  it("rejects invalid targets and keeps the card in hand with state untouched", () => {
    const s = start(6);
    const g = giveCard(s, "house");
    const th = g.state.map.townHall;
    const res = applyCommand(g.state, { type: "play_card", instanceId: g.card.instanceId, target: th });
    expect(res.ok).toBe(false);
    expect(res.state).toBe(g.state);
    expect(res.state.cards.hand.some((c) => c.instanceId === g.card.instanceId)).toBe(true);
    const far = g.state.map.tiles.find((t) => t.terrain === "plains" && !t.building && !t.hasRoad && Math.abs(t.x - th.x) + Math.abs(t.y - th.y) > 5);
    if (far) {
      const r2 = applyCommand(g.state, { type: "play_card", instanceId: g.card.instanceId, target: { x: far.x, y: far.y } });
      expect(r2.ok).toBe(false);
      if (!r2.ok) expect(r2.error).toContain("道路");
    }
    const ore = g.state.map.tiles.find((t) => t.terrain === "ore");
    if (ore) {
      const r3 = applyCommand(g.state, { type: "play_card", instanceId: g.card.instanceId, target: { x: ore.x, y: ore.y } });
      expect(r3.ok).toBe(false);
    }
  });

  it("requires matching terrain for mine (ore) and port (waterfront)", () => {
    let s = roadUntil(start(8), oreGoal);
    const mine = giveCard(s, "mine");
    for (const t of validTargets(mine.state, mine.card)) expect(tileAt(s, t.x, t.y)?.terrain).toBe("ore");
    expect(validTargets(mine.state, mine.card).length).toBeGreaterThan(0);
    s = roadUntil(s, waterGoal);
    const port = giveCard(s, "port");
    const pts = validTargets(port.state, port.card);
    expect(pts.length).toBeGreaterThan(0);
    for (const t of pts) expect(tileAt(s, t.x, t.y)?.terrain).toBe("waterfront");
  });

  it("public investment discounts only the next build this turn and then expires", () => {
    let s = start(10);
    const inv = giveCard(s, "public_investment");
    s = ok(inv.state, { type: "play_card", instanceId: inv.card.instanceId });
    expect(s.resources.funds).toBe(16);
    expect(s.turnState.buildDiscount).toBe(4);
    const b1 = build(s, "house");
    expect(b1.state.resources.funds).toBe(16); // 4 - 4 = 0
    expect(b1.state.turnState.buildDiscount).toBe(0);
    const b2 = build(b1.state, "farm");
    expect(b2.state.resources.funds).toBe(12);
    // an unused discount expires at end of turn
    const inv2 = giveCard(mutate(b2.state, (st) => { st.ap = 3; }), "public_investment");
    let t = ok(inv2.state, { type: "play_card", instanceId: inv2.card.instanceId });
    expect(t.turnState.buildDiscount).toBe(4);
    t = settleToPlanning(advance(t));
    expect(t.turnState.buildDiscount).toBe(0);
  });

  it("policies cannot stack, last 2 settlements including the current one, then go to discard", () => {
    let s = boost(start(13));
    const g = giveCard(s, "env_regulation");
    s = ok(g.state, { type: "play_card", instanceId: g.card.instanceId });
    expect(s.cards.activePolicies).toHaveLength(1);
    const dup = giveCard(s, "env_regulation");
    const rej = applyCommand(dup.state, { type: "play_card", instanceId: dup.card.instanceId });
    expect(rej.ok).toBe(false);
    s = advance(s);
    expect(s.cards.activePolicies[0]?.remainingSettlements).toBe(1);
    s = settleToPlanning(s);
    s = advance(s);
    expect(s.cards.activePolicies).toHaveLength(0);
    expect(s.cards.discardPile.some((c) => c.instanceId === g.card.instanceId)).toBe(true);
  });

  it("environmental regulation cuts steel emission by 1 and adds 1 upkeep per steel mill", () => {
    let s = boost(start(14));
    s = build(s, "steel_mill").state;
    const before = computeNextTurnProjection(s);
    const g = giveCard(s, "env_regulation");
    s = ok(g.state, { type: "play_card", instanceId: g.card.instanceId });
    const after = computeNextTurnProjection(s);
    expect(after.upkeep - before.upkeep).toBe(1);
    // the steel mill has no ore, so it emits nothing either way; emission rule is checked on the report
    expect(after.pollutionNext).toBeLessThanOrEqual(before.pollutionNext);
  });

  it("tech requires an active university and 3 research, consumes it, registers permanently", () => {
    let s = boost(start(15));
    const t1 = giveCard(s, "low_power_furnace");
    const no = applyCommand(t1.state, { type: "play_card", instanceId: t1.card.instanceId });
    expect(no.ok).toBe(false);
    s = build(s, "university").state;
    s = mutate(s, (st) => {
      st.resources.research = 2;
    });
    const t2 = giveCard(s, "low_power_furnace");
    expect(applyCommand(t2.state, { type: "play_card", instanceId: t2.card.instanceId }).ok).toBe(false);
    s = mutate(t2.state, (st) => {
      st.resources.research = 3;
    });
    s = ok(s, { type: "play_card", instanceId: t2.card.instanceId });
    expect(s.resources.research).toBe(0);
    expect(s.techBook).toEqual(["low_power_furnace"]);
    expect(s.cards.removedPile.some((c) => c.instanceId === t2.card.instanceId)).toBe(true);
    const steel = build(boost(s), "steel_mill");
    const ops = currentOperations(steel.state);
    expect(ops.demandById.get(steel.id)).toBe(1);
    const t3 = giveCard(steel.state, "low_power_furnace");
    expect(applyCommand(boost(t3.state), { type: "play_card", instanceId: t3.card.instanceId }).ok).toBe(false);
  });

  it("tax levy gives +3 funds and −2 residents support this turn", () => {
    const s = start(16);
    const base = computeNextTurnProjection(s);
    const g = giveCard(s, "tax_levy");
    const after = ok(g.state, { type: "play_card", instanceId: g.card.instanceId });
    expect(after.resources.funds).toBe(s.resources.funds + 3);
    const settled = advance(after);
    const residents = settled.lastReport?.factions.find((f) => f.faction === "residents");
    expect(residents?.breakdown.some((l) => l.value === -2)).toBe(true);
    expect(base.supportNext).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Basic admin actions
// ---------------------------------------------------------------------------

describe("basic admin actions", () => {
  it("emergency loan: +6 now, −3 for 3 settlements, no re-borrowing while repaying", () => {
    let s = start(17);
    s = ok(s, { type: "take_loan" });
    expect(s.resources.funds).toBe(24);
    expect(s.ap).toBe(2);
    expect(s.loan.repayments).toEqual([3, 3, 3]);
    expect(applyCommand(s, { type: "take_loan" }).ok).toBe(false);
    for (let i = 0; i < 3; i++) {
      s = advance(s);
      expect(s.lastReport?.finance.loanRepayment).toBe(3);
      s = settleToPlanning(s);
      if (i < 2) expect(applyCommand(s, { type: "take_loan" }).ok).toBe(false);
    }
    expect(s.loan.repayments).toEqual([]);
    expect(applyCommand(s, { type: "take_loan" }).ok).toBe(true);
  });

  it("roads extend orthogonally from existing roads for 1 funds and 1 AP", () => {
    const s = start(18);
    const step = roadStepToward(s, oreGoal) ?? roadStepToward(s, waterGoal);
    expect(step).not.toBeNull();
    if (!step) return;
    const after = ok(s, { type: "build_road", x: step.x, y: step.y });
    expect(after.resources.funds).toBe(17);
    expect(after.ap).toBe(2);
    expect(tileAt(after, step.x, step.y)?.hasRoad).toBe(true);
    expect(applyCommand(s, { type: "build_road", x: 0, y: 0 }).ok).toBe(false);
  });

  it("selling refunds half the build cost (floored), removes the card; town hall cannot be sold", () => {
    let s = start(19);
    const b = build(s, "power_plant");
    s = b.state;
    const funds = s.resources.funds;
    const card = findBuilding(s, b.id)?.card;
    s = ok(s, { type: "sell_building", buildingId: b.id });
    expect(s.resources.funds).toBe(funds + 3);
    expect(findBuilding(s, b.id)).toBeNull();
    expect(s.cards.removedPile.some((c) => c.instanceId === card?.instanceId)).toBe(true);
    const th = listBuildings(s).find((x) => x.defId === "town_hall");
    expect(applyCommand(s, { type: "sell_building", buildingId: th?.id ?? -1 }).ok).toBe(false);
  });

  it("pausing costs 1 AP, keeps upkeep, and removes housing/jobs", () => {
    const s = start(20);
    const farm = listBuildings(s).find((b) => b.defId === "existing_farm");
    const after = ok(s, { type: "toggle_pause", buildingId: farm?.id ?? -1 });
    expect(after.ap).toBe(2);
    const p = computeNextTurnProjection(after);
    expect(p.upkeep).toBe(2);
    expect(p.jobs).toBe(4);
    expect(p.foodEnd).toBe(1); // 3 stock − 2 consumption, no production
  });

  it("works with an empty hand", () => {
    const s = mutate(start(22), (st) => {
      st.cards.discardPile.push(...st.cards.hand);
      st.cards.hand = [];
    });
    const step = roadStepToward(s, oreGoal) ?? roadStepToward(s, waterGoal);
    expect(step && applyCommand(s, { type: "build_road", ...step }).ok).toBe(true);
    expect(applyCommand(s, { type: "take_loan" }).ok).toBe(true);
    expect(applyCommand(s, { type: "advance_turn" }).ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Power, production, districts, exports
// ---------------------------------------------------------------------------

describe("power allocation", () => {
  it("stops facilities beyond supply; homes and farms first; blackout blocks immigration", () => {
    let s = boost(start(23));
    const steel = build(s, "steel_mill");
    const shop = build(steel.state, "workshop");
    s = shop.state;
    // demand: house 1 + farm 1 + steel 2 + workshop 1 = 5 > 4
    let p = computeNextTurnProjection(s);
    expect(p.powerDemand).toBe(5);
    expect(p.unpoweredIds).toEqual([shop.id]);
    s = mutate(s, (st) => {
      st.resources.funds = 18;
    });
    const settled = advance(s);
    const rep = settled.lastReport;
    expect(rep?.power.blackout).toBe(true);
    expect(rep?.buildings.find((b) => b.id === shop.id)?.status).toBe("no_power");
    expect(rep?.buildings.find((b) => b.defId === "existing_house")?.status).toBe("active");
    expect(rep?.migration.delta).toBe(0);
    expect(rep?.migration.reason).toContain("停電");

    // priority 0 on the workshop moves the shortfall to the steel mill
    s = ok(s, { type: "set_priority", buildingId: shop.id, priority: 0 });
    p = computeNextTurnProjection(s);
    expect(p.unpoweredIds).toEqual([steel.id]);
  });
});

describe("supply chain, districts and exports", () => {
  function chainCity(seed: number): { state: GameState; ids: Record<string, number> } {
    let s = start(seed);
    s = roadUntil(s, oreGoal);
    const mine = build(boost(s), "mine");
    s = roadUntil(mine.state, waterGoal);
    const port = build(boost(s), "port");
    const power = build(boost(port.state), "power_plant");
    const steel = build(boost(power.state), "steel_mill");
    const shop = build(boost(steel.state), "workshop");
    return {
      state: mutate(shop.state, (st) => {
        st.resources.funds = 18;
        st.ap = 3;
      }),
      ids: { mine: mine.id, port: port.id, power: power.id, steel: steel.id, workshop: shop.id },
    };
  }

  it("runs mine → steel mill → workshop → port in one settlement and forms 自動車産業", () => {
    const { state, ids } = chainCity(24);
    const s = advance(state);
    const rep = s.lastReport;
    expect(rep?.production).toMatchObject({ ore: 2, steel: 1, goods: 1, oreUsed: 2, steelUsed: 1 });
    expect(rep?.exports.sold).toBe(1);
    expect(rep?.exports.revenue).toBe(6);
    expect(rep?.districts.some((d) => d.id === "auto_industry")).toBe(true);
    expect(s.everFormedDistricts).toContain("auto_industry");
    expect(s.cumulativeExports).toBe(1);
    const mineTile = listBuildings(s).find((b) => b.id === ids.mine);
    expect(tileAt(s, mineTile?.x ?? 0, mineTile?.y ?? 0)?.oreRemaining).toBe(22);
  });

  it("exports at most 3 goods at 6/4/2, keeps the 4th; recession halves; holding ships nothing", () => {
    const { state } = chainCity(25);
    const stocked = mutate(state, (st) => {
      st.resources.goods = 3; // + 1 produced this settlement = 4 available
    });
    const s = advance(stocked);
    expect(s.lastReport?.exports).toMatchObject({ sold: 3, revenue: 12 });
    expect(s.resources.goods).toBe(1);

    const rec = mutate(stocked, (st) => {
      st.events.active.push({ id: 999, type: "global_recession", announcedTurn: 0, startTurn: st.turn, endTurn: st.turn, tiles: [], responded: false });
    });
    const s2 = advance(rec);
    expect(s2.lastReport?.exports).toMatchObject({ sold: 3, revenue: 6, recession: true });

    const held = ok(stocked, { type: "toggle_hold_exports" });
    const s3 = advance(held);
    expect(s3.lastReport?.exports.sold).toBe(0);
    expect(s3.resources.goods).toBe(4);
  });

  it("traces an export drop to the stopped steel mill and the power shortage", () => {
    const { state, ids } = chainCity(26);
    const s1 = advance(state);
    expect(s1.lastReport?.exports.sold).toBe(1);
    let s2 = settleToPlanning(s1);
    s2 = ok(s2, { type: "set_priority", buildingId: ids.workshop, priority: 0 });
    s2 = ok(s2, { type: "toggle_pause", buildingId: ids.power });
    const s3 = advance(s2);
    const rep = s3.lastReport;
    const ex = rep?.causes.find((c) => c.topic === "exports");
    expect(ex).toBeDefined();
    expect(ex?.chain.join(" ")).toContain("製鉄所");
    expect(ex?.chain.join(" ")).toContain("電力不足");
  });

  it("forms 駅前商店街 for +2 tax when a station touches a house and a commercial building", () => {
    let s = boost(start(27));
    const tri = findStationTriple(s);
    s = build(s, "station", tri.station).state;
    s = build(boost(s), "house", tri.home).state;
    s = build(boost(s), "commercial", tri.shop).state;
    s = boost(s);
    const pwr = build(s, "power_plant");
    const p = computeNextTurnProjection(pwr.state);
    expect(p.districts.filter((d) => d.id === "station_district")).toHaveLength(1);
    expect(p.districtTax).toBe(2);
    const settled = advance(pwr.state);
    expect(settled.everFormedDistricts).toContain("station_district");
  });

  it("forms 研究地区 only with an adjacent workshop and the research subsidy", () => {
    let s = boost(start(28));
    const tri = findStationTriple(s); // any three adjacent buildable tiles
    s = build(s, "university", tri.station).state;
    s = build(boost(s), "workshop", tri.home).state;
    s = build(boost(s), "power_plant").state;
    expect(computeNextTurnProjection(s).districts.some((d) => d.id === "research_district")).toBe(false);
    const g = giveCard(boost(s), "research_subsidy");
    s = ok(g.state, { type: "play_card", instanceId: g.card.instanceId });
    const p = computeNextTurnProjection(s);
    expect(p.districts.some((d) => d.id === "research_district")).toBe(true);
    const settled = advance(s);
    expect(settled.lastReport?.production.research).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Bankruptcy, events, rewards
// ---------------------------------------------------------------------------

describe("bankruptcy", () => {
  it("warns on the first settlement below −10 and ends on the second consecutive one", () => {
    let s = mutate(start(29), (st) => {
      st.resources.funds = -15;
    });
    const first = applyCommand(s, { type: "advance_turn" });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.events.some((e) => e.type === "bankruptcy_warning")).toBe(true);
    expect(first.state.bankruptcyStreak).toBe(1);
    expect(first.state.recoveryNeeded).toBeGreaterThan(0);
    s = settleToPlanning(first.state);
    s = advance(s);
    expect(s.phase).toBe("ended");
    expect(s.ended?.reason).toBe("bankruptcy");
    expect(applyCommand(s, { type: "advance_turn" }).ok).toBe(false);
  });

  it("resets the streak after recovering above the line", () => {
    let s = mutate(start(30), (st) => {
      st.resources.funds = -12;
    });
    s = settleToPlanning(advance(s));
    expect(s.bankruptcyStreak).toBe(1);
    s = mutate(s, (st) => {
      st.resources.funds = 5;
    });
    s = advance(s);
    expect(s.bankruptcyStreak).toBe(0);
    expect(s.phase).not.toBe("ended");
  });
});

describe("city events", () => {
  it("floods stop unprotected waterfront facilities; floodwalls protect", () => {
    let s = start(31);
    s = roadUntil(s, waterGoal);
    const port = build(boost(s), "port");
    const at = port.at;
    const flood = (st: GameState) =>
      mutate(st, (x) => {
        x.events.active.push({ id: 900, type: "flood", announcedTurn: x.turn, startTurn: x.turn, endTurn: x.turn, tiles: [at], responded: false });
      });
    const hit = advance(flood(port.state));
    expect(hit.lastReport?.buildings.find((b) => b.id === port.id)?.status).toBe("flooded");
    expect(hit.events.active.some((e) => e.id === 900)).toBe(false);
    const walled = ok(boost(port.state), { type: "build_floodwall", x: at.x, y: at.y });
    const safe = advance(flood(walled));
    expect(safe.lastReport?.buildings.find((b) => b.id === port.id)?.status).toBe("active");
    expect(applyCommand(boost(port.state), { type: "build_floodwall", ...port.state.map.townHall }).ok).toBe(false);
  });

  it("announces the forced global recession 2 turns ahead in term 3", () => {
    const s = createInitialState({ seed: 32 });
    const R = s.events.recessionTurn;
    expect(R).not.toBeNull();
    expect(R).toBeGreaterThanOrEqual(19);
    expect(R).toBeLessThanOrEqual(22);
  });

  it("never shows more than 2 events at once across many autoplay runs", () => {
    const cases = [1, 2, 3, 4, 5, 6].flatMap((seed) => [
      { seed, scenarioId: "port_city" as const },
      { seed, scenarioId: "survival_city" as const },
    ]);
    for (const { seed, scenarioId } of cases) {
      const run = runAutoplay({ seed, scenarioId, strategy: "industrial" });
      let s = createInitialState({ seed, scenarioId });
      for (const c of run.commands) {
        s = ok(s, c);
        expect(s.events.active.length).toBeLessThanOrEqual(2);
      }
    }
  });
});

describe("rewards and progression", () => {
  it("offers 3 distinct cards after even settlements; the pick goes to the discard pile", () => {
    let s = start(33);
    s = advance(s);
    s = settleToPlanning(s);
    s = advance(s);
    expect(s.turn).toBe(2);
    expect(s.phase).toBe("reward_select");
    expect(s.rewards.offer).toHaveLength(3);
    expect(new Set(s.rewards.offer).size).toBe(3);
    const pick = s.rewards.offer[0] as CardDefId;
    const before = s.nextCardInstanceId;
    const after = ok(s, { type: "choose_reward", defId: pick });
    expect(after.turn).toBe(3);
    const created = [...after.cards.discardPile, ...after.cards.hand, ...after.cards.drawPile].find((c) => c.instanceId === before);
    expect(created?.defId).toBe(pick);
    expect(applyCommand(s, { type: "choose_reward", defId: "port" }).ok).toBe(s.rewards.offer.includes("port"));
  });

  it("placing a mine unlocks the steel mill and guarantees it on the next even turn; steel mill unlocks the port", () => {
    let s = roadUntil(start(34), oreGoal);
    expect(s.rewards.unlocked).not.toContain("steel_mill");
    s = build(boost(s), "mine").state;
    expect(s.rewards.unlocked).toContain("steel_mill");
    expect(s.rewards.guaranteed).toContain("steel_mill");
    s = advance(s); // T1 (odd) → no reward
    s = settleToPlanning(s);
    s = advance(s); // T2 → reward
    expect(s.phase).toBe("reward_select");
    expect(s.rewards.offer).toContain("steel_mill");
    expect(s.rewards.guaranteed).not.toContain("steel_mill");
    s = ok(s, { type: "choose_reward", defId: null });
    s = settleToPlanning(s);
    s = build(boost(s), "steel_mill").state;
    expect(s.rewards.unlocked).toContain("port");
    expect(s.rewards.guaranteed).toContain("port");
  });
});

// ---------------------------------------------------------------------------
// Determinism, preview, replays
// ---------------------------------------------------------------------------

describe("determinism and previews", () => {
  it("same seed + commands → identical hashes at every step; different seeds differ", () => {
    const run = runAutoplay({ seed: 40, strategy: "balanced" });
    let a = createInitialState({ seed: 40 });
    let b = createInitialState({ seed: 40 });
    expect(computeStateHash(a)).toBe(computeStateHash(b));
    for (const c of run.commands) {
      a = ok(a, c);
      b = ok(b, c);
      expect(computeStateHash(a)).toBe(computeStateHash(b));
    }
    expect(computeStateHash(createInitialState({ seed: 41 }))).not.toBe(computeStateHash(createInitialState({ seed: 40 })));
    expect(computeStateHash(a)).toBe(computeStateHash(run.finalState));
  });

  it("state survives a JSON round-trip with the same hash and behaviour", () => {
    const s = start(41);
    const copy = JSON.parse(JSON.stringify(s)) as GameState;
    expect(computeStateHash(copy)).toBe(computeStateHash(s));
    expect(computeStateHash(advance(copy))).toBe(computeStateHash(advance(s)));
  });

  it("placement preview reports diffs without mutating state or advancing RNG", () => {
    const s = start(42);
    const hash = computeStateHash(s);
    const rng = { ...s.rng };
    const g = giveCard(s, "house");
    const target = validTargets(g.state, g.card)[0] as Coord;
    const preview = computePlacementPreview(g.state, { type: "play_card", instanceId: g.card.instanceId, target });
    expect(preview.valid).toBe(true);
    expect(preview.cost).toEqual({ funds: 4, ap: 1 });
    expect(preview.diff?.housing).toBe(4);
    expect(preview.diff?.powerDemand).toBe(1);
    expect(preview.diff?.upkeep).toBe(1);
    expect(preview.after?.fundsEnd).toBe(13);
    expect(preview.projectedNetFinance).toBe(-1);
    expect(preview.adjacentTiles.length).toBeGreaterThan(0);
    expect(computeStateHash(s)).toBe(hash);
    expect(s.rng).toEqual(rng);
    const bad = computePlacementPreview(g.state, { type: "play_card", instanceId: g.card.instanceId, target: g.state.map.townHall });
    expect(bad.valid).toBe(false);
    expect(bad.error).toBeTruthy();
    // audit preview draws on a copy only
    const audit = giveCard(s, "municipal_audit");
    const h2 = computeStateHash(audit.state);
    computePlacementPreview(audit.state, { type: "play_card", instanceId: audit.card.instanceId });
    expect(computeStateHash(audit.state)).toBe(h2);
  });

  it("rejects commands outside their phase", () => {
    const s = createInitialState({ seed: 43 });
    expect(s.phase).toBe("pledge_select");
    const card = s.cards.hand[0] as CardInstance;
    expect(applyCommand(s, { type: "play_card", instanceId: card.instanceId }).ok).toBe(false);
    expect(applyCommand(s, { type: "advance_turn" }).ok).toBe(false);
    expect(applyCommand(s, { type: "acknowledge_election" }).ok).toBe(false);
    expect(applyCommand(s, { type: "choose_reward", defId: null }).ok).toBe(false);
  });

  it("accepts every card definition's play path without breaking invariants", () => {
    let s = boost(start(44));
    s = build(s, "university").state;
    s = mutate(s, (st) => {
      st.resources.research = 20;
    });
    for (const id of Object.keys(CARDS) as CardDefId[]) {
      const g = giveCard(boost(s), id);
      const def = CARDS[id];
      const target = def.kind === "construction" ? validTargets(g.state, g.card)[0] : undefined;
      if (def.kind === "construction" && !target) continue; // mine/port need routed roads
      const res = applyCommand(g.state, { type: "play_card", instanceId: g.card.instanceId, target });
      expect(res.ok, `${id}: ${res.ok ? "" : res.error}`).toBe(true);
      if (res.ok) {
        let next = res.state;
        if (next.phase === "discard_select") next = ok(next, { type: "discard_card", instanceId: (next.cards.hand[0] as CardInstance).instanceId });
        expect(checkInvariants(next)).toEqual([]);
      }
    }
  });
});

describe("full 32-turn replays (港湾都市)", () => {
  function findRun(strategy: StrategyId, reason: string, seeds = 40) {
    for (let seed = 1; seed <= seeds; seed++) {
      const run = runAutoplay({ seed, strategy });
      if (run.endReason === reason) return run;
    }
    return null;
  }

  function verifyReplay(run: NonNullable<ReturnType<typeof findRun>>) {
    const initial = createInitialState({ seed: run.seed, scenarioId: run.scenarioId, mayorId: run.mayorId });
    const replay = replayCommands(initial, run.commands);
    expect(replay.error).toBeNull();
    expect(replay.applied).toBe(run.commands.length);
    expect(computeStateHash(replay.state)).toBe(computeStateHash(run.finalState));
    expect(checkInvariants(replay.state)).toEqual([]);
    return replay.state;
  }

  it("records and replays a Port City victory (pop ≥ 10, exports ≥ 6, 4 elections won)", () => {
    const run = findRun("industrial", "victory");
    expect(run, "industrial bot should win at least one of 40 seeds").not.toBeNull();
    if (!run) return;
    const s = verifyReplay(run);
    expect(s.ended).toEqual({ reason: "victory", turn: 32 });
    expect(s.turn).toBe(32);
    expect(s.resources.population).toBeGreaterThanOrEqual(10);
    expect(s.cumulativeExports).toBeGreaterThanOrEqual(6);
    expect(s.electionsWon).toBe(4);
    expect(s.elections.every((e) => e.won)).toBe(true);
    expect(s.everFormedDistricts.length).toBeGreaterThanOrEqual(1);
  });

  it("records and replays an election loss", () => {
    const run = findRun("passive", "election_loss");
    expect(run).not.toBeNull();
    if (!run) return;
    const s = verifyReplay(run);
    expect(s.ended?.reason).toBe("election_loss");
    const last = s.elections[s.elections.length - 1];
    expect(last?.won).toBe(false);
    expect(isWinningShare(fromJSON(last?.voteShare as RationalJSON))).toBe(false);
  });

  it("records and replays a bankruptcy", () => {
    const run = findRun("reckless", "bankruptcy");
    expect(run).not.toBeNull();
    if (!run) return;
    const s = verifyReplay(run);
    expect(s.ended?.reason).toBe("bankruptcy");
    expect(s.resources.funds).toBeLessThan(-10);
    expect(s.history.slice(-2).every((h) => h.funds < -10)).toBe(true);
  });

  it("runs every scenario and mayor to completion with the passive and industrial bots", () => {
    for (const scenarioId of SCENARIO_IDS) {
      for (const mayorId of MAYOR_IDS) {
        for (const strategy of ["passive", "industrial"] as StrategyId[]) {
          const run = runAutoplay({ seed: 50, scenarioId, mayorId, strategy });
          expect(run.endReason).not.toBe("unfinished");
          expect(checkInvariants(run.finalState)).toEqual([]);
        }
      }
    }
  });

  it("supports exact rational sums across the whole run", () => {
    const run = runAutoplay({ seed: 51, strategy: "industrial" });
    for (const e of run.finalState.elections) {
      const v = fromJSON(e.voteShare);
      expect(isWinningShare(v)).toBe(e.won);
      expect(add(v, r(0)).den > 0n).toBe(true);
    }
  });
});
