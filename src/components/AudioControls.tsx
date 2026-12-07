import { createSignal, onSettled } from "solid-js";
import { soundEngine } from "../audio/index";
import { useGame } from "../state/gameStore";

export function AudioControls() {
  const game = useGame();
  const [muted, setMuted] = createSignal(soundEngine.isMuted());
  const [ambient, setAmbient] = createSignal(soundEngine.isAmbientEnabled());
  const [sfxVol, setSfxVol] = createSignal(soundEngine.getSfxVolume());

  onSettled(() => {
    const sync = () => {
      setMuted(soundEngine.isMuted());
      setAmbient(soundEngine.isAmbientEnabled());
      setSfxVol(soundEngine.getSfxVolume());
    };
    return soundEngine.subscribe(sync);
  });

  return (
    <div class="flex flex-wrap items-center gap-1.5 text-xs">
      <button
        type="button"
        class={[
          "rounded-md border px-2 py-1 font-medium transition",
          muted()
            ? "border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-500"
            : "border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
        ]}
        aria-label={muted() ? "音声ミュート解除" : "音声ミュート"}
        onClick={() => {
          soundEngine.unlock();
          soundEngine.setMuted(!muted());
          if (muted()) soundEngine.playSfx("buttonClick");
        }}
      >
        {muted() ? "🔇 消音" : "🔊 音声"}
      </button>

      <button
        type="button"
        class={[
          "rounded-md border px-2 py-1 font-medium transition",
          ambient()
            ? "border-teal-400/50 bg-teal-500/15 text-teal-200 hover:bg-teal-500/25"
            : "border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-500"
        ]}
        aria-label="環境音BGM切替"
        onClick={() => {
          soundEngine.unlock();
          soundEngine.setAmbientEnabled(!ambient());
          soundEngine.playSfx("buttonClick");
        }}
      >
        {ambient() ? "🎵 BGM ON" : "🎵 BGM OFF"}
      </button>

      <label class="hidden items-center gap-1 text-slate-400 sm:flex" title="効果音ボリューム">
        <span class="sr-only">音量</span>
        <input
          type="range"
          min="0"
          max="1"
          step="0.05"
          value={sfxVol()}
          class="h-1.5 w-16 accent-amber-400"
          onInput={(e) => {
            soundEngine.unlock();
            soundEngine.setSfxVolume(Number(e.currentTarget.value));
          }}
        />
      </label>

      <button
        type="button"
        class={[
          "rounded-md border px-2 py-1 font-medium transition",
          game.reducedMotion()
            ? "border-sky-400/50 bg-sky-500/15 text-sky-200"
            : "border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-500"
        ]}
        aria-label="動きの軽減切替"
        title="動きの軽減（アニメーション停止）"
        onClick={() => {
          game.setReducedMotion(!game.reducedMotion());
          soundEngine.playSfx("buttonClick");
        }}
      >
        {game.reducedMotion() ? "静止表示" : "演出あり"}
      </button>
    </div>
  );
}
