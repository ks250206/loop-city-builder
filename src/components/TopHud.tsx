import { Show } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { AP_PER_TURN, MAYORS, SCENARIOS, STORAGE_CAP } from "../engine/index";
import { formatTurnHalfYear, useGame } from "../state/gameStore";
import { AudioControls } from "./AudioControls";

function formatSigned(n: number): string {
  return n > 0 ? `+${n}` : `${n}`;
}

export function TopHud() {
  const game = useGame();
  const navigate = useNavigate();

  return (
    <Show when={game.state()}>
      {(s) => (
        <header class="border-b border-slate-800/90 bg-slate-950/95 px-3 py-2 backdrop-blur-md">
          <div class="mx-auto flex max-w-[1600px] flex-col gap-2">
            {/* Row 1: Turn, Scenario, Election countdown, Nav & Modals */}
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  class="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-semibold text-slate-200 hover:border-amber-400/60 hover:text-amber-200"
                  onClick={() => navigate("/")}
                >
                  ← ホーム
                </button>
                <span class="rounded-md bg-amber-500/15 px-2.5 py-1 text-xs font-bold tracking-wide text-amber-300 ring-1 ring-amber-400/30">
                  {formatTurnHalfYear(s().turn)}
                </span>
                <span class="rounded-md bg-slate-900 px-2 py-1 text-xs text-slate-300 ring-1 ring-slate-800">
                  {SCENARIOS[s().scenarioId].name} · {MAYORS[s().mayorId].name}
                </span>
                <Show when={game.projection()}>
                  {(proj) => (
                    <span
                      class={[
                        "rounded-md px-2 py-1 text-xs font-semibold ring-1",
                        proj().isElectionTurn
                          ? "bg-rose-500/20 text-rose-200 ring-rose-400/50"
                          : "bg-indigo-500/15 text-indigo-200 ring-indigo-400/30"
                      ]}
                    >
                      {proj().isElectionTurn
                        ? "🗳 今期決算で選挙！"
                        : `🗳 選挙まであと ${proj().electionCountdown} 決算`}
                    </span>
                  )}
                </Show>
                <Show when={s().bankruptcyStreak > 0}>
                  <span class="animate-pulse rounded-md bg-rose-600/30 px-2 py-1 text-xs font-bold text-rose-200 ring-1 ring-rose-400">
                    ⚠ 破綻警告: 回復必要額 {s().recoveryNeeded}
                  </span>
                </Show>
              </div>

              <div class="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  class="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-amber-400/50"
                  onClick={() => game.setShowParliamentModal(true)}
                >
                  🏛 議会・公約
                </button>
                <button
                  type="button"
                  class="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-amber-400/50 disabled:opacity-40"
                  disabled={!s().lastReport}
                  onClick={() => game.setShowSettlementModal(true)}
                >
                  📊 直近決算
                </button>
                <button
                  type="button"
                  class="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-amber-400/50"
                  onClick={() => game.setShowDeckModal(true)}
                >
                  🃏 山札 ({s().cards.drawPile.length}/{s().cards.discardPile.length})
                </button>
                <button
                  type="button"
                  class={[
                    "rounded-md border px-2.5 py-1 text-xs font-medium transition",
                    game.showAccessibleMap()
                      ? "border-teal-400 bg-teal-500/20 text-teal-100"
                      : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500"
                  ]}
                  onClick={() => game.setShowAccessibleMap(!game.showAccessibleMap())}
                >
                  ⊞ 座標一覧
                </button>
                <AudioControls />
              </div>
            </div>

            {/* Row 2: Core Metrics + Next-turn Projection */}
            <Show when={game.projection()}>
              {(proj) => (
                <div class="grid grid-cols-2 gap-1.5 sm:grid-cols-4 lg:grid-cols-8">
                  {/* Funds */}
                  <div
                    class={[
                      "rounded-lg border px-2.5 py-1.5",
                      proj().bankruptcyRisk
                        ? "border-rose-500/70 bg-rose-950/50"
                        : "border-slate-800 bg-slate-900/80"
                    ]}
                  >
                    <div class="flex items-baseline justify-between text-[11px] text-slate-400">
                      <span>資金</span>
                      <span
                        class={
                          proj().fundsDelta >= 0 ? "font-semibold text-emerald-400" : "font-semibold text-rose-400"
                        }
                      >
                        見込 {formatSigned(proj().fundsDelta)}
                      </span>
                    </div>
                    <div class="mt-0.5 flex items-baseline gap-1.5">
                      <span class="text-base font-bold tabular-nums text-amber-300">{s().resources.funds}</span>
                      <span class="text-[11px] text-slate-400">→ {proj().fundsEnd}</span>
                    </div>
                  </div>

                  {/* AP */}
                  <div class="rounded-lg border border-slate-800 bg-slate-900/80 px-2.5 py-1.5">
                    <div class="text-[11px] text-slate-400">行政力 (AP)</div>
                    <div class="mt-0.5 flex items-center gap-1.5">
                      <span class="text-base font-bold tabular-nums text-sky-300">
                        {s().ap} / {AP_PER_TURN}
                      </span>
                      <div class="flex gap-1">
                        {[0, 1, 2].map((idx) => (
                          <span
                            class={[
                              "h-2 w-2 rounded-full",
                              idx < s().ap ? "bg-sky-400" : "bg-slate-700"
                            ]}
                          />
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Population / Housing / Jobs */}
                  <div class="rounded-lg border border-slate-800 bg-slate-900/80 px-2.5 py-1.5">
                    <div class="flex items-baseline justify-between text-[11px] text-slate-400">
                      <span>人口</span>
                      <span class="text-slate-300">
                        次期 {proj().populationNext}
                      </span>
                    </div>
                    <div class="mt-0.5 flex items-baseline gap-1.5">
                      <span class="text-base font-bold tabular-nums text-slate-100">{s().resources.population}</span>
                      <span class="text-[11px] text-slate-400">
                        住{proj().housing} 雇{proj().jobs}
                      </span>
                    </div>
                  </div>

                  {/* Power */}
                  <div
                    class={[
                      "rounded-lg border px-2.5 py-1.5",
                      proj().powerShortfall > 0
                        ? "border-rose-500/70 bg-rose-950/50"
                        : "border-slate-800 bg-slate-900/80"
                    ]}
                  >
                    <div class="flex items-baseline justify-between text-[11px] text-slate-400">
                      <span>電力</span>
                      <span
                        class={
                          proj().powerShortfall > 0
                            ? "font-semibold text-rose-300"
                            : "text-emerald-400"
                        }
                      >
                        {proj().powerShortfall > 0
                          ? `不足 ${proj().powerShortfall}`
                          : `余裕 +${proj().powerSupply - proj().powerDemand}`}
                      </span>
                    </div>
                    <div class="mt-0.5 text-base font-bold tabular-nums text-yellow-300">
                      {proj().powerDemand} / {proj().powerSupply}
                    </div>
                  </div>

                  {/* Food */}
                  <div
                    class={[
                      "rounded-lg border px-2.5 py-1.5",
                      proj().foodShortage > 0
                        ? "border-rose-500/70 bg-rose-950/50"
                        : "border-slate-800 bg-slate-900/80"
                    ]}
                  >
                    <div class="flex items-baseline justify-between text-[11px] text-slate-400">
                      <span>食料</span>
                      <span
                        class={
                          proj().foodShortage > 0
                            ? "font-semibold text-rose-300"
                            : proj().foodDelta >= 0
                              ? "text-emerald-400"
                              : "text-amber-300"
                        }
                      >
                        {proj().foodShortage > 0 ? `不足 ${proj().foodShortage}` : formatSigned(proj().foodDelta)}
                      </span>
                    </div>
                    <div class="mt-0.5 flex items-baseline gap-1.5">
                      <span class="text-base font-bold tabular-nums text-lime-300">{s().resources.food}</span>
                      <span class="text-[11px] text-slate-400">→ {proj().foodEnd}/{STORAGE_CAP}</span>
                    </div>
                  </div>

                  {/* Supply Chain & Exports */}
                  <div class="rounded-lg border border-slate-800 bg-slate-900/80 px-2.5 py-1.5">
                    <div class="flex items-baseline justify-between text-[11px] text-slate-400">
                      <span>産業在庫</span>
                      <span class="text-teal-300">輸出計 {s().cumulativeExports}</span>
                    </div>
                    <div class="mt-0.5 flex items-center gap-2 text-xs font-semibold tabular-nums text-slate-200">
                      <span title="鉄鉱石">⛏{s().resources.ore}</span>
                      <span title="鋼材">⚙{s().resources.steel}</span>
                      <span title="完成品">📦{s().resources.goods}</span>
                      <span class="text-cyan-300" title="研究">🔬{s().resources.research}</span>
                    </div>
                  </div>

                  {/* Pollution & Happiness */}
                  <div
                    class={[
                      "rounded-lg border px-2.5 py-1.5",
                      proj().pollutionNext >= 8
                        ? "border-amber-500/60 bg-amber-950/30"
                        : "border-slate-800 bg-slate-900/80"
                    ]}
                  >
                    <div class="flex items-baseline justify-between text-[11px] text-slate-400">
                      <span>公害 / 幸福</span>
                      <span class={proj().pollutionDelta > 0 ? "text-amber-300" : "text-emerald-400"}>
                        {formatSigned(proj().pollutionDelta)}
                      </span>
                    </div>
                    <div class="mt-0.5 flex items-baseline gap-2 text-sm font-bold tabular-nums">
                      <span class={s().resources.pollution >= 8 ? "text-amber-300" : "text-slate-200"}>
                        🌫 {s().resources.pollution}→{proj().pollutionNext}
                      </span>
                      <span class="text-xs text-emerald-300">😊{proj().happinessNext}</span>
                    </div>
                  </div>

                  {/* Support */}
                  <div class="rounded-lg border border-slate-800 bg-slate-900/80 px-2.5 py-1.5">
                    <div class="flex items-baseline justify-between text-[11px] text-slate-400">
                      <span>見込支持率</span>
                      <span class="text-slate-400">当選 {s().electionsWon}/4</span>
                    </div>
                    <div class="mt-0.5 flex items-baseline gap-1.5">
                      <span
                        class={[
                          "text-base font-bold tabular-nums",
                          proj().supportNext >= 50 ? "text-emerald-300" : "text-rose-300"
                        ]}
                      >
                        {proj().supportNext.toFixed(1)}%
                      </span>
                      <span class="text-[11px] text-slate-400">渋滞{s().resources.congestion}</span>
                    </div>
                  </div>
                </div>
              )}
            </Show>
          </div>
        </header>
      )}
    </Show>
  );
}
