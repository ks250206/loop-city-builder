/**
 * Loop City city renderer entry point.
 *
 * `createCityRenderer` starts the `@pixi/3d` diorama renderer and, if 3D can't run on this
 * device (no WebGL2/WebGPU, driver or shader failure …), reports
 * `onModeChange('2d-fallback', reason)` and starts the 2D isometric renderer instead. Both
 * implement the same `CityRendererHandle`.
 *
 * Append `?renderer=2d` to the page URL (or set localStorage `loopcity.renderer = "2d"`) to
 * force the fallback for testing.
 */
import type { CityRendererHandle, CityRendererOptions } from "./types.ts";

export type {
  CityRendererCallbacks,
  CityRendererHandle,
  CityRendererOptions,
  HighlightOverlay,
  RenderMode,
} from "./types.ts";

function forced2D(): boolean {
  try {
    const search = `${globalThis.location?.search ?? ""}${globalThis.location?.hash ?? ""}`;
    if (/[?&]renderer=2d\b/.test(search)) return true;
    return globalThis.localStorage?.getItem("loopcity.renderer") === "2d";
  } catch {
    return false;
  }
}

function webgl2Available(): boolean {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export async function createCityRenderer(options: CityRendererOptions): Promise<CityRendererHandle> {
  let reason: string;
  if (forced2D()) {
    reason = "2D renderer forced by settings";
  } else if (!webgl2Available()) {
    reason = "WebGL2 is not available on this device";
  } else {
    try {
      const { CityRenderer3D } = await import("./CityRenderer3D.ts");
      const renderer = await CityRenderer3D.create(options);
      options.callbacks?.onModeChange?.("3d");
      return renderer;
    } catch (err) {
      reason = err instanceof Error ? err.message : String(err);
      console.warn("[Loop City] 3D renderer unavailable, using 2D fallback:", err);
    }
  }
  // leave the container clean for the fallback (only a canvas a failed 3D start left behind)
  for (const el of Array.from(options.container.querySelectorAll('canvas[aria-label="Loop City 3D map"]'))) el.remove();
  options.callbacks?.onModeChange?.("2d-fallback", reason);
  const { CityRenderer2D } = await import("./CityRenderer2D.ts");
  return CityRenderer2D.create(options);
}
