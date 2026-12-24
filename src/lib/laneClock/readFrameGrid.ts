import { abortError, decodeFrameGrid, type DecodeOptions } from "./readFrameGridDecode";
import { isChromium, toPlayerGrid } from "./readFrameGridClock";
import { observePlayerClock, readFrameGridBySeeking } from "./readFrameGridPlayer";
import { unreadableVideo } from "./readFrameGridError";
import type { FrameGrid } from "./types";

/**
 * Read every source frame into a small upright grid, on the player's clock.
 * In a page this checks the clock against a private player and can fall back to
 * seeking. A worker has no player, so there it assumes the browser's convention.
 */
export async function readFrameGrid(source: Blob, options: DecodeOptions = {}): Promise<FrameGrid> {
  const { signal } = options;
  const stop = new AbortController();
  const abort = () => stop.abort();
  if (signal?.aborted) throw abortError();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const player = observePlayerClock(source, stop.signal);
    player.catch(() => undefined);
    let failure: unknown;
    try {
      return toPlayerGrid(await decodeFrameGrid(source, options), await player, isChromium(), options.window);
    } catch (error) {
      if (signal?.aborted) throw abortError();
      failure = error;
    }
    try {
      return await readFrameGridBySeeking(source, options);
    } catch (error) {
      if (signal?.aborted) throw abortError();
      throw unreadableVideo(failure, error);
    }
  } finally {
    signal?.removeEventListener("abort", abort);
    stop.abort();
  }
}
