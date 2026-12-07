import { For, Show } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { MAYORS, SCENARIOS } from "../engine/index";
import type { MayorId, ScenarioId } from "../engine/types";
import { assetUrl, useGame } from "../state/gameStore";
import { AudioControls } from "../components/AudioControls";

function outcomeBadge(outcome: string): { label: string; cls: string } {
  switch (outcome) {
    case "victory":
      return { label: "勝利", cls: "bg-emerald-500/20 text-emerald-300" };
    case "election_loss":
      return { label: "落選", cls: "bg-rose-500/20 text-rose-300" };
    case "bankruptcy":
      return { label: "財政破綻", cls: "bg-amber-500/20 text-amber-300" };
    default:
      return { label: "目標未達", cls: "bg-slate-700 text-slate-300" };
  }
}

export function HomePage() {
  const game = useGame();
  const navigate = useNavigate();

  return (
    <main class="min-h-screen bg-gradient-to-b from-slate-950 via-[#0d162a] to-slate-950 px-4 py-8 text-slate-100">
      <div class="mx-auto max-w-5xl space-y-8">
        {/* Top bar */}
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-2.5">
            <span class="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-amber-400/20 text-base font-black text-amber-300 ring-1 ring-amber-400/40">
              LC
            </span>
            <div>
              <div class="text-sm font-black tracking-wider text-amber-300">LOOP CITY</div>
              <div class="text-[11px] text-slate-400">都市経営ローグライト · 16年・4回の選挙</div>
            </div>
          </div>
          <AudioControls />
        </div>

        {/* Hero Banner */}
        <section class="overflow-hidden rounded-3xl border border-slate-800 bg-slate-900/70 shadow-2xl">
          <div class="relative">
            <img
              src={assetUrl("art/hero-harbor.svg")}
              alt="夕暮れの港湾都市ジオラマ"
              class="h-60 w-full object-cover sm:h-80"
            />
            <div class="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/35 to-transparent" />
            <div class="absolute bottom-0 left-0 right-0 p-6 sm:p-8">
              <div class="inline-flex items-center gap-2 rounded-full bg-amber-500/20 px-3 py-1 text-xs font-bold text-amber-200 ring-1 ring-amber-400/30">
                半年1ターン · 12×12盤面 · デッキ構築 × 産業連鎖 × 議会政治
              </div>
              <h1 class="mt-3 text-3xl font-black tracking-tight text-white sm:text-4xl">
                Loop City
              </h1>
              <p class="mt-2 max-w-2xl text-sm leading-relaxed text-slate-200">
                製鉄所を建てれば輸出と雇用が生まれ、労働組合の発言力が増し、公害が次の選挙の争点になる。
                工場を伸ばすか、大学で産業を転換するか——自分の育てた都市と手札の両方から次の一手を選ぶ。
              </p>

              <div class="mt-5 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  class="rounded-xl bg-gradient-to-r from-amber-400 to-orange-500 px-6 py-3 text-sm font-extrabold text-slate-950 shadow-lg shadow-amber-500/25 transition hover:from-amber-300 hover:to-orange-400"
                  onClick={() => navigate("/new")}
                >
                  新しい都市を始める →
                </button>

                <Show when={game.savedRunStatus() === "ready" && game.savedRunSummary()}>
                  {(sum) => (
                    <button
                      type="button"
                      class="rounded-xl border border-teal-400/50 bg-teal-500/15 px-5 py-3 text-sm font-bold text-teal-100 transition hover:bg-teal-500/25"
                      onClick={async () => {
                        const ok = await game.resumeSavedRun();
                        if (ok) navigate("/run");
                      }}
                    >
                      続きから再開 (T{sum().turn}/32 · {SCENARIOS[sum().scenarioId].name})
                    </button>
                  )}
                </Show>
              </div>
            </div>
          </div>
        </section>

        {/* Incompatible save notice */}
        <Show when={game.savedRunStatus() === "incompatible"}>
          <div class="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/40 bg-amber-950/30 p-4 text-xs text-amber-100">
            <div>
              <div class="font-bold">セーブデータのバージョン不一致</div>
              <p class="mt-0.5 text-amber-200/80">{game.savedRunIncompatibleReason()}</p>
            </div>
            <button
              type="button"
              class="rounded-lg border border-amber-400/40 px-3 py-1.5 font-semibold hover:bg-amber-500/20"
              onClick={() => void game.abandonSavedRun()}
            >
              セーブをクリアする
            </button>
          </div>
        </Show>

        {/* Core Loop Overview */}
        <section class="grid gap-3 sm:grid-cols-3">
          <div class="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <div class="text-xs font-bold text-amber-300">01 · 土地利用と産業連鎖</div>
            <p class="mt-1.5 text-xs leading-relaxed text-slate-300">
              道路で市庁舎とつなぎ、鉱山→製鉄所→工房→港を自動稼働。駅前商店街や研究地区の成立を狙おう。
            </p>
          </div>
          <div class="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <div class="text-xs font-bold text-teal-300">02 · 行政デッキ構築</div>
            <p class="mt-1.5 text-xs leading-relaxed text-slate-300">
              建てた施設カードは盤面に残るためデッキが圧縮される。偶数ターンの3択報酬と再選強化で方針を磨く。
            </p>
          </div>
          <div class="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <div class="text-xs font-bold text-indigo-300">03 · 5派閥と4年ごとの選挙</div>
            <p class="mt-1.5 text-xs leading-relaxed text-slate-300">
              都市の構造がそのまま有権者の議席比になる。任期公約と支持率を両立し、32ターン・4回の選挙を勝ち抜こう。
            </p>
          </div>
        </section>

        {/* Past Run History */}
        <Show when={game.runHistory().length > 0}>
          <section class="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
            <h2 class="text-sm font-bold text-slate-200">最近の戦績履歴</h2>
            <div class="mt-3 divide-y divide-slate-800">
              <For each={game.runHistory().slice(0, 8)}>
                {(entry) => {
                  const badge = outcomeBadge(entry.outcome);
                  const scen = SCENARIOS[entry.scenarioId as ScenarioId];
                  const mayor = MAYORS[entry.mayorId as MayorId];
                  return (
                    <div class="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                      <div class="flex flex-wrap items-center gap-2">
                        <span class={["rounded px-2 py-0.5 font-bold", badge.cls]}>{badge.label}</span>
                        <span class="font-semibold text-slate-100">{scen?.name ?? entry.scenarioId}</span>
                        <span class="text-slate-400">{mayor?.name ?? entry.mayorId}</span>
                        <span class="font-mono text-slate-500">Seed: {entry.seed}</span>
                      </div>
                      <div class="flex items-center gap-3 text-slate-300">
                        <span>T{entry.finalTurn}</span>
                        <span>人口{entry.finalPopulation}</span>
                        <span>輸出{entry.cumulativeExports}</span>
                        <button
                          type="button"
                          class="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-semibold text-amber-200 hover:border-amber-400"
                          onClick={async () => {
                            await game.startNewRun({
                              seed: entry.seed,
                              scenarioId: (entry.scenarioId as ScenarioId) ?? "port_city",
                              mayorId: (entry.mayorId as MayorId) ?? "developer"
                            });
                            navigate("/run");
                          }}
                        >
                          同シード再挑戦
                        </button>
                      </div>
                    </div>
                  );
                }}
              </For>
            </div>
          </section>
        </Show>
      </div>
    </main>
  );
}
