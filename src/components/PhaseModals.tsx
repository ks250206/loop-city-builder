import { createSignal, For, Show } from "solid-js";
import {
  CARDS,
  FACTION_NAMES,
  PERKS,
  PLEDGES,
  SCENARIOS
} from "../engine/index";
import type { CardInstance, PerkId } from "../engine/types";
import { cardKindLabel, useGame } from "../state/gameStore";

export function PhaseModals() {
  const game = useGame();
  const [selectedPerk, setSelectedPerk] = createSignal<PerkId | null>(null);
  const [cardActionMode, setCardActionMode] = createSignal<"none" | "upgrade" | "remove">("none");
  const [targetCardId, setTargetCardId] = createSignal<number | null>(null);

  return (
    <Show when={game.state()}>
      {(s) => {
        const circulatingCards = (): CardInstance[] => [
          ...s().cards.drawPile,
          ...s().cards.discardPile,
          ...s().cards.hand
        ];

        const termGoal = () => SCENARIOS[s().scenarioId].termGoals[Math.min(3, s().term.index - 1)];

        return (
          <>
            {/* 1. Pledge Select Modal */}
            <Show when={s().phase === "pledge_select"}>
              <div
                class="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
                role="dialog"
                aria-modal="true"
                aria-label="任期公約の選択"
              >
                <div class="w-full max-w-xl rounded-2xl border border-amber-400/40 bg-slate-900 p-6 shadow-2xl">
                  <div class="text-xs font-bold uppercase tracking-wider text-amber-300">
                    第{s().term.index}期 開始（T{s().turn}〜T{s().term.index * 8}）
                  </div>
                  <h2 class="mt-1 text-2xl font-extrabold text-slate-100">任期公約を1件選択</h2>
                  <p class="mt-2 text-sm text-slate-300">
                    選挙時の得票率は <strong class="text-amber-300">0.55A + 0.30S + 0.15K</strong> で計算されます。
                    公約達成で K=100（+15点）を獲得します。
                  </p>
                  <div class="mt-3 rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2 text-xs text-slate-300">
                    <span class="font-bold text-sky-300">この任期の目標: </span>
                    {termGoal().description}（未達の場合は得票−5点）
                  </div>

                  <div class="mt-5 grid gap-3 sm:grid-cols-2">
                    <For each={s().term.pledgeOptions}>
                      {(pledgeId) => {
                        const def = PLEDGES[pledgeId];
                        return (
                          <button
                            type="button"
                            class="flex flex-col justify-between rounded-xl border border-slate-700 bg-slate-950/80 p-4 text-left transition hover:border-amber-400 hover:bg-amber-500/10"
                            onClick={() => game.dispatch({ type: "choose_pledge", pledgeId })}
                          >
                            <div>
                              <div class="text-base font-bold text-amber-300">{def.name}</div>
                              <p class="mt-1.5 text-xs leading-relaxed text-slate-300">{def.description}</p>
                            </div>
                            <div class="mt-4 text-right text-xs font-bold text-amber-200">
                              この公約を掲げる →
                            </div>
                          </button>
                        );
                      }}
                    </For>
                  </div>
                </div>
              </div>
            </Show>

            {/* 2. Discard Select Banner (for Municipal Audit) */}
            <Show when={s().phase === "discard_select"}>
              <div class="pointer-events-none fixed inset-x-0 top-28 z-30 flex justify-center px-4">
                <div class="pointer-events-auto rounded-xl border border-rose-400 bg-slate-900/95 px-5 py-3 text-sm font-bold text-rose-200 shadow-xl">
                  市政点検: 下の手札から捨てるカードを {s().turnState.pendingDiscards} 枚選んでください
                </div>
              </div>
            </Show>

            {/* 3. Election Result Modal */}
            <Show when={s().phase === "election" && s().pendingElection}>
              {(el) => (
                <div
                  class="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-sm"
                  role="dialog"
                  aria-modal="true"
                  aria-label="開票結果"
                >
                  <div class="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-amber-400/40 bg-slate-900 p-6 shadow-2xl">
                    <div class="flex items-start justify-between gap-4">
                      <div>
                        <div class="text-xs font-bold uppercase tracking-wider text-amber-300">
                          第{el().term}期 開票結果 (T{el().turn})
                        </div>
                        <h2 class="mt-1 text-2xl font-extrabold text-slate-100">
                          {el().won ? "🎉 再選・信任獲得！" : "📉 選挙落選…"}
                        </h2>
                      </div>
                      <div
                        class={[
                          "rounded-xl px-4 py-2 text-right ring-1",
                          el().won
                            ? "bg-emerald-500/15 text-emerald-300 ring-emerald-400/40"
                            : "bg-rose-500/15 text-rose-300 ring-rose-400/40"
                        ]}
                      >
                        <div class="text-xs">得票率（50.0以上で当選）</div>
                        <div class="text-3xl font-black tabular-nums">{el().voteShareDisplay.toFixed(1)}%</div>
                      </div>
                    </div>

                    {/* Formula Breakdown */}
                    <div class="mt-4 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                      <div class="rounded-lg bg-slate-950/80 p-2.5">
                        <div class="text-slate-400">任期平均支持 A (55%)</div>
                        <div class="mt-1 text-base font-bold text-slate-100">
                          {(Number(el().A.num) / Number(el().A.den)).toFixed(1)}
                        </div>
                      </div>
                      <div class="rounded-lg bg-slate-950/80 p-2.5">
                        <div class="text-slate-400">当期支持 S (30%)</div>
                        <div class="mt-1 text-base font-bold text-slate-100">
                          {(Number(el().S.num) / Number(el().S.den)).toFixed(1)}
                        </div>
                      </div>
                      <div class="rounded-lg bg-slate-950/80 p-2.5">
                        <div class="text-slate-400">公約達成 K (15%)</div>
                        <div
                          class={[
                            "mt-1 text-base font-bold",
                            el().pledgeMet ? "text-emerald-300" : "text-rose-300"
                          ]}
                        >
                          {el().K} ({el().pledgeMet ? "達成" : "未達"})
                        </div>
                      </div>
                      <div class="rounded-lg bg-slate-950/80 p-2.5">
                        <div class="text-slate-400">任期目標ペナルティ</div>
                        <div
                          class={[
                            "mt-1 text-base font-bold",
                            el().termGoalMet ? "text-emerald-300" : "text-rose-300"
                          ]}
                        >
                          {el().termGoalMet ? "達成 (0)" : `未達 (-${el().penalty})`}
                        </div>
                      </div>
                    </div>

                    <Show when={el().scenarioMet !== null}>
                      <div
                        class={[
                          "mt-3 rounded-lg px-3 py-2 text-xs font-bold",
                          el().scenarioMet
                            ? "bg-emerald-500/20 text-emerald-200"
                            : "bg-rose-500/20 text-rose-200"
                        ]}
                      >
                        最終シナリオ条件（{SCENARIOS[s().scenarioId].victory.description}）:{" "}
                        {el().scenarioMet ? "達成！" : "未達"}
                      </div>
                    </Show>

                    {/* Factions Table */}
                    <div class="mt-4 overflow-hidden rounded-xl border border-slate-800">
                      <table class="w-full text-left text-xs">
                        <thead class="bg-slate-950 text-slate-400">
                          <tr>
                            <th class="px-3 py-2">派閥</th>
                            <th class="px-3 py-2 text-right">重み</th>
                            <th class="px-3 py-2 text-right">支持点</th>
                            <th class="px-3 py-2 text-right">得票寄与</th>
                          </tr>
                        </thead>
                        <tbody class="divide-y divide-slate-800 bg-slate-900/60">
                          <For each={el().factions}>
                            {(f) => (
                              <tr>
                                <td class="px-3 py-2 font-semibold text-slate-200">
                                  {FACTION_NAMES[f.faction]}
                                </td>
                                <td class="px-3 py-2 text-right tabular-nums text-slate-300">{f.weight}</td>
                                <td class="px-3 py-2 text-right tabular-nums font-bold text-amber-300">
                                  {f.support}
                                </td>
                                <td class="px-3 py-2 text-right tabular-nums text-sky-300">
                                  {f.contribution.toFixed(1)}
                                </td>
                              </tr>
                            )}
                          </For>
                        </tbody>
                      </table>
                    </div>

                    <div class="mt-5 flex justify-end">
                      <button
                        type="button"
                        class="rounded-xl bg-amber-400 px-6 py-2.5 text-sm font-extrabold text-slate-950 hover:bg-amber-300"
                        onClick={() => {
                          setSelectedPerk(null);
                          setCardActionMode("none");
                          setTargetCardId(null);
                          game.dispatch({ type: "acknowledge_election" });
                        }}
                      >
                        {el().won ? "次任期の準備へ →" : "戦績画面へ →"}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </Show>

            {/* 4. Re-election Perk + Optional Card Upgrade/Remove */}
            <Show when={s().phase === "reelection_perk"}>
              <div
                class="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-sm"
                role="dialog"
                aria-modal="true"
                aria-label="再選特性とデッキ調整"
              >
                <div class="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-emerald-400/40 bg-slate-900 p-6 shadow-2xl">
                  <div class="text-xs font-bold uppercase tracking-wider text-emerald-300">再選報酬</div>
                  <h2 class="mt-1 text-xl font-extrabold text-slate-100">次任期の特性とデッキ調整</h2>

                  <div class="mt-4 grid gap-3 sm:grid-cols-2">
                    <For each={s().perks.options}>
                      {(perkId) => {
                        const def = PERKS[perkId];
                        return (
                          <button
                            type="button"
                            class={[
                              "rounded-xl border p-3.5 text-left transition",
                              selectedPerk() === perkId
                                ? "border-emerald-400 bg-emerald-500/15"
                                : "border-slate-700 bg-slate-950/70 hover:border-slate-500"
                            ]}
                            onClick={() => setSelectedPerk(perkId)}
                          >
                            <div class="text-sm font-bold text-emerald-200">{def.name}</div>
                            <p class="mt-1 text-xs text-slate-300">{def.description}</p>
                          </button>
                        );
                      }}
                    </For>
                  </div>

                  {/* Optional Upgrade or Remove */}
                  <div class="mt-5 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <span class="text-xs font-bold text-slate-200">
                        任意: 循環中のカード1枚を強化または除去
                      </span>
                      <div class="flex gap-1.5 text-xs">
                        {(["none", "upgrade", "remove"] as const).map((m) => (
                          <button
                            type="button"
                            class={[
                              "rounded-md px-2.5 py-1 font-semibold",
                              cardActionMode() === m
                                ? "bg-amber-400 text-slate-950"
                                : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                            ]}
                            onClick={() => {
                              setCardActionMode(m);
                              setTargetCardId(null);
                            }}
                          >
                            {m === "none" ? "調整しない" : m === "upgrade" ? "★ 1枚強化" : "🗑 1枚除去"}
                          </button>
                        ))}
                      </div>
                    </div>

                    <Show when={cardActionMode() !== "none"}>
                      <div class="mt-3 grid max-h-48 grid-cols-2 gap-1.5 overflow-y-auto sm:grid-cols-3">
                        <For
                          each={circulatingCards().filter((c) =>
                            cardActionMode() === "upgrade" ? !c.upgraded : true
                          )}
                        >
                          {(card) => (
                            <button
                              type="button"
                              class={[
                                "rounded-lg border p-2 text-left text-xs transition",
                                targetCardId() === card.instanceId
                                  ? "border-amber-400 bg-amber-500/20"
                                  : "border-slate-800 bg-slate-900 hover:border-slate-600"
                              ]}
                              onClick={() => setTargetCardId(card.instanceId)}
                            >
                              <div class="font-bold text-slate-100">
                                {CARDS[card.defId].name}
                                {card.upgraded ? "★" : ""}
                              </div>
                              <div class="mt-0.5 text-[10px] text-slate-400">
                                {cardActionMode() === "upgrade"
                                  ? CARDS[card.defId].upgraded.description
                                  : CARDS[card.defId].description}
                              </div>
                            </button>
                          )}
                        </For>
                      </div>
                    </Show>
                  </div>

                  <div class="mt-5 flex justify-end">
                    <button
                      type="button"
                      class="rounded-xl bg-emerald-400 px-6 py-2.5 text-sm font-extrabold text-slate-950 hover:bg-emerald-300 disabled:opacity-40"
                      disabled={
                        !selectedPerk() ||
                        (cardActionMode() !== "none" && targetCardId() === null)
                      }
                      onClick={() => {
                        const perkId = selectedPerk();
                        if (!perkId) return;
                        const mode = cardActionMode();
                        const cid = targetCardId();
                        game.dispatch({
                          type: "choose_perk",
                          perkId,
                          cardAction:
                            mode !== "none" && cid !== null ? { kind: mode, instanceId: cid } : undefined
                        });
                      }}
                    >
                      確定して次へ →
                    </button>
                  </div>
                </div>
              </div>
            </Show>

            {/* 5. Even-turn 3-Choice Card Reward */}
            <Show when={s().phase === "reward_select"}>
              <div
                class="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-sm"
                role="dialog"
                aria-modal="true"
                aria-label="カード報酬の選択"
              >
                <div class="w-full max-w-3xl rounded-2xl border border-amber-400/40 bg-slate-900 p-6 shadow-2xl">
                  <div class="text-xs font-bold uppercase tracking-wider text-amber-300">
                    偶数ターン報酬 (T{s().turn})
                  </div>
                  <h2 class="mt-1 text-2xl font-extrabold text-slate-100">行政カードを1枚獲得</h2>
                  <p class="mt-1 text-xs text-slate-400">
                    選んだカードは捨札に加わります。デッキを薄く保ちたい場合はスキップできます。
                  </p>

                  <div class="mt-5 grid gap-3 sm:grid-cols-3">
                    <For each={s().rewards.offer}>
                      {(defId) => {
                        const def = CARDS[defId];
                        return (
                          <button
                            type="button"
                            class="flex flex-col justify-between rounded-xl border border-slate-700 bg-slate-950/80 p-4 text-left transition hover:-translate-y-0.5 hover:border-amber-400 hover:bg-amber-500/10"
                            onClick={() => game.dispatch({ type: "choose_reward", defId })}
                          >
                            <div>
                              <div class="flex items-center justify-between text-[11px]">
                                <span class="rounded bg-slate-800 px-1.5 py-0.5 font-bold text-amber-300">
                                  {cardKindLabel(def.kind)}
                                </span>
                                <span class="font-semibold text-slate-300">
                                  💰{def.cost} / ⚡{def.ap}AP
                                </span>
                              </div>
                              <div class="mt-2 text-base font-bold text-slate-100">{def.name}</div>
                              <p class="mt-1.5 text-xs leading-relaxed text-slate-300">{def.description}</p>
                              <div class="mt-2 rounded bg-slate-900/90 px-2 py-1 text-[10px] text-slate-400">
                                強化後: {def.upgraded.description}
                              </div>
                            </div>
                            <div class="mt-4 text-right text-xs font-bold text-amber-300">
                              デッキに加える →
                            </div>
                          </button>
                        );
                      }}
                    </For>
                  </div>

                  <div class="mt-4 flex justify-end">
                    <button
                      type="button"
                      class="rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-700"
                      onClick={() => game.dispatch({ type: "choose_reward", defId: null })}
                    >
                      今回は見送る（スキップ）
                    </button>
                  </div>
                </div>
              </div>
            </Show>
          </>
        );
      }}
    </Show>
  );
}
