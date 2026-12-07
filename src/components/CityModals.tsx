import { createSignal, For, Show } from "solid-js";
import {
  BUILDINGS,
  CARDS,
  DISTRICTS,
  FACTION_IDS,
  FACTION_NAMES,
  FACTION_REWARD,
  FRIENDLY_SUPPORT,
  PLEDGES,
  SCENARIOS
} from "../engine/index";
import {
  buildingStatusLabel,
  cardKindLabel,
  productionIssueLabel,
  useGame
} from "../state/gameStore";

function formatSigned(n: number): string {
  return n > 0 ? `+${n}` : `${n}`;
}

export function CityModals() {
  const game = useGame();
  const [deckTab, setDeckTab] = createSignal<"draw" | "discard" | "policies" | "tech">("draw");

  return (
    <Show when={game.state()}>
      {(s) => (
        <>
          {/* 1. Last Settlement Breakdown & Causal Trace Modal */}
          <Show when={game.showSettlementModal() && s().lastReport}>
            {(rep) => (
              <div
                class="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
                role="dialog"
                aria-modal="true"
                aria-label="直近の半年決算"
              >
                <div class="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
                  <div class="flex items-center justify-between">
                    <div>
                      <div class="text-xs font-bold uppercase tracking-wider text-amber-300">
                        決算レポート · T{rep().turn}
                      </div>
                      <h2 class="mt-0.5 text-xl font-extrabold text-slate-100">半年決算の内訳と因果ログ</h2>
                    </div>
                    <button
                      type="button"
                      class="rounded-lg border border-slate-700 px-3 py-1 text-xs text-slate-300 hover:bg-slate-800"
                      onClick={() => game.setShowSettlementModal(false)}
                    >
                      閉じる
                    </button>
                  </div>

                  {/* Causal Trace Section */}
                  <Show when={rep().causes.length > 0}>
                    <div class="mt-4 space-y-2 rounded-xl border border-amber-400/30 bg-amber-500/10 p-3.5">
                      <div class="text-xs font-bold text-amber-300">🔍 原因の追跡（因果チェーン）</div>
                      <For each={rep().causes}>
                        {(c) => (
                          <div class="rounded-lg bg-slate-950/80 p-2.5 text-xs">
                            <div class="font-bold text-slate-100">{c.summary}</div>
                            <div class="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-amber-200">
                              <For each={c.chain}>
                                {(step, i) => (
                                  <>
                                    <Show when={i() > 0}>
                                      <span class="text-slate-500">←</span>
                                    </Show>
                                    <span class="rounded bg-slate-800 px-1.5 py-0.5">{step}</span>
                                  </>
                                )}
                              </For>
                            </div>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>

                  {/* Key Numerical Breakdown */}
                  <div class="mt-4 grid gap-3 sm:grid-cols-2">
                    <div class="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs">
                      <div class="font-bold text-amber-300">財政収支</div>
                      <dl class="mt-2 space-y-1">
                        <div class="flex justify-between">
                          <dt class="text-slate-400">税収 (就業{rep().employed})</dt>
                          <dd class="font-semibold text-emerald-300">+{rep().finance.tax}</dd>
                        </div>
                        <div class="flex justify-between">
                          <dt class="text-slate-400">地区加算</dt>
                          <dd class="font-semibold text-emerald-300">+{rep().finance.districtTax}</dd>
                        </div>
                        <div class="flex justify-between">
                          <dt class="text-slate-400">輸出収入 ({rep().exports.sold}個)</dt>
                          <dd class="font-semibold text-emerald-300">+{rep().finance.exportRevenue}</dd>
                        </div>
                        <Show when={rep().finance.policyIncome !== 0}>
                          <div class="flex justify-between">
                            <dt class="text-slate-400">政策補正</dt>
                            <dd class="font-semibold text-emerald-300">
                              {formatSigned(rep().finance.policyIncome)}
                            </dd>
                          </div>
                        </Show>
                        <div class="flex justify-between">
                          <dt class="text-slate-400">維持費合計</dt>
                          <dd class="font-semibold text-rose-300">-{rep().finance.upkeep}</dd>
                        </div>
                        <Show when={rep().finance.loanRepayment > 0}>
                          <div class="flex justify-between">
                            <dt class="text-slate-400">緊急融資返済</dt>
                            <dd class="font-semibold text-rose-300">-{rep().finance.loanRepayment}</dd>
                          </div>
                        </Show>
                        <div class="flex justify-between border-t border-slate-800 pt-1.5 font-bold">
                          <dt class="text-slate-200">純収支 / 期末資金</dt>
                          <dd class={rep().finance.delta >= 0 ? "text-emerald-300" : "text-rose-300"}>
                            {formatSigned(rep().finance.delta)} （残 {rep().finance.fundsEnd}）
                          </dd>
                        </div>
                      </dl>
                    </div>

                    <div class="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs">
                      <div class="font-bold text-sky-300">インフラ・移住・環境</div>
                      <dl class="mt-2 space-y-1">
                        <div class="flex justify-between">
                          <dt class="text-slate-400">電力 (需/供)</dt>
                          <dd class={rep().power.blackout ? "font-bold text-rose-300" : "text-yellow-300"}>
                            {rep().power.demand} / {rep().power.supply}
                            {rep().power.blackout ? " (停電!)" : ""}
                          </dd>
                        </div>
                        <div class="flex justify-between">
                          <dt class="text-slate-400">食料 (生産/消費/不足)</dt>
                          <dd class={rep().food.shortage > 0 ? "font-bold text-rose-300" : "text-lime-300"}>
                            +{rep().food.produced} / -{rep().food.required} (不足{rep().food.shortage})
                          </dd>
                        </div>
                        <div class="flex justify-between">
                          <dt class="text-slate-400">移住</dt>
                          <dd class="text-slate-200">
                            {rep().populationStart} → {rep().populationEnd}（{rep().migration.reason}）
                          </dd>
                        </div>
                        <div class="flex justify-between">
                          <dt class="text-slate-400">公害</dt>
                          <dd class="text-amber-300">
                            {rep().pollution.previous} → {rep().pollution.next}（自然回復-{rep().pollution.recovery}・公園-{rep().pollution.parks}）
                          </dd>
                        </div>
                        <div class="flex justify-between">
                          <dt class="text-slate-400">幸福度 / 渋滞 / 支持率</dt>
                          <dd class="text-slate-200">
                            {rep().happiness} / {rep().congestion} / {rep().supportDisplay.toFixed(1)}%
                          </dd>
                        </div>
                      </dl>
                    </div>
                  </div>

                  {/* Facility Status Table */}
                  <div class="mt-4 overflow-hidden rounded-xl border border-slate-800">
                    <table class="w-full text-left text-xs">
                      <thead class="bg-slate-950 text-slate-400">
                        <tr>
                          <th class="px-3 py-2">施設</th>
                          <th class="px-3 py-2">座標</th>
                          <th class="px-3 py-2">稼働</th>
                          <th class="px-3 py-2">備考 / 停止理由</th>
                        </tr>
                      </thead>
                      <tbody class="divide-y divide-slate-800 bg-slate-900/50">
                        <For each={rep().buildings}>
                          {(b) => (
                            <tr>
                              <td class="px-3 py-1.5 font-semibold text-slate-200">
                                {BUILDINGS[b.defId].name} #{b.id}
                              </td>
                              <td class="px-3 py-1.5 font-mono text-slate-400">
                                ({b.x},{b.y})
                              </td>
                              <td class="px-3 py-1.5">
                                <span
                                  class={[
                                    "rounded px-1.5 py-0.5 text-[11px] font-semibold",
                                    b.status === "active"
                                      ? "bg-emerald-500/20 text-emerald-300"
                                      : "bg-rose-500/20 text-rose-300"
                                  ]}
                                >
                                  {buildingStatusLabel(b.status)}
                                </span>
                              </td>
                              <td class="px-3 py-1.5 text-slate-300">
                                {productionIssueLabel(b.issue) ?? (b.note || "—")}
                              </td>
                            </tr>
                          )}
                        </For>
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </Show>

          {/* 2. Parliament & Factions Modal */}
          <Show when={game.showParliamentModal()}>
            <div
              class="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
              role="dialog"
              aria-modal="true"
              aria-label="議会・派閥と公約"
            >
              <div class="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
                <div class="flex items-center justify-between">
                  <div>
                    <div class="text-xs font-bold uppercase tracking-wider text-indigo-300">
                      第{s().term.index}期 議会状況
                    </div>
                    <h2 class="mt-0.5 text-xl font-extrabold text-slate-100">5派閥の勢力・支持点と公約</h2>
                  </div>
                  <button
                    type="button"
                    class="rounded-lg border border-slate-700 px-3 py-1 text-xs text-slate-300 hover:bg-slate-800"
                    onClick={() => game.setShowParliamentModal(false)}
                  >
                    閉じる
                  </button>
                </div>

                {/* Term Goal & Pledge */}
                <div class="mt-4 grid gap-3 sm:grid-cols-2 text-xs">
                  <div class="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                    <div class="font-bold text-sky-300">任期目標</div>
                    <p class="mt-1 text-slate-200">
                      {SCENARIOS[s().scenarioId].termGoals[Math.min(3, s().term.index - 1)].description}
                    </p>
                  </div>
                  <div class="rounded-xl border border-amber-400/30 bg-amber-500/10 p-3">
                    <div class="font-bold text-amber-300">選択中の公約</div>
                    <Show
                      when={s().term.pledge}
                      fallback={<p class="mt-1 text-slate-400">未選択</p>}
                    >
                      {(pid) => (
                        <p class="mt-1 text-slate-100">
                          <strong>{PLEDGES[pid()].name}</strong>: {PLEDGES[pid()].description}
                        </p>
                      )}
                    </Show>
                  </div>
                </div>

                {/* Factions List */}
                <div class="mt-4 space-y-2.5">
                  <For each={FACTION_IDS}>
                    {(fid) => {
                      const fState = () => s().factions[fid];
                      const totalWeight = () =>
                        FACTION_IDS.reduce((acc, id) => acc + s().factions[id].weight, 0);
                      const sharePct = () =>
                        totalWeight() > 0 ? (fState().weight / totalWeight()) * 100 : 20;
                      const friendly = () => fState().support >= FRIENDLY_SUPPORT;
                      const lastFactionRep = () =>
                        s().lastReport?.factions.find((r) => r.faction === fid) ?? null;

                      return (
                        <div class="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs">
                          <div class="flex flex-wrap items-center justify-between gap-2">
                            <div class="flex items-center gap-2">
                              <span class="text-sm font-bold text-slate-100">{FACTION_NAMES[fid]}</span>
                              <span class="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                                議席比 {sharePct().toFixed(1)}% (重み {fState().weight})
                              </span>
                              <Show when={friendly()}>
                                <span class="rounded bg-emerald-500/20 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                                  ★友好（報酬: {CARDS[FACTION_REWARD[fid]].name}）
                                </span>
                              </Show>
                            </div>
                            <span
                              class={[
                                "text-base font-black tabular-nums",
                                fState().support >= 55
                                  ? "text-emerald-300"
                                  : fState().support >= 45
                                    ? "text-amber-300"
                                    : "text-rose-300"
                              ]}
                            >
                              支持 {fState().support}
                            </span>
                          </div>
                          <div class="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                            <div
                              class={[
                                "h-full rounded-full transition-all",
                                fState().support >= 55
                                  ? "bg-emerald-400"
                                  : fState().support >= 45
                                    ? "bg-amber-400"
                                    : "bg-rose-400"
                              ]}
                              style={{ width: `${Math.max(0, Math.min(100, fState().support))}%` }}
                            />
                          </div>
                          <Show when={lastFactionRep()}>
                            {(lr) => (
                              <div class="mt-2 flex flex-wrap gap-1.5 text-[11px] text-slate-400">
                                <For each={lr().breakdown}>
                                  {(line) => (
                                    <span class="rounded bg-slate-900 px-1.5 py-0.5">
                                      {line.label}: {formatSigned(line.value)}
                                    </span>
                                  )}
                                </For>
                              </div>
                            )}
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </div>
            </div>
          </Show>

          {/* 3. Deck, Policies, Tech Book & Districts Modal */}
          <Show when={game.showDeckModal()}>
            <div
              class="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
              role="dialog"
              aria-modal="true"
              aria-label="山札・政策・技術帳"
            >
              <div class="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
                <div class="flex items-center justify-between">
                  <h2 class="text-xl font-extrabold text-slate-100">行政デッキ・施行政策・技術帳</h2>
                  <button
                    type="button"
                    class="rounded-lg border border-slate-700 px-3 py-1 text-xs text-slate-300 hover:bg-slate-800"
                    onClick={() => game.setShowDeckModal(false)}
                  >
                    閉じる
                  </button>
                </div>

                <div class="mt-4 flex flex-wrap gap-1.5 text-xs">
                  {(
                    [
                      ["draw", `山札 (${s().cards.drawPile.length})`],
                      ["discard", `捨札 (${s().cards.discardPile.length})`],
                      ["policies", `施行中の政策 (${s().cards.activePolicies.length})`],
                      ["tech", `技術帳 (${s().techBook.length})`]
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      type="button"
                      class={[
                        "rounded-lg px-3 py-1.5 font-bold",
                        deckTab() === id
                          ? "bg-amber-400 text-slate-950"
                          : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                      ]}
                      onClick={() => setDeckTab(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div class="mt-4">
                  <Show when={deckTab() === "draw" || deckTab() === "discard"}>
                    <div class="grid gap-2 sm:grid-cols-2">
                      <For
                        each={
                          deckTab() === "draw" ? s().cards.drawPile : s().cards.discardPile
                        }
                        fallback={<p class="text-xs text-slate-500">カードがありません。</p>}
                      >
                        {(c) => (
                          <div class="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 text-xs">
                            <div class="flex items-center justify-between">
                              <span class="font-bold text-slate-100">
                                {CARDS[c.defId].name}
                                {c.upgraded ? "★" : ""}
                              </span>
                              <span class="text-slate-400">{cardKindLabel(CARDS[c.defId].kind)}</span>
                            </div>
                            <p class="mt-1 text-[11px] text-slate-400">
                              {c.upgraded ? CARDS[c.defId].upgraded.description : CARDS[c.defId].description}
                            </p>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>

                  <Show when={deckTab() === "policies"}>
                    <div class="space-y-2">
                      <For
                        each={s().cards.activePolicies}
                        fallback={<p class="text-xs text-slate-500">現在施行中の政策はありません。</p>}
                      >
                        {(ap) => (
                          <div class="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-3 text-xs">
                            <div>
                              <div class="font-bold text-emerald-200">{CARDS[ap.card.defId].name}</div>
                              <div class="text-slate-300">{CARDS[ap.card.defId].description}</div>
                            </div>
                            <span class="rounded bg-emerald-500/20 px-2 py-0.5 font-bold text-emerald-200">
                              残 {ap.remainingSettlements} 決算
                            </span>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>

                  <Show when={deckTab() === "tech"}>
                    <div class="space-y-3 text-xs">
                      <div>
                        <div class="font-bold text-cyan-300">習得済み技術</div>
                        <div class="mt-1.5 space-y-1.5">
                          <For
                            each={s().techBook}
                            fallback={<p class="text-slate-500">まだ技術は登録されていません。</p>}
                          >
                            {(tid) => (
                              <div class="rounded-lg border border-cyan-500/30 bg-cyan-950/20 p-2.5">
                                <div class="font-bold text-cyan-200">{CARDS[tid].name}</div>
                                <div class="text-slate-300">{CARDS[tid].description}</div>
                              </div>
                            )}
                          </For>
                        </div>
                      </div>
                      <div>
                        <div class="font-bold text-teal-300">これまでに成立した地区（履歴）</div>
                        <div class="mt-1.5 flex flex-wrap gap-1.5">
                          <For
                            each={s().everFormedDistricts}
                            fallback={<p class="text-slate-500">まだ地区は成立していません。</p>}
                          >
                            {(did) => (
                              <span class="rounded bg-teal-500/20 px-2 py-1 font-semibold text-teal-200">
                                ✦ {DISTRICTS[did].name}
                              </span>
                            )}
                          </For>
                        </div>
                      </div>
                    </div>
                  </Show>
                </div>
              </div>
            </div>
          </Show>

          {/* 4. Accessible DOM Coordinate Grid & Facility List */}
          <Show when={game.showAccessibleMap()}>
            <div
              class="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-sm"
              role="dialog"
              aria-modal="true"
              aria-label="座標一覧・キーボード操作マップ"
            >
              <div class="max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-teal-400/40 bg-slate-900 p-5 shadow-2xl">
                <div class="flex items-center justify-between gap-2">
                  <div>
                    <h2 class="text-lg font-extrabold text-teal-200">
                      ⊞ 座標マップ & 施設一覧（キーボード・読み上げ対応）
                    </h2>
                    <p class="text-xs text-slate-400">
                      緑枠は現在選択中の建設/道路/堤防の有効候補マスです。クリックまたはEnterで仮置き/選択できます。
                    </p>
                  </div>
                  <button
                    type="button"
                    class="rounded-lg border border-slate-700 px-3 py-1 text-xs text-slate-300 hover:bg-slate-800"
                    onClick={() => game.setShowAccessibleMap(false)}
                  >
                    閉じる
                  </button>
                </div>

                <div
                  class="mt-4 grid grid-cols-12 gap-1"
                  role="grid"
                  aria-label="12かける12都市盤面"
                >
                  <For each={s().map.tiles}>
                    {(tile) => {
                      const isValid = () =>
                        game
                          .validTargetCoords()
                          .some((c) => c.x === tile.x && c.y === tile.y);
                      const isSelected = () =>
                        game.selectedTile()?.x === tile.x && game.selectedTile()?.y === tile.y;
                      const shortLabel = () => {
                        if (tile.building) return BUILDINGS[tile.building.defId].name.slice(0, 2);
                        if (tile.hasRoad) return "道";
                        if (tile.terrain === "ore") return "鉱";
                        if (tile.terrain === "waterfront") return "水";
                        return "・";
                      };
                      const fullAria = () => {
                        const b = tile.building ? BUILDINGS[tile.building.defId].name : tile.hasRoad ? "道路" : "空き地";
                        const terr = tile.terrain === "ore" ? "鉱床" : tile.terrain === "waterfront" ? "水際" : "平地";
                        return `座標 ${tile.x}, ${tile.y} ${terr} ${b}${isValid() ? " 配置候補" : ""}`;
                      };

                      return (
                        <button
                          type="button"
                          aria-label={fullAria()}
                          class={[
                            "flex aspect-square flex-col items-center justify-center rounded border text-[10px] font-bold transition",
                            isSelected()
                              ? "border-amber-400 bg-amber-500/30 text-amber-100"
                              : isValid()
                                ? "border-emerald-400 bg-emerald-500/25 text-emerald-100 hover:bg-emerald-500/40"
                                : tile.building
                                  ? "border-slate-700 bg-slate-800 text-slate-100 hover:border-slate-500"
                                  : tile.terrain === "waterfront"
                                    ? "border-teal-900 bg-teal-950/60 text-teal-300"
                                    : tile.terrain === "ore"
                                      ? "border-amber-900/60 bg-stone-900 text-amber-300"
                                      : "border-slate-800 bg-slate-950/60 text-slate-500"
                          ]}
                          onClick={() => {
                            game.handleTileInteract({ x: tile.x, y: tile.y });
                            if (game.pendingConfirmTile()) {
                              game.setShowAccessibleMap(false);
                            }
                          }}
                        >
                          <span>{shortLabel()}</span>
                        </button>
                      );
                    }}
                  </For>
                </div>

                {/* Quick facility list */}
                <div class="mt-4">
                  <div class="text-xs font-bold text-slate-300">設置済み施設一覧</div>
                  <div class="mt-2 flex flex-wrap gap-1.5">
                    <For each={s().map.tiles.filter((t) => t.building !== null)}>
                      {(t) => (
                        <button
                          type="button"
                          class="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200 hover:border-amber-400"
                          onClick={() => {
                            game.setSelectedTile({ x: t.x, y: t.y });
                            game.setShowAccessibleMap(false);
                          }}
                        >
                          {BUILDINGS[t.building!.defId].name} ({t.x},{t.y}) ·{" "}
                          {buildingStatusLabel(t.building!.lastStatus)}
                        </button>
                      )}
                    </For>
                  </div>
                </div>
              </div>
            </div>
          </Show>
        </>
      )}
    </Show>
  );
}
