import { For, Show } from "solid-js";
import {
  CARDS,
  DISTRICTS,
  effectivePlayCost,
  FLOODWALL_COST,
  LOAN_AMOUNT,
  playCardError,
  ROAD_COST
} from "../engine/index";
import { soundEngine } from "../audio/index";
import { cardKindLabel, useGame } from "../state/gameStore";

function formatSigned(n: number): string {
  return n > 0 ? `+${n}` : `${n}`;
}

export function CardHand() {
  const game = useGame();

  return (
    <Show when={game.state()}>
      {(s) => {
        const isPlanning = () => s().phase === "planning";
        const isDiscard = () => s().phase === "discard_select";
        const selectedCard = () => game.selectedCard();
        const isNonConstructionSelected = () => {
          const c = selectedCard();
          return c !== null && CARDS[c.defId].kind !== "construction";
        };
        const isPlacementMode = () => {
          const c = selectedCard();
          return (c !== null && CARDS[c.defId].kind === "construction") || game.toolMode() !== "none";
        };

        return (
          <footer class="border-t border-slate-800/90 bg-slate-950/95 px-3 py-2.5 backdrop-blur-md">
            <div class="mx-auto flex max-w-[1600px] flex-col gap-2">
              {/* Placement / Action Preview Bar */}
              <Show when={isPlacementMode() || isNonConstructionSelected()}>
                <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/35 bg-slate-900/95 px-3 py-2 text-xs">
                  <div class="flex flex-wrap items-center gap-2">
                    <Show when={selectedCard()}>
                      {(c) => (
                        <span class="font-bold text-amber-300">
                          選択中: {CARDS[c().defId].name}
                          {c().upgraded ? "★" : ""}
                        </span>
                      )}
                    </Show>
                    <Show when={game.toolMode() === "road"}>
                      <span class="font-bold text-amber-300">🛣 道路延伸モード (資金{ROAD_COST}・AP1)</span>
                    </Show>
                    <Show when={game.toolMode() === "floodwall"}>
                      <span class="font-bold text-cyan-300">🧱 堤防建設モード (資金{FLOODWALL_COST}・AP1)</span>
                    </Show>

                    <Show when={isPlacementMode()}>
                      <span class="text-slate-400">
                        候補マス: {game.validTargetCoords().length}箇所
                        {game.pendingConfirmTile()
                          ? ` · 仮置き (${game.pendingConfirmTile()!.x}, ${game.pendingConfirmTile()!.y})`
                          : "（マップをクリックして仮置き→確定）"}
                      </span>
                    </Show>

                    <Show when={game.placementPreview()}>
                      {(prev) => (
                        <Show
                          when={prev().valid && prev().diff}
                          fallback={
                            <Show when={prev().error}>
                              {(err) => <span class="font-semibold text-rose-300">✕ {err()}</span>}
                            </Show>
                          }
                        >
                          <div class="flex flex-wrap items-center gap-2 rounded-md bg-slate-950/80 px-2 py-1 text-[11px]">
                            <span>
                              電力差:{" "}
                              <strong class="text-yellow-300">
                                需{formatSigned(prev().diff!.powerDemand)} / 供{formatSigned(prev().diff!.powerSupply)}
                              </strong>
                            </span>
                            <span>
                              維持費: <strong class="text-rose-300">{formatSigned(prev().diff!.upkeep)}</strong>
                            </span>
                            <span>
                              次期収支:{" "}
                              <strong
                                class={
                                  prev().diff!.netFinance >= 0 ? "text-emerald-300" : "text-rose-300"
                                }
                              >
                                {formatSigned(prev().diff!.netFinance)}
                              </strong>
                            </span>
                            <Show when={prev().diff!.pollutionNext !== 0}>
                              <span>
                                公害差:{" "}
                                <strong
                                  class={
                                    prev().diff!.pollutionNext > 0 ? "text-amber-300" : "text-emerald-300"
                                  }
                                >
                                  {formatSigned(prev().diff!.pollutionNext)}
                                </strong>
                              </span>
                            </Show>
                            <Show when={prev().diff!.districtsAdded.length > 0}>
                              <span class="font-bold text-teal-300">
                                ✦ 地区成立:{" "}
                                {prev()
                                  .diff!.districtsAdded.map((id) => DISTRICTS[id].name)
                                  .join(", ")}
                              </span>
                            </Show>
                          </div>
                        </Show>
                      )}
                    </Show>
                  </div>

                  <div class="flex items-center gap-1.5">
                    <Show when={isNonConstructionSelected() && selectedCard()}>
                      {(c) => (
                        <button
                          type="button"
                          class="rounded-md bg-amber-400 px-3 py-1 font-bold text-slate-950 hover:bg-amber-300 disabled:opacity-40"
                          disabled={Boolean(playCardError(s(), c()))}
                          onClick={() => game.dispatch({ type: "play_card", instanceId: c().instanceId })}
                        >
                          このカードを実行
                        </button>
                      )}
                    </Show>
                    <Show when={isPlacementMode() && game.pendingConfirmTile()}>
                      <button
                        type="button"
                        class="rounded-md bg-emerald-400 px-3 py-1 font-bold text-slate-950 hover:bg-emerald-300 disabled:opacity-40"
                        disabled={!game.placementPreview()?.valid}
                        onClick={() => game.confirmPendingPlacement()}
                      >
                        ✓ 仮置きを確定
                      </button>
                    </Show>
                    <button
                      type="button"
                      class="rounded-md border border-slate-600 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
                      onClick={() => game.cancelSelection()}
                    >
                      キャンセル (Esc)
                    </button>
                  </div>
                </div>
              </Show>

              {/* Main Bottom Area: Hand Cards + Admin & Turn Controls */}
              <div class="flex flex-col gap-2 lg:flex-row lg:items-stretch">
                {/* Hand of Cards */}
                <div class="flex flex-1 gap-2 overflow-x-auto pb-1">
                  <Show
                    when={s().cards.hand.length > 0}
                    fallback={
                      <div class="flex min-h-[108px] flex-1 items-center justify-center rounded-xl border border-dashed border-slate-800 text-xs text-slate-500">
                        手札はありません。基本行政（道路・休止・売却・緊急融資）または「半年進める」を実行できます。
                      </div>
                    }
                  >
                    <For each={s().cards.hand}>
                      {(card, idx) => {
                        const def = () => CARDS[card.defId];
                        const cost = () => effectivePlayCost(s(), card);
                        const err = () =>
                          def().kind === "construction"
                            ? (cost().funds > 0 && s().resources.funds < cost().funds) || s().ap < cost().ap
                              ? "資源不足"
                              : null
                            : playCardError(s(), card);
                        const isSelected = () => game.selectedCardId() === card.instanceId;
                        const desc = () => (card.upgraded ? def().upgraded.description : def().description);

                        return (
                          <button
                            type="button"
                            class={[
                              "group relative flex w-44 shrink-0 flex-col justify-between rounded-xl border p-2.5 text-left transition",
                              isDiscard()
                                ? "border-rose-400/70 bg-rose-950/30 hover:bg-rose-900/40"
                                : isSelected()
                                  ? "-translate-y-1 border-amber-400 bg-amber-500/15 shadow-lg shadow-amber-500/15"
                                  : err()
                                    ? "border-slate-800 bg-slate-900/50 opacity-65 hover:border-slate-600"
                                    : "border-slate-700/90 bg-slate-900/90 hover:-translate-y-0.5 hover:border-amber-400/70"
                            ]}
                            onMouseEnter={() => soundEngine.playSfx("cardHover")}
                            onClick={() => game.selectCard(card.instanceId)}
                          >
                            <div>
                              <div class="flex items-center justify-between gap-1 text-[10px]">
                                <span
                                  class={[
                                    "rounded px-1.5 py-0.5 font-bold",
                                    def().kind === "construction"
                                      ? "bg-amber-500/20 text-amber-300"
                                      : def().kind === "policy"
                                        ? "bg-emerald-500/20 text-emerald-300"
                                        : def().kind === "tech"
                                          ? "bg-cyan-500/20 text-cyan-300"
                                          : def().kind === "investment"
                                            ? "bg-violet-500/20 text-violet-300"
                                            : "bg-slate-700 text-slate-200"
                                  ]}
                                >
                                  {cardKindLabel(def().kind)}
                                </span>
                                <span class="font-mono text-slate-500">[{idx() + 1}]</span>
                              </div>
                              <div class="mt-1 text-xs font-bold text-slate-100">
                                {def().name}
                                <Show when={card.upgraded}>
                                  <span class="ml-1 text-amber-300">★</span>
                                </Show>
                              </div>
                              <p class="mt-1 line-clamp-2 text-[11px] leading-snug text-slate-300">{desc()}</p>
                            </div>

                            <div class="mt-2 flex items-center justify-between border-t border-slate-800 pt-1.5 text-[11px]">
                              <div class="flex items-center gap-2 font-semibold tabular-nums">
                                <span
                                  class={
                                    cost().funds < def().cost ? "text-emerald-300" : "text-amber-300"
                                  }
                                >
                                  💰 {cost().funds}
                                </span>
                                <span class="text-sky-300">⚡ {cost().ap} AP</span>
                              </div>
                              <Show when={isDiscard()}>
                                <span class="font-bold text-rose-300">捨てる</span>
                              </Show>
                            </div>
                          </button>
                        );
                      }}
                    </For>
                  </Show>
                </div>

                {/* Right Control Cluster: Basic Admin + Advance Turn */}
                <div class="flex shrink-0 flex-col justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/80 p-2.5 lg:w-72">
                  {/* Basic Admin Actions */}
                  <div class="grid grid-cols-2 gap-1.5 text-[11px]">
                    <button
                      type="button"
                      class={[
                        "rounded-md border px-2 py-1.5 font-semibold transition disabled:opacity-40",
                        game.toolMode() === "road"
                          ? "border-amber-400 bg-amber-400/20 text-amber-200"
                          : "border-slate-700 bg-slate-950/70 text-slate-200 hover:border-slate-500"
                      ]}
                      disabled={!isPlanning() || s().resources.funds < ROAD_COST || s().ap < 1}
                      onClick={() => game.setToolMode("road")}
                    >
                      🛣 道路 ({ROAD_COST}/1AP)
                    </button>

                    <button
                      type="button"
                      class={[
                        "rounded-md border px-2 py-1.5 font-semibold transition disabled:opacity-40",
                        game.toolMode() === "floodwall"
                          ? "border-cyan-400 bg-cyan-400/20 text-cyan-200"
                          : "border-slate-700 bg-slate-950/70 text-slate-200 hover:border-slate-500"
                      ]}
                      disabled={!isPlanning() || s().resources.funds < FLOODWALL_COST || s().ap < 1}
                      onClick={() => game.setToolMode("floodwall")}
                    >
                      🧱 堤防 ({FLOODWALL_COST}/1AP)
                    </button>

                    <button
                      type="button"
                      class="rounded-md border border-slate-700 bg-slate-950/70 px-2 py-1.5 font-semibold text-amber-200 hover:border-amber-400/60 disabled:opacity-40"
                      disabled={!isPlanning() || s().ap < 1 || s().loan.repayments.length > 0}
                      title="資金+6、次の3決算で各-3返済（返済中は不可）"
                      onClick={() => game.dispatch({ type: "take_loan" })}
                    >
                      {s().loan.repayments.length > 0
                        ? `💳 返済残 ${s().loan.repayments.length}期`
                        : `💳 緊急融資 +${LOAN_AMOUNT}`}
                    </button>

                    <button
                      type="button"
                      class={[
                        "rounded-md border px-2 py-1.5 font-semibold transition",
                        s().holdExports
                          ? "border-amber-400 bg-amber-500/20 text-amber-200"
                          : "border-slate-700 bg-slate-950/70 text-slate-300 hover:border-slate-500"
                      ]}
                      disabled={!isPlanning()}
                      title="世界不況時などに完成品の出荷を保留して在庫化します（0 AP）"
                      onClick={() => game.dispatch({ type: "toggle_hold_exports" })}
                    >
                      {s().holdExports ? "🚢 輸出: 保留中" : "🚢 輸出: 自動"}
                    </button>
                  </div>

                  {/* Advance Turn & Speed Controls */}
                  <div class="flex items-center gap-1.5">
                    <div class="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
                      {([0, 1, 2] as const).map((spd) => (
                        <button
                          type="button"
                          class={[
                            "rounded px-2 py-1 font-bold transition",
                            game.autoPlaySpeed() === spd
                              ? "bg-amber-400 text-slate-950"
                              : "text-slate-400 hover:text-slate-200"
                          ]}
                          disabled={!isPlanning()}
                          title={spd === 0 ? "手動送り" : `自動進行 ${spd}x`}
                          onClick={() => game.setAutoPlaySpeed(spd)}
                        >
                          {spd === 0 ? "⏸" : `${spd}x`}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      class="flex-1 rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 px-3 py-2 text-xs font-extrabold tracking-wide text-slate-950 shadow-md shadow-amber-500/20 transition hover:from-amber-400 hover:to-orange-400 disabled:opacity-40"
                      disabled={!isPlanning()}
                      onClick={() => game.dispatch({ type: "advance_turn" }, { expectedTurn: s().turn })}
                    >
                      半年進める →
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </footer>
        );
      }}
    </Show>
  );
}
