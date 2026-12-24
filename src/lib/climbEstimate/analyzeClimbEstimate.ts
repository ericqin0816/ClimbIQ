import { unreadableVideo } from "../laneClock/readFrameGridError";
import { observePlayerClock, readFrameGridBySeeking } from "../laneClock/readFrameGridPlayer";
import type { ClimbEstimateReply, ClimbEstimateRequest } from "./climbEstimate.worker";
import { NO_START_SOUND, videoWindow } from "./estimateClimb";
import { readClimbSound } from "./readClimbSound";
import { gridColumns, type ClimbEstimate, type ClimbEstimateOptions } from "./types";

export type AnalyzeClimbEstimateOptions = ClimbEstimateOptions & {
  signal?: AbortSignal;
  /** Stages: "listen", then "decode" (the frames around the start) or "seek" (slow fallback), then "fit". */
  onProgress?(stage: string, fraction: number): void;
};
export type AnalyzedClimbEstimate = ClimbEstimate & { elapsedMs: number; frameCount: number };

export interface ClimbEstimateTransport {
  postMessage(message: ClimbEstimateRequest, transfer?: Transferable[]): void;
  addEventListener(type: string, listener: (event: any) => void): void;
  terminate(): void;
}

export interface ClimbEstimateDependencies {
  createWorker(): ClimbEstimateTransport;
  readClimbSound: typeof readClimbSound;
  observePlayerClock: typeof observePlayerClock;
  readFrameGridBySeeking: typeof readFrameGridBySeeking;
}

const browserDependencies: ClimbEstimateDependencies = {
  createWorker: () => new Worker(new URL("./climbEstimate.worker.ts", import.meta.url), { type: "module" }),
  readClimbSound, observePlayerClock, readFrameGridBySeeking,
};

const abortError = () => new DOMException("Climb estimate cancelled.", "AbortError");

/** Estimate when the climb in one recording starts. Each call owns one worker and ends it. */
export async function analyzeClimbEstimate(source: Blob, options: AnalyzeClimbEstimateOptions = {},
  dependencies: ClimbEstimateDependencies = browserDependencies): Promise<AnalyzedClimbEstimate> {
  const { signal, onProgress, ...fitOptions } = options;
  if (signal?.aborted) throw abortError();
  const started = performance.now();
  // Ends every helper of this call, whether it was cancelled or simply finished.
  const run = new AbortController();
  let worker: ClimbEstimateTransport | undefined, rejectAborted!: (reason: unknown) => void;
  const aborted = new Promise<never>((_, reject) => { rejectAborted = reject; });
  aborted.catch(() => undefined);
  const abort = () => { rejectAborted(abortError()); run.abort(); worker?.terminate(); };
  signal?.addEventListener("abort", abort, { once: true });
  const progress = (stage: string, fraction: number) => { if (!run.signal.aborted) onProgress?.(stage, fraction); };

  const work = async (): Promise<Omit<AnalyzedClimbEstimate, "elapsedMs">> => {
    progress("listen", 0);
    const sound = await dependencies.readClimbSound(source, run.signal);
    if (run.signal.aborted) throw abortError();
    if (!sound) return { start: null, reason: NO_START_SOUND, frameCount: 0 };
    const target = worker = dependencies.createWorker();
    return new Promise((resolve, reject) => {
      const failed = (event: Event) => { event.preventDefault?.(); reject(new Error("The background timing task stopped. Try again.")); };
      target.addEventListener("error", failed);
      target.addEventListener("messageerror", failed);
      target.addEventListener("message", ({ data }: MessageEvent<ClimbEstimateReply>) => {
        if (data.kind === "progress") return progress(data.stage, data.fraction);
        if (data.kind === "result") return resolve({ ...data.result, frameCount: data.frameCount });
        if (data.kind === "error") return reject(new Error(data.message));
        progress("seek", 0);
        dependencies.readFrameGridBySeeking(source, { signal: run.signal, window: videoWindow(data.tones), columns: gridColumns(false),
          onProgress: fraction => progress("seek", fraction) })
          .then(grid => target.postMessage({ kind: "fit", grid, tones: data.tones }, [grid.rgb.buffer, grid.times.buffer]))
          .catch(error => reject(run.signal.aborted ? abortError() : unreadableVideo(data.message, error)));
      });
      target.postMessage({ kind: "analyze", source, sound, options: fitOptions }, [sound.samples.buffer]);
      dependencies.observePlayerClock(source, run.signal).catch(() => null)
        .then(clock => { if (!run.signal.aborted) target.postMessage({ kind: "player-clock", clock }); });
    });
  };
  try {
    const running = work();
    running.catch(() => undefined);
    return { ...await Promise.race([running, aborted]), elapsedMs: performance.now() - started };
  } finally {
    signal?.removeEventListener("abort", abort);
    run.abort();
    worker?.terminate();
  }
}
