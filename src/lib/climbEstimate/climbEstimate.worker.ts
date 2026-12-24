import { BlobSource, Input, MATROSKA, MP4, QTFF, WEBM } from "mediabunny";
import { isChromium, toPlayerGrid, type PlayerClock } from "../laneClock/readFrameGridClock";
import { decodeFrameGrid } from "../laneClock/readFrameGridDecode";
import type { FrameGrid } from "../laneClock/types";
import { estimateClimb, NO_START_SOUND, startSounds, videoWindow } from "./estimateClimb";
import type { StartTone } from "./findStartTones";
import { gridColumns, type ClimbEstimate, type ClimbEstimateOptions, type ClimbSound } from "./types";

export type ClimbEstimateRequest =
  | { kind: "analyze"; source: Blob; sound: ClimbSound; options: ClimbEstimateOptions }
  | { kind: "player-clock"; clock: PlayerClock | null }
  | { kind: "fit"; grid: FrameGrid; tones: StartTone[] };

export type ClimbEstimateReply =
  | { kind: "progress"; stage: "decode" | "fit"; fraction: number }
  | { kind: "result"; result: ClimbEstimate; frameCount: number }
  /** WebCodecs could not read this file here; the page may still play it. */
  | { kind: "unreadable"; message: string; tones: StartTone[] }
  | { kind: "error"; message: string };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<ClimbEstimateRequest>) => void) | null;
  postMessage(message: ClimbEstimateReply): void;
};
const text = (error: unknown) => error instanceof Error ? error.message : String(error);

let tellClock!: (clock: PlayerClock | null) => void;
const playerClock = new Promise<PlayerClock | null>(resolve => { tellClock = resolve; });

function fit(grid: FrameGrid, tones: StartTone[]) {
  scope.postMessage({ kind: "progress", stage: "fit", fraction: 0 });
  scope.postMessage({ kind: "result", result: estimateClimb(grid, tones), frameCount: grid.times.length });
}

async function columnsFor(source: Blob): Promise<number> {
  const input = new Input({ source: new BlobSource(source), formats: [QTFF, MP4, WEBM, MATROSKA] });
  try {
    const track = await input.getPrimaryVideoTrack();
    return gridColumns(!track || await track.getDisplayHeight() > await track.getDisplayWidth());
  } finally { input.dispose(); }
}

scope.onmessage = async ({ data }) => {
  if (data.kind === "player-clock") return tellClock(data.clock);
  try {
    if (data.kind === "fit") return fit(data.grid, data.tones);
    // Most clips without a start sound end here, before any video is decoded.
    const tones = startSounds(data.sound, data.options);
    if (!tones.length) return scope.postMessage({ kind: "result", result: { start: null, reason: NO_START_SOUND }, frameCount: 0 });
    let grid: FrameGrid;
    try {
      const window = videoWindow(tones);
      const decoded = await decodeFrameGrid(data.source, { window, columns: await columnsFor(data.source),
        onProgress: fraction => scope.postMessage({ kind: "progress", stage: "decode", fraction }) });
      grid = toPlayerGrid(decoded, await playerClock, isChromium(), window);
    } catch (error) { return scope.postMessage({ kind: "unreadable", message: text(error), tones }); }
    fit(grid, tones);
  } catch (error) { scope.postMessage({ kind: "error", message: text(error) }); }
};
