import { createSignal, For } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { CARDS, MAYOR_IDS, MAYORS, SCENARIO_IDS, SCENARIOS } from "../engine/index";
import type { MayorId, ScenarioId } from "../engine/types";
import { mayorPortraitUrl, useGame } from "../state/gameStore";

function randomSeedString(): string {
  return String(Math.floor(100000 + Math.random() * 900000));
}

export function NewRunPage() {
  const game = useGame();
  const navigate = useNavigate();

  const [scenarioId, setScenarioId] = createSignal<ScenarioId>("port_city");
  const [mayorId, setMayorId] = createSignal<MayorId>("developer");
  const [seed, setSeed] = createSignal<string>(randomSeedString());

  return (
    <main class="min-h-screen bg-gradient-to-b from-slate-950 via-[#0d162a] to-slate-950 px-4 py-8 text-slate-100">
      <div class="mx-auto max-w-5xl space-y-6">
        <div class="flex items-center justify-between">
          <div>
            <button
              type="button"
              class="text-xs font-semibold text-slate-400 hover:text-amber-300"
              onClick={() => navigate("/")}
            >
              ← ホームへ戻る
            </button>
            <h1 class="mt-1 text-2xl font-black text-white sm:text-3xl">新規ランの設定</h1>
          </div>
        </div>

        {/* 1. Scenario Selection */}
        <section class="space-y-3">
          <h2 class="text-xs font-bold uppercase tracking-wider text-amber-300">1. シナリオを選択</h2>
          <div class="grid gap-3 sm:grid-cols-2">
            <For each={SCENARIO_IDS}>
              {(sid) => {
                const def = SCENARIOS[sid];
                return (
                  <button
                    type="button"
                    class={[
                      "rounded-2xl border p-4 text-left transition",
                      scenarioId() === sid
                        ? "border-amber-400 bg-amber-500/15 shadow-lg shadow-amber-500/10"
                        : "border-slate-800 bg-slate-900/70 hover:border-slate-600"
                    ]}
                    onClick={() => setScenarioId(sid)}
                  >
                    <div class="flex items-center justify-between">
                      <span class="text-base font-bold text-slate-100">{def.name}</span>
                      <span class="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-amber-300">
                        初期資金 {def.startFunds}
                      </span>
                    </div>
                    <p class="mt-1.5 text-xs leading-relaxed text-slate-300">{def.description}</p>
                    <div class="mt-2.5 text-[11px] text-teal-300">
                      勝利条件: {def.victory.description}
                    </div>
                  </button>
                );
              }}
            </For>
          </div>
        </section>

        {/* 2. Mayor Selection */}
        <section class="space-y-3">
          <h2 class="text-xs font-bold uppercase tracking-wider text-amber-300">2. 市長を選択</h2>
          <div class="grid gap-3 sm:grid-cols-3">
            <For each={MAYOR_IDS}>
              {(mid) => {
                const def = MAYORS[mid];
                const repCard = CARDS[def.replacementCard];
                return (
                  <button
                    type="button"
                    class={[
                      "flex flex-col items-center rounded-2xl border p-4 text-center transition",
                      mayorId() === mid
                        ? "border-amber-400 bg-amber-500/15 shadow-lg shadow-amber-500/10"
                        : "border-slate-800 bg-slate-900/70 hover:border-slate-600"
                    ]}
                    onClick={() => setMayorId(mid)}
                  >
                    <img
                      src={mayorPortraitUrl(mid)}
                      alt={def.name}
                      class="h-28 w-28 rounded-xl object-contain"
                    />
                    <div class="mt-3 text-base font-bold text-slate-100">{def.name}</div>
                    <p class="mt-1 text-xs leading-relaxed text-slate-300">{def.description}</p>
                    <div class="mt-3 w-full rounded-lg bg-slate-950/80 px-2.5 py-1.5 text-[11px] text-amber-200">
                      固有カード: <strong>{repCard.name}</strong> (💰{repCard.cost} / ⚡{repCard.ap}AP)
                    </div>
                  </button>
                );
              }}
            </For>
          </div>
        </section>

        {/* 3. Seed & Start */}
        <section class="flex flex-wrap items-end justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <div class="flex flex-col gap-1.5">
            <label for="seed-input" class="text-xs font-bold uppercase tracking-wider text-amber-300">
              3. 地形・乱数シード（同じシードで完全再現可能）
            </label>
            <div class="flex items-center gap-2">
              <input
                id="seed-input"
                type="text"
                value={seed()}
                class="w-48 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 focus:border-amber-400 focus:outline-none"
                onInput={(e) => setSeed(e.currentTarget.value)}
              />
              <button
                type="button"
                class="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                onClick={() => setSeed(randomSeedString())}
              >
                🎲 ランダム
              </button>
            </div>
          </div>

          <button
            type="button"
            class="rounded-xl bg-gradient-to-r from-amber-400 to-orange-500 px-8 py-3 text-sm font-extrabold text-slate-950 shadow-lg shadow-amber-500/25 transition hover:from-amber-300 hover:to-orange-400"
            onClick={async () => {
              await game.startNewRun({
                seed: seed().trim() || randomSeedString(),
                scenarioId: scenarioId(),
                mayorId: mayorId()
              });
              navigate("/run");
            }}
          >
            この設定で就任する →
          </button>
        </section>
      </div>
    </main>
  );
}
