import { fitLaneClocks } from "./fitLaneClock";
import { decodeFrameGrid } from "./readFrameGridDecode";
import { isChromium, toPlayerGrid, type PlayerClock } from "./readFrameGridClock";
import type { FrameGrid, LaneClockOptions, LaneClockResult } from "./types";

export type LaneClockRequest =
  | { kind: "analyze"; source: Blob; options: LaneClockOptions }
  | { kind: "player-clock"; clock: PlayerClock | null }
  | { kind: "fit"; grid: FrameGrid; options: LaneClockOptions };

export type LaneClockReply =
  | { kind: "progress"; stage: "decode" | "fit"; fraction: number }
  | { kind: "result"; result: LaneClockResult; decoder: FrameGrid["source"]; frameCount: number }
  /** WebCodecs could not read this file here; the page may still play it. */
  | { kind: "unreadable"; message: string }
  | { kind: "error"; message: string };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<LaneClockRequest>) => void) | null;
  postMessage(message: LaneClockReply): void;
};
const text = (error: unknown) => error instanceof Error ? error.message : String(error);

let tellClock!: (clock: PlayerClock | null) => void;
const playerClock = new Promise<PlayerClock | null>(resolve => { tellClock = resolve; });

function fit(grid: FrameGrid, options: LaneClockOptions) {
  scope.postMessage({ kind: "progress", stage: "fit", fraction: 0 });
  const result = fitLaneClocks(grid, options);
  scope.postMessage({ kind: "result", result, decoder: grid.source, frameCount: grid.times.length });
}

scope.onmessage = async ({ data }) => {
  if (data.kind === "player-clock") return tellClock(data.clock);
  let grid: FrameGrid;
  if (data.kind === "fit") grid = data.grid;
  else {
    try {
      scope.postMessage({ kind: "progress", stage: "decode", fraction: 0 });
      const decoded = await decodeFrameGrid(data.source, { onProgress: fraction => scope.postMessage({ kind: "progress", stage: "decode", fraction }) });
      grid = toPlayerGrid(decoded, await playerClock, isChromium());
    } catch (error) {
      scope.postMessage({ kind: "unreadable", message: text(error) });
      return;
    }
  }
  try { fit(grid, data.options); }
  catch (error) { scope.postMessage({ kind: "error", message: text(error) }); }
};
