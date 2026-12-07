import { createEffect, createSignal, onSettled, Show } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { CARDS, MAP_SIZE } from "../engine/index";
import { useGame } from "../state/gameStore";
import { TopHud } from "../components/TopHud";
import { CityCanvasViewport } from "../components/CityCanvasViewport";
import { TileInspector } from "../components/TileInspector";
import { CardHand } from "../components/CardHand";
import { PhaseModals } from "../components/PhaseModals";
import { CityModals } from "../components/CityModals";

export function CityPage() {
  const game = useGame();
  const navigate = useNavigate();
  const [mobilePanel, setMobilePanel] = createSignal<"map" | "inspector">("map");

  // Auto-resume saved run if user refreshed on #/run (without unlocking AudioContext on non-gesture)
  createEffect(
    () => ({ s: game.state(), status: game.savedRunStatus() }),
    ({ s, status }) => {
      if (!s && status === "ready") {
        void game.resumeSavedRun({ unlockAudio: false });
      }
    }
  );

  // Navigate to result page when run ends (replace history so Back leaves result screen cleanly)
  createEffect(
    () => game.state()?.ended ?? null,
    (ended) => {
      if (ended) {
        navigate("/result", { replace: true });
      }
    }
  );

  // Auto-advance timer (pauses automatically on modals or non-planning phases)
  createEffect(
    () => ({
      speed: game.autoPlaySpeed(),
      phase: game.state()?.phase ?? null,
      modalOpen:
        game.showSettlementModal() ||
        game.showParliamentModal() ||
        game.showDeckModal() ||
        game.showAccessibleMap()
    }),
    ({ speed, phase, modalOpen }) => {
      if (speed === 0 || phase !== "planning" || modalOpen) return;
      const ms = speed === 2 ? 900 : 1800;
      const timer = setInterval(() => {
        const cur = game.state();
        if (!cur || cur.phase !== "planning") {
          game.setAutoPlaySpeed(0);
          return;
        }
        game.dispatch({ type: "advance_turn" }, { expectedTurn: cur.turn });
      }, ms);
      return () => clearInterval(timer);
    }
  );

  // Keyboard shortcuts (cards 1-6, arrows, Enter stage/confirm, Escape cancel)
  onSettled(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      const s = game.state();
      if (!s) return;

      const infoModalOpen =
        game.showSettlementModal() ||
        game.showParliamentModal() ||
        game.showDeckModal() ||
        game.showAccessibleMap();

      if (e.key === "Escape") {
        if (game.showSettlementModal()) game.setShowSettlementModal(false);
        else if (game.showParliamentModal()) game.setShowParliamentModal(false);
        else if (game.showDeckModal()) game.setShowDeckModal(false);
        else if (game.showAccessibleMap()) game.setShowAccessibleMap(false);
        else game.cancelSelection();
        return;
      }

      // Never fire board/card shortcuts while a dialog/modal is active
      if (infoModalOpen) return;
      if (s.phase !== "planning" && s.phase !== "discard_select") return;

      if (e.key >= "1" && e.key <= "6") {
        const idx = Number(e.key) - 1;
        const card = s.cards.hand[idx];
        if (card) {
          e.preventDefault();
          game.selectCard(card.instanceId);
        }
        return;
      }

      if (e.key === "Enter" && s.phase === "planning") {
        // Don't hijack Enter when user explicitly focused a button/link
        if (e.target instanceof HTMLButtonElement || e.target instanceof HTMLAnchorElement) {
          return;
        }
        const card = game.selectedCard();
        if (card && CARDS[card.defId].kind !== "construction") {
          e.preventDefault();
          game.dispatch({ type: "play_card", instanceId: card.instanceId });
          return;
        }
        const isPlacementMode =
          (card !== null && CARDS[card.defId].kind === "construction") || game.toolMode() !== "none";
        if (isPlacementMode) {
          const cursor = game.selectedTile() ?? game.hoveredTile();
          const pending = game.pendingConfirmTile();
          if (cursor && pending && cursor.x === pending.x && cursor.y === pending.y) {
            e.preventDefault();
            game.confirmPendingPlacement();
            return;
          }
          if (cursor) {
            e.preventDefault();
            game.stagePlacementTile(cursor);
            return;
          }
        }
      }

      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
        e.preventDefault();
        const cur = game.selectedTile() ?? s.map.townHall;
        const dx = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        const dy = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
        const nx = Math.max(0, Math.min(MAP_SIZE - 1, cur.x + dx));
        const ny = Math.max(0, Math.min(MAP_SIZE - 1, cur.y + dy));
        game.setSelectedTile({ x: nx, y: ny });
        game.setHoveredTile({ x: nx, y: ny });
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  return (
    <Show
      when={game.state()}
      fallback={
        <main class="flex min-h-screen flex-col items-center justify-center bg-slate-950 p-6 text-center text-slate-200">
          <h1 class="text-xl font-bold text-amber-300">進行中の都市が見つかりません</h1>
          <p class="mt-2 text-xs text-slate-400">新しいランを開始するか、ホームからセーブを確認してください。</p>
          <div class="mt-4 flex gap-3">
            <button
              type="button"
              class="rounded-xl bg-amber-400 px-5 py-2.5 text-sm font-bold text-slate-950"
              onClick={() => navigate("/new")}
            >
              新規ランを始める
            </button>
            <button
              type="button"
              class="rounded-xl border border-slate-700 px-5 py-2.5 text-sm text-slate-200"
              onClick={() => navigate("/")}
            >
              ホームへ
            </button>
          </div>
        </main>
      }
    >
      <div class="flex h-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
        <TopHud />

        {/* Toast notifications */}
        <Show when={game.lastError() || game.lastNotice()}>
          <div class="pointer-events-none fixed left-1/2 top-24 z-30 flex -translate-x-1/2 flex-col gap-1.5 px-4">
            <Show when={game.lastError()}>
              {(err) => (
                <div
                  role="alert"
                  class="rounded-lg border border-rose-400/70 bg-rose-950/95 px-4 py-2 text-xs font-bold text-rose-100 shadow-xl"
                >
                  ✕ {err()}
                </div>
              )}
            </Show>
            <Show when={game.lastNotice()}>
              {(msg) => (
                <div
                  role="status"
                  class="rounded-lg border border-amber-400/60 bg-slate-900/95 px-4 py-2 text-xs font-semibold text-amber-200 shadow-xl"
                >
                  ✦ {msg()}
                </div>
              )}
            </Show>
          </div>
        </Show>

        {/* Mobile view switch */}
        <div class="flex border-b border-slate-800 bg-slate-950 px-3 py-1.5 text-xs lg:hidden">
          <button
            type="button"
            class={[
              "flex-1 rounded-md py-1 font-bold",
              mobilePanel() === "map" ? "bg-amber-400 text-slate-950" : "text-slate-400"
            ]}
            onClick={() => setMobilePanel("map")}
          >
            🏙 都市マップ
          </button>
          <button
            type="button"
            class={[
              "flex-1 rounded-md py-1 font-bold",
              mobilePanel() === "inspector" ? "bg-amber-400 text-slate-950" : "text-slate-400"
            ]}
            onClick={() => setMobilePanel("inspector")}
          >
            📋 施設・公約・危機
          </button>
        </div>

        {/* Center: 3D Map + Side Inspector */}
        <div class="relative flex min-h-0 flex-1 overflow-hidden">
          <div
            class={[
              "relative min-h-0 flex-1",
              mobilePanel() === "map" ? "block" : "hidden lg:block"
            ]}
          >
            <CityCanvasViewport />
          </div>
          <div
            class={[
              "min-h-0 w-full shrink-0 lg:w-80 xl:w-96",
              mobilePanel() === "inspector" ? "block" : "hidden lg:block"
            ]}
          >
            <TileInspector />
          </div>
        </div>

        <CardHand />
        <PhaseModals />
        <CityModals />
      </div>
    </Show>
  );
}
