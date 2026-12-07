import { createSignal, For, onSettled, Show } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { BUILDINGS, DISTRICTS, MAYORS, PLEDGES, SCENARIOS } from "../engine/index";
import type { EndReason, TurnSummary } from "../engine/types";
import { mayorPortraitUrl, useGame } from "../state/gameStore";

function endReasonInfo(reason: EndReason): { title: string; subtitle: string; badgeCls: string } {
  switch (reason) {
    case "victory":
      return {
        title: "🎉 都市経営 勝利！",
        subtitle: "16年・4回の選挙を勝ち抜き、シナリオ目標を達成しました。",
        badgeCls: "border-emerald-400/50 bg-emerald-500/15 text-emerald-200"
      };
    case "election_loss":
      return {
        title: "🗳 選挙落選",
        subtitle: "信任を得票率50.0%以上で維持できませんでした。",
        badgeCls: "border-rose-400/50 bg-rose-500/15 text-rose-200"
      };
    case "bankruptcy":
      return {
        title: "💸 財政破綻",
        subtitle: "2決算連続で資金が破綻線（−10未満）を下回りました。",
        badgeCls: "border-amber-400/50 bg-amber-500/15 text-amber-200"
      };
    case "scenario_failed":
      return {
        title: "📉 最終シナリオ目標 未達",
        subtitle: "最終選挙は通過したものの、シナリオ固有の勝利条件に届きませんでした。",
        badgeCls: "border-sky-400/50 bg-sky-500/15 text-sky-200"
      };
  }
}

function MiniTimelineChart(props: { history: TurnSummary[] }) {
  const width = 640;
  const height = 180;
  const padX = 32;
  const padY = 20;

  const pointsFor = (getVal: (h: TurnSummary) => number, minV: number, maxV: number): string => {
    const list = props.history;
    if (list.length === 0) return "";
    const span = Math.max(1, maxV - minV);
    return list
      .map((item, idx) => {
        const x =
          padX +
          (list.length === 1 ? 0 : (idx / (list.length - 1)) * (width - padX * 2));
        const norm = (getVal(item) - minV) / span;
        const y = height - padY - norm * (height - padY * 2);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  };

  const fundsRange = () => {
    const vals = props.history.map((h) => h.funds);
    return { min: Math.min(-10, ...vals), max: Math.max(20, ...vals) };
  };

  return (
    <Show
      when={props.history.length > 0}
      fallback={<p class="text-xs text-slate-500">決算履歴がありません。</p>}
    >
      <div class="space-y-2">
        <svg viewBox={`0 0 ${width} ${height}`} class="w-full rounded-xl bg-slate-950/90 p-2">
          <line x1={padX} y1={height - padY} x2={width - padX} y2={height - padY} stroke="#334155" stroke-width="1" />
          <polyline
            fill="none"
            stroke="#fbbf24"
            stroke-width="2.5"
            points={pointsFor((h) => h.funds, fundsRange().min, fundsRange().max)}
          />
          <polyline
            fill="none"
            stroke="#34d399"
            stroke-width="2"
            points={pointsFor((h) => h.supportDisplay, 0, 100)}
          />
          <polyline
            fill="none"
            stroke="#38bdf8"
            stroke-width="2"
            points={pointsFor((h) => h.population, 0, Math.max(12, ...props.history.map((h) => h.population)))}
          />
        </svg>
        <div class="flex flex-wrap gap-4 text-[11px] text-slate-300">
          <span class="flex items-center gap-1.5">
            <span class="h-2 w-4 rounded bg-amber-400" /> 資金推移
          </span>
          <span class="flex items-center gap-1.5">
            <span class="h-2 w-4 rounded bg-emerald-400" /> 支持率 (%)
          </span>
          <span class="flex items-center gap-1.5">
            <span class="h-2 w-4 rounded bg-sky-400" /> 人口
          </span>
        </div>
      </div>
    </Show>
  );
}

export function ResultPage() {
  const game = useGame();
  const navigate = useNavigate();
  const [restoring, setRestoring] = createSignal(true);

  const terminalState = () => {
    const live = game.state();
    if (live?.ended) return live;
    const saved = game.lastFinishedState();
    return saved?.ended ? saved : null;
  };

  onSettled(() => {
    if (terminalState()) {
      setRestoring(false);
      return;
    }
    void game.restoreLastResult().finally(() => setRestoring(false));
  });

  return (
    <Show
      when={terminalState()}
      fallback={
        <main class="flex min-h-screen flex-col items-center justify-center bg-slate-950 p-6 text-slate-200">
          <h1 class="text-xl font-bold text-amber-300">
            {restoring() ? "戦績を読み込み中…" : "表示する終了済みの戦績がありません"}
          </h1>
          <Show when={!restoring()}>
            <button
              type="button"
              class="mt-4 rounded-xl bg-amber-400 px-5 py-2.5 text-sm font-bold text-slate-950"
              onClick={() => navigate("/")}
            >
              ホームへ戻る
            </button>
          </Show>
        </main>
      }
    >
      {(s) => {
        const info = () =>
          endReasonInfo(s().ended?.reason ?? "scenario_failed");
        const buildingCounts = () => {
          const map = new Map<string, number>();
          for (const t of s().map.tiles) {
            if (t.building) {
              const name = BUILDINGS[t.building.defId].name;
              map.set(name, (map.get(name) ?? 0) + 1);
            }
          }
          return [...map.entries()];
        };

        return (
          <main class="min-h-screen bg-gradient-to-b from-slate-950 via-[#0d162a] to-slate-950 px-4 py-8 text-slate-100">
            <div class="mx-auto max-w-4xl space-y-6">
              {/* Outcome Header */}
              <section class={["rounded-3xl border p-6 shadow-2xl", info().badgeCls]}>
                <div class="flex flex-wrap items-center justify-between gap-4">
                  <div class="flex items-center gap-4">
                    <img
                      src={mayorPortraitUrl(s().mayorId)}
                      alt={MAYORS[s().mayorId].name}
                      class="h-20 w-20 rounded-2xl bg-slate-950/60 p-1"
                    />
                    <div>
                      <div class="text-xs font-bold uppercase tracking-wider opacity-80">
                        {SCENARIOS[s().scenarioId].name} · {MAYORS[s().mayorId].name} · Seed {s().seed}
                      </div>
                      <h1 class="mt-1 text-3xl font-black">{info().title}</h1>
                      <p class="mt-1 text-sm opacity-90">{info().subtitle}</p>
                    </div>
                  </div>
                  <div class="text-right">
                    <div class="text-xs opacity-80">到達ターン</div>
                    <div class="text-3xl font-black tabular-nums">
                      T{s().ended?.turn ?? s().turn} / 32
                    </div>
                  </div>
                </div>
              </section>

              {/* Final Stats Grid */}
              <section class="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <div class="rounded-2xl border border-slate-800 bg-slate-900/70 p-3.5 text-center">
                  <div class="text-xs text-slate-400">最終人口</div>
                  <div class="mt-1 text-2xl font-black text-sky-300">{s().resources.population}</div>
                </div>
                <div class="rounded-2xl border border-slate-800 bg-slate-900/70 p-3.5 text-center">
                  <div class="text-xs text-slate-400">累計輸出</div>
                  <div class="mt-1 text-2xl font-black text-teal-300">{s().cumulativeExports}</div>
                </div>
                <div class="rounded-2xl border border-slate-800 bg-slate-900/70 p-3.5 text-center">
                  <div class="text-xs text-slate-400">最終資金</div>
                  <div class="mt-1 text-2xl font-black text-amber-300">{s().resources.funds}</div>
                </div>
                <div class="rounded-2xl border border-slate-800 bg-slate-900/70 p-3.5 text-center">
                  <div class="text-xs text-slate-400">累計研究</div>
                  <div class="mt-1 text-2xl font-black text-cyan-300">{s().cumulativeResearch}</div>
                </div>
                <div class="rounded-2xl border border-slate-800 bg-slate-900/70 p-3.5 text-center">
                  <div class="text-xs text-slate-400">当選回数</div>
                  <div class="mt-1 text-2xl font-black text-emerald-300">{s().electionsWon} / 4</div>
                </div>
              </section>

              {/* Turning Points Chart */}
              <section class="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
                <h2 class="text-sm font-bold text-slate-200">収支・支持率・人口の推移</h2>
                <div class="mt-3">
                  <MiniTimelineChart history={s().history} />
                </div>
              </section>

              {/* Election History */}
              <Show when={s().elections.length > 0}>
                <section class="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
                  <h2 class="text-sm font-bold text-slate-200">選挙の記録</h2>
                  <div class="mt-3 grid gap-2.5 sm:grid-cols-2">
                    <For each={s().elections}>
                      {(el) => (
                        <div class="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs">
                          <div class="flex items-center justify-between">
                            <span class="font-bold text-slate-100">
                              第{el.term}期選挙 (T{el.turn})
                            </span>
                            <span
                              class={[
                                "rounded px-2 py-0.5 font-bold",
                                el.won
                                  ? "bg-emerald-500/20 text-emerald-300"
                                  : "bg-rose-500/20 text-rose-300"
                              ]}
                            >
                              {el.voteShareDisplay.toFixed(1)}% · {el.won ? "当選" : "落選"}
                            </span>
                          </div>
                          <div class="mt-1.5 text-slate-400">
                            公約: {el.pledgeId ? PLEDGES[el.pledgeId].name : "—"}（
                            {el.pledgeMet ? "達成" : "未達"}） · 任期目標:{" "}
                            {el.termGoalMet ? "達成" : "未達"}
                          </div>
                        </div>
                      )}
                    </For>
                  </div>
                </section>
              </Show>

              {/* City Composition & Districts */}
              <section class="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 text-xs">
                <h2 class="text-sm font-bold text-slate-200">育てた都市の構成</h2>
                <div class="mt-3 flex flex-wrap gap-1.5">
                  <For each={buildingCounts()}>
                    {([name, count]) => (
                      <span class="rounded-lg bg-slate-950 px-2.5 py-1 text-slate-200 ring-1 ring-slate-800">
                        {name} × {count}
                      </span>
                    )}
                  </For>
                </div>
                <Show when={s().everFormedDistricts.length > 0}>
                  <div class="mt-3 flex flex-wrap gap-1.5">
                    <For each={s().everFormedDistricts}>
                      {(did) => (
                        <span class="rounded-lg bg-teal-500/15 px-2.5 py-1 font-semibold text-teal-200">
                          ✦ {DISTRICTS[did].name}
                        </span>
                      )}
                    </For>
                  </div>
                </Show>
              </section>

              {/* Actions */}
              <div class="flex flex-wrap justify-center gap-3 pt-2">
                <button
                  type="button"
                  class="rounded-xl bg-gradient-to-r from-amber-400 to-orange-500 px-6 py-3 text-sm font-extrabold text-slate-950 shadow-lg hover:from-amber-300 hover:to-orange-400"
                  onClick={async () => {
                    await game.startNewRun({
                      seed: s().seed,
                      scenarioId: s().scenarioId,
                      mayorId: s().mayorId
                    });
                    navigate("/run");
                  }}
                >
                  🔁 同じシードで再挑戦 (Seed {s().seed})
                </button>
                <button
                  type="button"
                  class="rounded-xl border border-slate-700 bg-slate-900 px-6 py-3 text-sm font-bold text-slate-100 hover:border-amber-400"
                  onClick={() => navigate("/new")}
                >
                  別の条件で始める
                </button>
                <button
                  type="button"
                  class="rounded-xl border border-slate-800 bg-slate-950 px-6 py-3 text-sm font-semibold text-slate-300 hover:bg-slate-900"
                  onClick={() => navigate("/")}
                >
                  ホームへ戻る
                </button>
              </div>
            </div>
          </main>
        );
      }}
    </Show>
  );
}
