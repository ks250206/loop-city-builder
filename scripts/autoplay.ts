/**
 * Headless autoplay balance runner (docs §7 自動プレイの比較方法).
 *
 *   pnpm autoplay -- --seeds 20
 *   pnpm autoplay -- --seeds 200 --strategies industrial,science --scenario port_city --mayor developer
 *   pnpm autoplay -- --seeds 20 --json > out.json
 *
 * Runs each strategy on the same fixed seed set (seed = base + i) and prints
 * win rate (95% Wilson), election dropout per term, bankruptcy and deadlock
 * rates, T8/16/24/32 medians (with survivors), and card adoption.
 */
import { CARDS, CONTENT_VERSION, MAYOR_IDS, RULES_VERSION, SCENARIO_IDS } from "../src/engine/content.ts";
import { computeStateHash } from "../src/engine/queries.ts";
import { runAutoplay, STRATEGY_IDS } from "../src/engine/bots.ts";
import type { AutoplayResult, StrategyId, TurnMetrics } from "../src/engine/bots.ts";
import type { CardDefId, MayorId, ScenarioId } from "../src/engine/types.ts";

declare const process: { argv: string[]; exitCode?: number };

interface Options {
  seeds: number;
  base: number;
  strategies: StrategyId[];
  scenario: ScenarioId;
  mayor: MayorId;
  json: boolean;
  verbose: boolean;
}

function parseArgs(argv: string[]): Options {
  const opts: Options = {
    seeds: 20,
    base: 1,
    strategies: STRATEGY_IDS.slice(),
    scenario: "port_city",
    mayor: "developer",
    json: false,
    verbose: false,
  };
  const args = argv.filter((a) => a !== "--");
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const next = () => args[++i] ?? "";
    if (a === "--seeds") opts.seeds = Math.max(1, Number.parseInt(next(), 10) || 20);
    else if (a === "--base") opts.base = Number.parseInt(next(), 10) || 1;
    else if (a === "--strategies") {
      const requested = next().split(",").filter(Boolean);
      if (requested.length === 0) throw new Error(`empty --strategies (expected one of: ${STRATEGY_IDS.join(", ")})`);
      for (const s of requested) {
        if (!STRATEGY_IDS.includes(s as StrategyId)) {
          throw new Error(`unknown strategy ${s} (${STRATEGY_IDS.join(", ")})`);
        }
      }
      opts.strategies = requested as StrategyId[];
    }
    else if (a === "--scenario") {
      const s = next() as ScenarioId;
      if (!SCENARIO_IDS.includes(s)) throw new Error(`unknown scenario ${s} (${SCENARIO_IDS.join(", ")})`);
      opts.scenario = s;
    } else if (a === "--mayor") {
      const m = next() as MayorId;
      if (!MAYOR_IDS.includes(m)) throw new Error(`unknown mayor ${m} (${MAYOR_IDS.join(", ")})`);
      opts.mayor = m;
    } else if (a === "--json") opts.json = true;
    else if (a === "--verbose") opts.verbose = true;
  }
  return opts;
}

function wilson(successes: number, n: number, z = 1.96): [number, number] {
  if (n === 0) return [0, 0];
  const p = successes / n;
  const denom = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (centre - margin) / denom), Math.min(1, (centre + margin) / denom)];
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return Number.NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return a + (b - a) * (pos - lo);
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const fmt = (v: number) => (Number.isNaN(v) ? "—" : Number.isInteger(v) ? String(v) : v.toFixed(1));

interface Summary {
  strategy: StrategyId;
  runs: number;
  wins: number;
  winRate: number;
  winCI: [number, number];
  endReasons: Record<string, number>;
  elections: { turn: number; reached: number; lost: number; dropout: number }[];
  bankruptcies: number;
  bankruptcyRate: number;
  warningRuns: number;
  recoveredRuns: number;
  deadlockRate: number;
  checkpoints: Record<number, { survivors: number; median: Partial<Record<keyof TurnMetrics, number>>; iqr: Partial<Record<keyof TurnMetrics, [number, number]>> }>;
  medianEndTurn: number;
}

function summarize(strategy: StrategyId, results: AutoplayResult[]): Summary {
  const runs = results.length;
  const wins = results.filter((r) => r.endReason === "victory").length;
  const endReasons: Record<string, number> = {};
  for (const r of results) endReasons[r.endReason] = (endReasons[r.endReason] ?? 0) + 1;
  const elections = [8, 16, 24, 32].map((turn) => {
    const reached = results.filter((r) => r.electionsReached.includes(turn)).length;
    const lost = results.filter((r) => r.electionsLost.includes(turn)).length;
    return { turn, reached, lost, dropout: reached > 0 ? lost / reached : 0 };
  });
  const bankruptcies = results.filter((r) => r.endReason === "bankruptcy").length;
  const warningRuns = results.filter((r) => r.bankruptcyWarnings > 0).length;
  const recoveredRuns = results.filter((r) => r.recoveredFromWarning).length;
  const deadlock = results.reduce((a, r) => a + r.deadlockTurns, 0);
  const planning = results.reduce((a, r) => a + r.planningTurns, 0);
  const checkpoints: Summary["checkpoints"] = {};
  const keys: (keyof TurnMetrics)[] = ["funds", "netIncome", "research", "pollution", "support", "deckSize", "population"];
  for (const t of [8, 16, 24, 32]) {
    const pts = results.map((r) => r.checkpoints[t]).filter((x): x is TurnMetrics => !!x);
    const median: Partial<Record<keyof TurnMetrics, number>> = {};
    const iqr: Partial<Record<keyof TurnMetrics, [number, number]>> = {};
    for (const k of keys) {
      const vals = pts.map((p) => p[k]).sort((a, b) => a - b);
      median[k] = quantile(vals, 0.5);
      iqr[k] = [quantile(vals, 0.25), quantile(vals, 0.75)];
    }
    checkpoints[t] = { survivors: pts.length, median, iqr };
  }
  return {
    strategy,
    runs,
    wins,
    winRate: runs > 0 ? wins / runs : 0,
    winCI: wilson(wins, runs),
    endReasons,
    elections,
    bankruptcies,
    bankruptcyRate: runs > 0 ? bankruptcies / runs : 0,
    warningRuns,
    recoveredRuns,
    deadlockRate: planning > 0 ? deadlock / planning : 0,
    checkpoints,
    medianEndTurn: quantile(
      results.map((r) => r.endTurn).sort((a, b) => a - b),
      0.5,
    ),
  };
}

function cardTable(all: AutoplayResult[]): { id: CardDefId; offered: number; picked: number; held: number; played: number }[] {
  const ids = Object.keys(CARDS) as CardDefId[];
  return ids
    .map((id) => {
      let offered = 0;
      let picked = 0;
      let held = 0;
      let played = 0;
      for (const r of all) {
        offered += r.cardsOffered[id] ?? 0;
        picked += r.cardsPicked[id] ?? 0;
        held += r.cardsHeld[id] ?? 0;
        played += r.cardsPlayed[id] ?? 0;
      }
      return { id, offered, picked, held, played };
    })
    .filter((row) => row.offered + row.held > 0);
}

function main(): void {
  const opts = parseArgs(process.argv.slice(2));
  const seeds = Array.from({ length: opts.seeds }, (_, i) => opts.base + i);
  const started = performance.now();
  const byStrategy = new Map<StrategyId, AutoplayResult[]>();
  for (const strategy of opts.strategies) {
    const results: AutoplayResult[] = [];
    for (const seed of seeds) {
      results.push(runAutoplay({ seed, scenarioId: opts.scenario, mayorId: opts.mayor, strategy }));
    }
    byStrategy.set(strategy, results);
  }
  const elapsed = (performance.now() - started) / 1000;
  const summaries = opts.strategies.map((s) => summarize(s, byStrategy.get(s) ?? []));
  const all = [...byStrategy.values()].flat();

  // Seeds where strategies split between victory and defeat.
  let splitSeeds = 0;
  for (const seed of seeds) {
    const outcomes = opts.strategies.map((s) => byStrategy.get(s)?.find((r) => r.seed === seed)?.endReason === "victory");
    if (outcomes.some(Boolean) && outcomes.some((x) => !x)) splitSeeds++;
  }

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          version: { rules: RULES_VERSION, content: CONTENT_VERSION },
          options: opts,
          elapsedSeconds: elapsed,
          splitSeeds,
          summaries,
          cards: cardTable(all),
          runs: all.map((r) => ({
            seed: r.seed,
            scenarioId: r.scenarioId,
            mayorId: r.mayorId,
            strategy: r.strategy,
            endReason: r.endReason,
            endTurn: r.endTurn,
            electionsLost: r.electionsLost,
            finalHash: computeStateHash(r.finalState),
            commandCount: r.commands.length,
            commands: r.commands,
            history: r.finalState.history,
          })),
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(`Loop City autoplay — scenario=${opts.scenario} mayor=${opts.mayor} seeds=${seeds[0]}..${seeds[seeds.length - 1]} (${seeds.length})`);
  console.log(`elapsed ${elapsed.toFixed(1)}s, total runs ${all.length}\n`);

  console.log("strategy    | win rate (95% Wilson)    | bankrupt | warn→recovered | deadlock | median end T | end reasons");
  console.log("------------|--------------------------|----------|----------------|----------|--------------|------------");
  for (const s of summaries) {
    const reasons = Object.entries(s.endReasons)
      .map(([k, v]) => `${k}:${v}`)
      .join(" ");
    console.log(
      `${s.strategy.padEnd(11)} | ${`${pct(s.winRate)} [${pct(s.winCI[0])}–${pct(s.winCI[1])}]`.padEnd(24)} | ${pct(s.bankruptcyRate).padStart(8)} | ${`${s.warningRuns}→${s.recoveredRuns}`.padStart(14)} | ${pct(s.deadlockRate).padStart(8)} | ${fmt(s.medianEndTurn).padStart(12)} | ${reasons}`,
    );
  }

  console.log("\nElection dropout (lost / reached)");
  console.log("strategy    | T8              | T16             | T24             | T32");
  for (const s of summaries) {
    const cells = s.elections.map((e) => `${pct(e.dropout)} (${e.lost}/${e.reached})`.padEnd(15));
    console.log(`${s.strategy.padEnd(11)} | ${cells.join(" | ")}`);
  }

  console.log("\nCheckpoint medians [IQR] (survivors / runs)");
  for (const t of [8, 16, 24, 32]) {
    console.log(`\nT${t}`);
    console.log("strategy    | alive | funds          | net/turn      | pop          | research     | pollution    | support          | deck");
    for (const s of summaries) {
      const c = s.checkpoints[t];
      if (!c) continue;
      const cell = (k: keyof TurnMetrics, w: number) => {
        const m = c.median[k] ?? Number.NaN;
        const q = c.iqr[k] ?? [Number.NaN, Number.NaN];
        return `${fmt(m)} [${fmt(q[0])}–${fmt(q[1])}]`.padEnd(w);
      };
      console.log(
        `${s.strategy.padEnd(11)} | ${`${c.survivors}/${s.runs}`.padEnd(5)} | ${cell("funds", 14)} | ${cell("netIncome", 13)} | ${cell("population", 12)} | ${cell("research", 12)} | ${cell("pollution", 12)} | ${cell("support", 16)} | ${cell("deckSize", 10)}`,
      );
    }
  }

  console.log(`\nSeeds where strategies split win/loss: ${splitSeeds}/${seeds.length}`);

  const cards = cardTable(all);
  console.log("\nCard adoption (all strategies): picked/offered, played/held");
  for (const row of cards) {
    const pick = row.offered > 0 ? row.picked / row.offered : Number.NaN;
    const use = row.held > 0 ? row.played / row.held : Number.NaN;
    const flag = row.offered >= 100 && pick < 0.05 ? "  ⚠ low adoption" : "";
    console.log(
      `  ${row.id.padEnd(22)} pick ${`${row.picked}/${row.offered}`.padEnd(9)} ${Number.isNaN(pick) ? "   —  " : pct(pick).padStart(6)} | use ${`${row.played}/${row.held}`.padEnd(9)} ${Number.isNaN(use) ? "   —  " : pct(use).padStart(6)}${flag}`,
    );
  }

  if (opts.verbose) {
    console.log("\nPer-run outcomes");
    for (const r of all) {
      console.log(`  ${r.strategy.padEnd(11)} seed ${String(r.seed).padStart(4)} → ${r.endReason} @T${r.endTurn} lost=${r.electionsLost.join(",") || "-"}`);
    }
  }
}

main();
