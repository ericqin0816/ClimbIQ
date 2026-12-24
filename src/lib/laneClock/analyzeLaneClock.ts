import type { LaneClockReply, LaneClockRequest } from "./laneClock.worker";
import { unreadableVideo } from "./readFrameGridError";
import { observePlayerClock, readFrameGridBySeeking } from "./readFrameGridPlayer";
import type { FrameGrid, LaneClockOptions, LaneClockResult } from "./types";

export type AnalyzeLaneClockOptions = LaneClockOptions & {
  signal?: AbortSignal;
  /** Stages: "decode" (every frame), "seek" (slow fallback), then "fit". */
  onProgress?(stage: string, fraction: number): void;
};
export type AnalyzedLaneClock = LaneClockResult & { decoder: FrameGrid["source"]; elapsedMs: number; frameCount: number };

export interface LaneClockTransport {
  postMessage(message: LaneClockRequest, transfer?: Transferable[]): void;
  addEventListener(type: string, listener: (event: any) => void): void;
  removeEventListener(type: string, listener: (event: any) => void): void;
  terminate(): void;
}

export interface LaneClockDependencies {
  createWorker(): LaneClockTransport;
  observePlayerClock: typeof observePlayerClock;
  readFrameGridBySeeking: typeof readFrameGridBySeeking;
  /** The whole job on this thread, for browsers that cannot start the worker. */
  runInline(source: Blob, options: AnalyzeLaneClockOptions): Promise<LaneClockResult & { decoder: FrameGrid["source"]; frameCount: number }>;
}

const browserDependencies: LaneClockDependencies = {
  createWorker: () => new Worker(new URL("./laneClock.worker.ts", import.meta.url), { type: "module" }),
  observePlayerClock,
  readFrameGridBySeeking,
  async runInline(source, { signal, onProgress, ...options }) {
    const [{ readFrameGrid }, { fitLaneClocks }] = await Promise.all([import("./readFrameGrid"), import("./fitLaneClock")]);
    const grid = await readFrameGrid(source, { signal, onProgress: fraction => onProgress?.("decode", fraction) });
    onProgress?.("fit", 0);
    return { ...fitLaneClocks(grid, options), decoder: grid.source, frameCount: grid.times.length };
  },
};

const abortError = () => new DOMException("Video timing cancelled.", "AbortError");
class WorkerDidNotStart extends Error {}

/** Time the lane lights in one recording. Each call owns one worker and ends it. */
export async function analyzeLaneClock(source: Blob, options: AnalyzeLaneClockOptions = {},
  dependencies: LaneClockDependencies = browserDependencies): Promise<AnalyzedLaneClock> {
  const { signal, onProgress, ...fitOptions } = options;
  if (signal?.aborted) throw abortError();
  const started = performance.now();
  // Ends every helper of this call, whether it was cancelled or simply finished.
  const run = new AbortController();
  let rejectAborted!: (reason: unknown) => void;
  const aborted = new Promise<never>((_, reject) => { rejectAborted = reject; });
  aborted.catch(() => undefined);
  let worker: LaneClockTransport | undefined;
  const abort = () => { rejectAborted(abortError()); run.abort(); worker?.terminate(); };
  signal?.addEventListener("abort", abort, { once: true });
  const progress = (stage: string, fraction: number) => { if (!run.signal.aborted) onProgress?.(stage, fraction); };

  const work = async (): Promise<Omit<AnalyzedLaneClock, "elapsedMs">> => {
    try {
      try { worker = dependencies.createWorker(); }
      catch (error) { throw new WorkerDidNotStart("The background timing task could not start.", { cause: error }); }
      const ask = createExchange(worker, progress);
      const first = ask({ kind: "analyze", source, options: fitOptions });
      const target = worker;
      dependencies.observePlayerClock(source, run.signal).catch(() => null)
        .then(clock => { if (!run.signal.aborted) target.postMessage({ kind: "player-clock", clock }); });
      let reply = await first;
      if (reply.kind === "unreadable") {
        const decodeFailure = reply.message;
        progress("seek", 0);
        const grid = await dependencies.readFrameGridBySeeking(source, { signal: run.signal, onProgress: fraction => progress("seek", fraction) })
          .catch(error => { throw run.signal.aborted ? abortError() : unreadableVideo(decodeFailure, error); });
        reply = await ask({ kind: "fit", grid, options: fitOptions }, [grid.rgb.buffer, grid.times.buffer]);
      }
      if (reply.kind !== "result") throw new Error(reply.message);
      return { ...reply.result, decoder: reply.decoder, frameCount: reply.frameCount };
    } catch (error) {
      if (run.signal.aborted) throw abortError();
      if (!(error instanceof WorkerDidNotStart)) throw error;
      worker?.terminate();
      return dependencies.runInline(source, { ...fitOptions, signal: run.signal, onProgress: progress });
    }
  };
  try {
    const running = work();
    running.catch(() => undefined);
    const result = await Promise.race([running, aborted]);
    return { ...result, elapsedMs: performance.now() - started };
  } finally {
    signal?.removeEventListener("abort", abort);
    run.abort();
    worker?.terminate();
  }
}

type FinalReply = Exclude<LaneClockReply, { kind: "progress" }>;

/** One request at a time. Progress passes through; the next final reply answers. */
function createExchange(worker: LaneClockTransport, onProgress: (stage: string, fraction: number) => void) {
  let alive = false;
  return (request: LaneClockRequest, transfer: Transferable[] = []) => new Promise<FinalReply>((resolve, reject) => {
    const finish = () => {
      worker.removeEventListener("message", message);
      worker.removeEventListener("error", failed);
      worker.removeEventListener("messageerror", failed);
    };
    const message = ({ data }: MessageEvent<LaneClockReply>) => {
      alive = true;
      if (data.kind === "progress") return onProgress(data.stage, data.fraction);
      finish();
      resolve(data);
    };
    const failed = (event: Event) => {
      event.preventDefault?.();
      finish();
      reject(alive ? new Error("The background timing task stopped. Try again.") : new WorkerDidNotStart("The background timing task could not start."));
    };
    worker.addEventListener("message", message);
    worker.addEventListener("error", failed);
    worker.addEventListener("messageerror", failed);
    worker.postMessage(request, transfer);
  });
}
