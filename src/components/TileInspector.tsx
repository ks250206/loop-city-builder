import { For, Show } from "solid-js";
import {
  BUILDINGS,
  buildingStats,
  CITY_EVENTS,
  DISTRICTS,
  PLEDGES,
  SCENARIOS,
  STARTUP_OFFER_COST,
  tileAt
} from "../engine/index";
import type { Priority } from "../engine/types";
import { buildingStatusLabel, productionIssueLabel, useGame } from "../state/gameStore";

function terrainLabel(t: string): string {
  switch (t) {
    case "plains":
      return "平地";
    case "ore":
      return "鉱床";
    case "waterfront":
      return "水際";
    default:
      return t;
  }
}

export function TileInspector() {
  const game = useGame();

  return (
    <Show when={game.state()}>
      {(s) => {
        const selected = () => {
          const coord = game.selectedTile();
          if (!coord) return null;
          return tileAt(s(), coord.x, coord.y) ?? null;
        };

        const termGoal = () => SCENARIOS[s().scenarioId].termGoals[Math.min(3, s().term.index - 1)];

        return (
          <aside class="flex h-full flex-col gap-3 overflow-y-auto border-l border-slate-800/90 bg-slate-950/90 p-3 text-sm">
            {/* Term Goal & Pledge */}
            <section class="rounded-xl border border-slate-800 bg-slate-900/70 p-3">
              <div class="flex items-center justify-between">
                <h2 class="text-xs font-bold uppercase tracking-wider text-amber-300">
                  第{s().term.index}期 目標 & 公約
                </h2>
                <button
                  type="button"
                  class="text-xs text-sky-300 hover:underline"
                  onClick={() => game.setShowParliamentModal(true)}
                >
                  詳細 →
                </button>
              </div>
              <div class="mt-2 space-y-1.5 text-xs">
                <div class="rounded-md bg-slate-950/70 px-2.5 py-1.5">
                  <span class="text-slate-400">任期目標: </span>
                  <span class="font-medium text-slate-100">{termGoal().description}</span>
                </div>
                <Show
                  when={s().term.pledge}
                  fallback={<div class="text-slate-500">公約未選択</div>}
                >
                  {(pid) => (
                    <div class="rounded-md bg-amber-500/10 px-2.5 py-1.5 ring-1 ring-amber-400/20">
                      <span class="font-semibold text-amber-300">公約「{PLEDGES[pid()].name}」: </span>
                      <span class="text-slate-200">{PLEDGES[pid()].description}</span>
                    </div>
                  )}
                </Show>
              </div>
            </section>

            {/* Active Events / Crisis Warnings */}
            <Show when={s().events.active.length > 0}>
              <section class="rounded-xl border border-rose-500/40 bg-rose-950/25 p-3">
                <h2 class="text-xs font-bold uppercase tracking-wider text-rose-300">
                  ⚠ 発生・予告中の社会イベント ({s().events.active.length}/2)
                </h2>
                <div class="mt-2 space-y-2">
                  <For each={s().events.active}>
                    {(ev) => {
                      const def = CITY_EVENTS[ev.type];
                      return (
                        <div class="rounded-lg border border-rose-500/30 bg-slate-950/80 p-2.5 text-xs">
                          <div class="flex items-center justify-between gap-2">
                            <span class="font-bold text-rose-200">{def.name}</span>
                            <span class="rounded bg-rose-500/20 px-1.5 py-0.5 text-[11px] text-rose-200">
                              T{ev.startTurn}〜T{ev.endTurn}
                            </span>
                          </div>
                          <p class="mt-1 text-slate-300">{def.description}</p>
                          <Show when={ev.type === "flood" && ev.tiles.length > 0}>
                            <div class="mt-1.5 text-[11px] text-cyan-300">
                              浸水予定: {ev.tiles.map((t) => `(${t.x},${t.y})`).join(", ")}
                            </div>
                          </Show>
                          <Show when={ev.type === "startup_offer" && !ev.responded && s().phase === "planning"}>
                            <button
                              type="button"
                              class="mt-2 w-full rounded-md bg-amber-500 px-2 py-1 text-xs font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
                              disabled={s().resources.funds < STARTUP_OFFER_COST || s().ap < 1}
                              onClick={() => game.dispatch({ type: "respond_event", eventId: ev.id })}
                            >
                              起業支援に投資 (資金{STARTUP_OFFER_COST}・AP1)
                            </button>
                          </Show>
                          <Show when={ev.type === "startup_offer" && ev.responded}>
                            <div class="mt-1.5 font-semibold text-emerald-300">✓ 対応済み（次報酬に技術候補追加）</div>
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </section>
            </Show>

            {/* Active Districts */}
            <Show when={game.projection()?.districts.length}>
              <section class="rounded-xl border border-teal-500/30 bg-teal-950/20 p-3">
                <h2 class="text-xs font-bold uppercase tracking-wider text-teal-300">成立中の地区</h2>
                <div class="mt-1.5 flex flex-wrap gap-1.5">
                  <For each={game.projection()?.districts ?? []}>
                    {(d) => (
                      <span
                        class="rounded-md bg-teal-500/20 px-2 py-0.5 text-xs font-semibold text-teal-200 ring-1 ring-teal-400/30"
                        title={DISTRICTS[d.id].description}
                      >
                        ✦ {DISTRICTS[d.id].name}
                        {d.taxBonus > 0 ? ` 税+${d.taxBonus}` : ""}
                        {d.researchBonus > 0 ? ` 研究+${d.researchBonus}` : ""}
                      </span>
                    )}
                  </For>
                </div>
              </section>
            </Show>

            {/* Selected Tile & Building Details */}
            <section class="flex-1 rounded-xl border border-slate-800 bg-slate-900/70 p-3">
              <h2 class="text-xs font-bold uppercase tracking-wider text-slate-400">マス・施設インスペクタ</h2>
              <Show
                when={selected()}
                fallback={
                  <p class="mt-2 text-xs text-slate-500">
                    マップ上のマスをクリックすると地形・接続・施設稼働状況を確認できます。
                  </p>
                }
              >
                {(tile) => (
                  <div class="mt-2 space-y-2.5 text-xs">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="rounded bg-slate-800 px-2 py-0.5 font-mono text-slate-200">
                        ({tile().x}, {tile().y})
                      </span>
                      <span class="rounded bg-slate-800 px-2 py-0.5 text-slate-200">
                        {terrainLabel(tile().terrain)}
                      </span>
                      <Show when={tile().hasRoad}>
                        <span class="rounded bg-slate-700 px-2 py-0.5 text-slate-100">🛣 道路</span>
                      </Show>
                      <Show when={tile().hasFloodwall}>
                        <span class="rounded bg-cyan-500/20 px-2 py-0.5 text-cyan-200">🧱 堤防あり</span>
                      </Show>
                      <Show when={tile().terrain === "ore"}>
                        <span class="rounded bg-amber-500/15 px-2 py-0.5 text-amber-200">
                          ⛏ 埋蔵量 {tile().oreRemaining ?? 0}
                        </span>
                      </Show>
                    </div>

                    <Show
                      when={tile().building}
                      fallback={
                        <p class="text-slate-400">
                          {tile().hasRoad
                            ? "市庁舎につながる道路網の一部です。"
                            : "空き地です。道路沿いであれば対応する施設を建設できます。"}
                        </p>
                      }
                    >
                      {(b) => {
                        const def = () => BUILDINGS[b().defId];
                        const stats = () => buildingStats(b().defId, b().upgraded);
                        const issue = () => productionIssueLabel(b().lastIssue);
                        const sellRefund = () => Math.floor(def().buildCost / 2);

                        return (
                          <div class="space-y-2.5 rounded-lg border border-slate-700/80 bg-slate-950/70 p-2.5">
                            <div class="flex items-start justify-between gap-2">
                              <div>
                                <div class="text-sm font-bold text-slate-100">
                                  {def().name}
                                  <Show when={b().upgraded}>
                                    <span class="ml-1 text-amber-300">★強化</span>
                                  </Show>
                                </div>
                                <div class="text-[11px] text-slate-400">施設ID #{b().id} · T{b().builtTurn}建設</div>
                              </div>
                              <span
                                class={[
                                  "rounded px-2 py-0.5 text-[11px] font-bold",
                                  b().lastStatus === "active"
                                    ? "bg-emerald-500/20 text-emerald-300"
                                    : "bg-rose-500/20 text-rose-300"
                                ]}
                              >
                                {buildingStatusLabel(b().lastStatus)}
                              </span>
                            </div>

                            <Show when={issue()}>
                              {(issueText) => (
                                <div class="rounded bg-amber-500/15 px-2 py-1 text-[11px] font-semibold text-amber-200">
                                  直近停止理由: {issueText()}
                                </div>
                              )}
                            </Show>

                            <p class="text-slate-300">{def().description}</p>

                            <div class="grid grid-cols-2 gap-1 rounded bg-slate-900/90 p-2 text-[11px]">
                              <div>維持費: <strong class="text-rose-300">{stats().upkeep}</strong></div>
                              <div>電力: <strong class="text-yellow-300">{stats().powerSupply > 0 ? `+${stats().powerSupply}` : `-${stats().powerDemand}`}</strong></div>
                              <div>住宅容量: <strong class="text-slate-100">{stats().housing}</strong></div>
                              <div>雇用枠: <strong class="text-slate-100">{stats().jobs}</strong></div>
                              <Show when={stats().food > 0}>
                                <div>食料生産: <strong class="text-lime-300">+{stats().food}</strong></div>
                              </Show>
                              <Show when={stats().ore > 0}>
                                <div>鉱石採掘: <strong class="text-amber-300">+{stats().ore}</strong></div>
                              </Show>
                              <Show when={stats().research > 0}>
                                <div>研究生産: <strong class="text-cyan-300">+{stats().research}</strong></div>
                              </Show>
                            </div>

                            {/* Priority control (0 AP) */}
                            <Show when={s().phase === "planning"}>
                              <div class="space-y-1.5 pt-1">
                                <div class="flex items-center justify-between">
                                  <span class="text-slate-400">電力・原料優先度 (0 AP)</span>
                                  <div class="flex gap-1">
                                    {([0, 1, 2] as Priority[]).map((prio) => (
                                      <button
                                        type="button"
                                        class={[
                                          "rounded px-2 py-0.5 text-[11px] font-semibold transition",
                                          b().priority === prio
                                            ? "bg-amber-400 text-slate-950"
                                            : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                                        ]}
                                        onClick={() =>
                                          game.dispatch({
                                            type: "set_priority",
                                            buildingId: b().id,
                                            priority: prio
                                          })
                                        }
                                      >
                                        {prio === 0 ? "高" : prio === 1 ? "通常" : "低"}
                                      </button>
                                    ))}
                                  </div>
                                </div>

                                <div class="flex gap-1.5">
                                  <Show when={def().pausable}>
                                    <button
                                      type="button"
                                      class="flex-1 rounded-md border border-slate-600 bg-slate-800 px-2 py-1.5 text-xs font-semibold text-slate-100 hover:border-amber-400 disabled:opacity-40"
                                      disabled={s().ap < 1}
                                      onClick={() =>
                                        game.dispatch({ type: "toggle_pause", buildingId: b().id })
                                      }
                                    >
                                      {b().paused ? "▶ 再開 (1 AP)" : "⏸ 休止 (1 AP)"}
                                    </button>
                                  </Show>
                                  <Show when={def().sellable}>
                                    <button
                                      type="button"
                                      class="flex-1 rounded-md border border-rose-500/40 bg-rose-950/60 px-2 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-900/70 disabled:opacity-40"
                                      disabled={s().ap < 1}
                                      onClick={() =>
                                        game.dispatch({ type: "sell_building", buildingId: b().id })
                                      }
                                    >
                                      売却 +{sellRefund()} (1 AP)
                                    </button>
                                  </Show>
                                </div>
                              </div>
                            </Show>
                          </div>
                        );
                      }}
                    </Show>
                  </div>
                )}
              </Show>
            </section>
          </aside>
        );
      }}
    </Show>
  );
}
