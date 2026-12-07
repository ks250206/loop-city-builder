import { describe, expect, it } from "vitest";
import {
  applyCommand,
  CARDS,
  computeStateHash,
  createInitialState,
  normalizeSeed,
  PLEDGES,
  tileAt
} from "../index.ts";
import {
  clearActiveRun,
  createRunId,
  finishRunAtomically,
  loadActiveRun,
  loadLastResult,
  saveActiveRun
} from "../../storage/index.ts";
import { createRoot, flush } from "solid-js";
import { createGameController } from "../../state/gameStore.ts";
import type { GameCommand, GameState } from "../types.ts";

function startPlanning(seed = 1, scenarioId: "port_city" | "survival_city" = "port_city"): GameState {
  const s0 = createInitialState({ seed, scenarioId, mayorId: "developer" });
  const r = applyCommand(s0, { type: "choose_pledge", pledgeId: s0.term.pledgeOptions[0]! });
  if (!r.ok) throw new Error(r.error);
  return r.state;
}

describe("Astra xhigh review regressions", () => {
  it("allows playing zero-cost cards like tax_levy while in debt", () => {
    const s = startPlanning(1);
    const modified: GameState = structuredClone(s);
    modified.resources.funds = -5;
    modified.ap = 2;
    const taxCard =
      modified.cards.hand.find((c) => c.defId === "tax_levy") ??
      modified.cards.drawPile.find((c) => c.defId === "tax_levy");
    expect(taxCard).toBeDefined();
    if (!modified.cards.hand.includes(taxCard!)) {
      modified.cards.drawPile = modified.cards.drawPile.filter((c) => c.instanceId !== taxCard!.instanceId);
      modified.cards.hand.push(taxCard!);
    }

    const res = applyCommand(modified, { type: "play_card", instanceId: taxCard!.instanceId });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.state.resources.funds).toBe(-2);
    }
  });

  it("scores full_employment pledge against settlement opening population even after immigration", () => {
    let s = startPlanning(1);
    // T1: popStart=4, jobs=6 -> employed=4 (full employment), immigration -> popEnd=5
    const r1 = applyCommand(s, { type: "advance_turn" });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    s = r1.state;
    // T2: popStart=5, jobs=6 -> employed=5 (full employment), immigration -> popEnd=6
    const r2 = applyCommand(s, { type: "advance_turn" });
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    s = r2.state;

    expect(s.term.snapshots.length).toBe(2);
    expect(s.term.snapshots[0]!.populationStart).toBe(4);
    expect(s.term.snapshots[0]!.population).toBe(5);
    expect(s.term.snapshots[0]!.employed).toBe(4);
    expect(s.term.snapshots[1]!.populationStart).toBe(5);
    expect(s.term.snapshots[1]!.population).toBe(6);
    expect(s.term.snapshots[1]!.employed).toBe(5);

    const met = PLEDGES.full_employment.check({
      turn: s.turn,
      term: s.term.index,
      population: s.resources.population,
      funds: s.resources.funds,
      food: s.resources.food,
      pollution: s.resources.pollution,
      research: s.resources.research,
      cumulativeResearch: s.cumulativeResearch,
      cumulativeExports: s.cumulativeExports,
      electionsWon: s.electionsWon,
      everFormedDistricts: s.everFormedDistricts,
      techCount: s.techBook.length,
      activeCounts: {
        civic: 1,
        residential: 1,
        farm: 1,
        power: 1,
        park: 0,
        workshop: 0,
        mine: 0,
        steel_mill: 0,
        port: 0,
        university: 0,
        station: 0,
        commercial: 0
      },
      snapshots: s.term.snapshots,
      termStartPopulation: s.term.startPopulation,
      loansTaken: s.term.loansTaken
    });
    expect(met).toBe(true);
  });

  it("holds municipal audit discards in playedTemp so they cannot be redrawn same turn", () => {
    const s = startPlanning(1);
    const mod: GameState = structuredClone(s);
    const audit1 = { instanceId: 9001, defId: "municipal_audit" as const, upgraded: false };
    const audit2 = { instanceId: 9002, defId: "municipal_audit" as const, upgraded: false };
    const victim = { instanceId: 9003, defId: "park" as const, upgraded: false };
    mod.cards.hand = [audit1, audit2, victim];
    mod.cards.drawPile = [];
    mod.cards.discardPile = [];
    mod.cards.playedTemp = [];
    mod.ap = 3;

    const r1 = applyCommand(mod, { type: "play_card", instanceId: audit1.instanceId });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    const r2 = applyCommand(r1.state, { type: "discard_card", instanceId: victim.instanceId });
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.state.cards.discardPile.some((c) => c.instanceId === victim.instanceId)).toBe(false);
    expect(r2.state.cards.playedTemp.some((c) => c.instanceId === victim.instanceId)).toBe(true);

    // Second audit in same turn must NOT reshuffle or redraw victim
    const r3 = applyCommand(r2.state, { type: "play_card", instanceId: audit2.instanceId });
    expect(r3.ok).toBe(true);
    if (!r3.ok) return;
    expect(r3.state.cards.hand.some((c) => c.instanceId === victim.instanceId)).toBe(false);
  });

  it("rejects fractional coordinates in tileAt and commands", () => {
    const s = startPlanning(1);
    expect(tileAt(s, 4, 6.5)).toBeNull();
    const roadRes = applyCommand(s, { type: "build_road", x: 4.5, y: 6 });
    expect(roadRes.ok).toBe(false);
  });

  it("isolates emitted settlement event report from state.lastReport", () => {
    const s = startPlanning(1);
    const r = applyCommand(s, { type: "advance_turn" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ev = r.events.find((e) => e.type === "settlement");
    expect(ev).toBeDefined();
    if (ev && ev.type === "settlement") {
      const original = r.state.lastReport!.finance.fundsEnd;
      ev.report.finance.fundsEnd = -9999;
      expect(r.state.lastReport!.finance.fundsEnd).toBe(original);
    }
  });

  it("normalizes numeric string seeds identically to numbers", () => {
    expect(normalizeSeed("12345")).toBe(normalizeSeed(12345));
    expect(normalizeSeed("1136836824")).toBe(normalizeSeed(1136836824));
    expect(normalizeSeed("  42  ")).toBe(42);
    expect(normalizeSeed("harbor-alpha")).toBe(normalizeSeed("harbor-alpha"));
  });

  it("preserves both commands when two dispatches happen synchronously before Solid 2.0 flush", () => {
    createRoot((dispose) => {
      const ctrl = createGameController();
      void ctrl.startNewRun({ seed: 1, scenarioId: "port_city", mayorId: "developer" });
      flush();
      const s0 = ctrl.state()!;
      const okPledge = ctrl.dispatch({ type: "choose_pledge", pledgeId: s0.term.pledgeOptions[0]! });
      const okLoan = ctrl.dispatch({ type: "take_loan" });
      const okHold = ctrl.dispatch({ type: "toggle_hold_exports" });
      flush();

      expect(okPledge).toBe(true);
      expect(okLoan).toBe(true);
      expect(okHold).toBe(true);
      expect(ctrl.state()!.loan.repayments.length).toBe(3);
      expect(ctrl.state()!.holdExports).toBe(true);
      expect(ctrl.commandLog().length).toBe(3);
      dispose();
    });
  });

  it("rejects stale seq overwrites and atomically stores finished results", async () => {
    await clearActiveRun();
    const s0 = startPlanning(7);
    const runId = createRunId();
    const r1 = applyCommand(s0, { type: "take_loan" });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;

    const save1 = await saveActiveRun<GameState, GameCommand>({
      runId,
      state: r1.state,
      seq: r1.state.seq,
      stateHash: computeStateHash(r1.state),
      commandLog: [
        { seq: 1, command: { type: "choose_pledge", pledgeId: s0.term.pledge! } },
        { seq: 2, command: { type: "take_loan" } }
      ]
    });
    expect(save1.ok).toBe(true);

    // Stale write with wrong expectedPrevSeq must be rejected
    const stale = await saveActiveRun<GameState, GameCommand>({
      runId,
      state: s0,
      seq: s0.seq,
      expectedPrevSeq: 0,
      stateHash: computeStateHash(s0),
      commandLog: [{ seq: 1, command: { type: "choose_pledge", pledgeId: s0.term.pledge! } }]
    });
    expect(stale.ok).toBe(false);

    // Loading with integrity validator succeeds
    const loaded = await loadActiveRun<GameState, GameCommand>((st, rec) =>
      rec.seq !== st.seq ? "seq mismatch" : null
    );
    expect(loaded.status).toBe("ok");

    // Atomic finish stores result & clears active run
    const endedState: GameState = { ...structuredClone(r1.state), ended: { reason: "victory", turn: 32 } };
    await finishRunAtomically({
      runId,
      state: endedState,
      stateHash: computeStateHash(endedState),
      historyEntry: {
        id: "hist-1",
        finishedAt: Date.now(),
        seed: String(endedState.seed),
        scenarioId: endedState.scenarioId,
        mayorId: endedState.mayorId,
        outcome: "victory",
        finalTurn: 32,
        finalPopulation: endedState.resources.population,
        finalFunds: endedState.resources.funds,
        cumulativeExports: endedState.cumulativeExports,
        electionsWon: 4,
        rulesVersion: endedState.version.rules,
        contentVersion: endedState.version.content
      }
    });

    const afterActive = await loadActiveRun();
    expect(afterActive.status).toBe("empty");
    const lastRes = await loadLastResult<GameState>();
    expect(lastRes?.state.ended?.reason).toBe("victory");
    expect(CARDS.tax_levy.cost).toBe(0);
  });
});
