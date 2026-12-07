import { createEffect, createSignal, onSettled, Show } from "solid-js";
import { CARDS } from "../engine/index";
import { createCityRenderer } from "../renderer/index";
import type { CityRendererHandle, HighlightOverlay } from "../renderer/index";
import { useGame } from "../state/gameStore";

export function CityCanvasViewport() {
  const game = useGame();
  let containerEl: HTMLDivElement | undefined;
  const [rendererReady, setRendererReady] = createSignal(false);
  const [initError, setInitError] = createSignal<string | null>(null);
  let handle: CityRendererHandle | null = null;

  onSettled(() => {
    let cancelled = false;
    const el = containerEl;
    if (!el) return;

    void createCityRenderer({
      container: el,
      reducedMotion: game.reducedMotion(),
      callbacks: {
        onTileHover: (coord) => game.setHoveredTile(coord),
        onTileClick: (coord) => game.handleTileInteract(coord),
        onModeChange: (mode) => game.setRenderMode(mode)
      }
    })
      .then((r) => {
        if (cancelled) {
          r.destroy();
          return;
        }
        handle = r;
        game.setRenderMode(r.getRenderMode());
        setRendererReady(true);
        const s = game.state();
        if (s) r.updateState(s);
      })
      .catch((err) => {
        if (!cancelled) {
          setInitError(err instanceof Error ? err.message : String(err));
        }
      });

    return () => {
      cancelled = true;
      if (handle) {
        handle.destroy();
        handle = null;
      }
      setRendererReady(false);
    };
  });

  // Sync game state -> renderer
  createEffect(
    () => ({ ready: rendererReady(), s: game.state() }),
    ({ ready, s }) => {
      if (ready && handle && s) {
        handle.updateState(s);
      }
    }
  );

  // Sync overlay (valid targets, hovered, selected, ghost building/road/floodwall, adjacent)
  createEffect(
    () => {
      const ready = rendererReady();
      const s = game.state();
      const validTargets = game.validTargetCoords();
      const hoveredTile = game.hoveredTile();
      const selectedTile = game.selectedTile();
      const pending = game.pendingConfirmTile();
      const card = game.selectedCard();
      const tool = game.toolMode();
      const prev = game.placementPreview();
      return { ready, s, validTargets, hoveredTile, selectedTile, pending, card, tool, prev };
    },
    ({ ready, s, validTargets, hoveredTile, selectedTile, pending, card, tool, prev }) => {
      if (!ready || !handle || !s) return;
      const ghostCoord = pending ?? hoveredTile;
      const overlay: HighlightOverlay = {
        validTargets,
        hoveredTile,
        selectedTile,
        adjacentHighlight: prev?.adjacentTiles.map((t) => ({ x: t.x, y: t.y })) ?? []
      };

      if (ghostCoord && card && CARDS[card.defId].kind === "construction" && CARDS[card.defId].building) {
        overlay.ghostBuilding = {
          x: ghostCoord.x,
          y: ghostCoord.y,
          defId: CARDS[card.defId].building!,
          valid: Boolean(prev?.valid),
          upgraded: card.upgraded
        };
      } else if (ghostCoord && tool === "road") {
        overlay.ghostRoad = {
          x: ghostCoord.x,
          y: ghostCoord.y,
          valid: Boolean(prev?.valid)
        };
      } else if (ghostCoord && tool === "floodwall") {
        overlay.ghostFloodwall = {
          x: ghostCoord.x,
          y: ghostCoord.y,
          valid: Boolean(prev?.valid)
        };
      }

      handle.updateOverlay(overlay);
    }
  );

  // Settlement visual pulse
  createEffect(
    () => ({ ready: rendererReady(), pulse: game.lastSettlementPulse() }),
    ({ ready, pulse }) => {
      if (ready && handle && pulse) {
        handle.playSettlementPulse(pulse.report);
      }
    }
  );

  // Reduced motion & speed
  createEffect(
    () => ({ ready: rendererReady(), reduced: game.reducedMotion(), speed: game.autoPlaySpeed() }),
    ({ ready, reduced, speed }) => {
      if (ready && handle) {
        handle.setReducedMotion(reduced);
        handle.setSimulationSpeed(speed === 0 ? 1 : speed);
      }
    }
  );

  return (
    <div class="relative h-full w-full overflow-hidden bg-[#0b1324]">
      <div
        ref={(el) => {
          containerEl = el;
        }}
        class="h-full w-full cursor-grab active:cursor-grabbing"
        aria-label="Loop City 3D都市マップ（ドラッグで回転・スクロールで拡縮・クリックでマス選択）"
      />

      {/* Loading / Error overlay */}
      <Show when={!rendererReady() && !initError()}>
        <div class="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/70 text-sm text-amber-200">
          都市ジオラマを描画中…
        </div>
      </Show>
      <Show when={initError()}>
        {(err) => (
          <div class="absolute inset-4 flex flex-col items-center justify-center rounded-xl border border-rose-500/40 bg-slate-950/90 p-6 text-center text-xs text-rose-200">
            <div class="font-bold">マップ描画の初期化に失敗しました</div>
            <div class="mt-1 text-slate-400">{err()}</div>
            <button
              type="button"
              class="mt-3 rounded-lg bg-teal-500 px-3 py-1.5 font-bold text-slate-950"
              onClick={() => game.setShowAccessibleMap(true)}
            >
              座標一覧マップで続行する
            </button>
          </div>
        )}
      </Show>

      {/* Camera & Mode Controls */}
      <div class="absolute left-3 top-3 flex items-center gap-1 rounded-xl border border-slate-700/80 bg-slate-950/80 p-1 text-xs backdrop-blur-md">
        <span
          class={[
            "rounded-md px-2 py-1 font-mono text-[10px] font-bold uppercase",
            game.renderMode() === "3d"
              ? "bg-teal-500/20 text-teal-200"
              : "bg-amber-500/20 text-amber-200"
          ]}
        >
          {game.renderMode() === "3d" ? "3D" : "2D"}
        </span>
        <button
          type="button"
          class="rounded-md px-2 py-1 text-slate-200 hover:bg-slate-800"
          title="左回転"
          aria-label="カメラを左回転"
          onClick={() => handle?.rotateCamera(-Math.PI / 6)}
        >
          ↺
        </button>
        <button
          type="button"
          class="rounded-md px-2 py-1 text-slate-200 hover:bg-slate-800"
          title="右回転"
          aria-label="カメラを右回転"
          onClick={() => handle?.rotateCamera(Math.PI / 6)}
        >
          ↻
        </button>
        <button
          type="button"
          class="rounded-md px-2 py-1 text-slate-200 hover:bg-slate-800"
          title="拡大"
          aria-label="拡大"
          onClick={() => handle?.zoomIn()}
        >
          ＋
        </button>
        <button
          type="button"
          class="rounded-md px-2 py-1 text-slate-200 hover:bg-slate-800"
          title="縮小"
          aria-label="縮小"
          onClick={() => handle?.zoomOut()}
        >
          −
        </button>
        <button
          type="button"
          class="rounded-md px-2 py-1 text-slate-300 hover:bg-slate-800"
          title="視点リセット"
          onClick={() => handle?.resetCamera()}
        >
          視点戻す
        </button>
      </div>

      {/* Hovered Coordinate Pill */}
      <Show when={game.hoveredTile()}>
        {(coord) => (
          <div class="pointer-events-none absolute bottom-3 left-3 rounded-lg border border-slate-700/80 bg-slate-950/85 px-2.5 py-1 font-mono text-xs text-slate-200 backdrop-blur-md">
            ({coord().x}, {coord().y})
          </div>
        )}
      </Show>
    </div>
  );
}
