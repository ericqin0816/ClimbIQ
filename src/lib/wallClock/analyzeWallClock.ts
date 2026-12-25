import type { SeenClock, WallClockReply, WallClockRequest } from "./wallClock.worker";

export type { ClockCutout, SeenClock } from "./wallClock.worker";

interface WallClockTransport {
  postMessage(message: WallClockRequest): void;
  addEventListener(type: string, listener: (event: any) => void): void;
  terminate(): void;
}

const newWorker = (): WallClockTransport => new Worker(new URL("./wallClock.worker.ts", import.meta.url), { type: "module" });

/** Times shown by stopped clocks after a climb that began at `start`. Each call owns one worker and ends it. */
export function analyzeWallClock(source: Blob, { start, signal, onProgress }: { start: number; signal?: AbortSignal; onProgress?(fraction: number): void },
  createWorker = newWorker): Promise<SeenClock[]> {
  return new Promise<SeenClock[]>((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("Wall clock reading cancelled.", "AbortError"));
    const worker = createWorker();
    const end = (settle: () => void) => { signal?.removeEventListener("abort", abort); worker.terminate(); settle(); };
    const abort = () => end(() => reject(new DOMException("Wall clock reading cancelled.", "AbortError")));
    signal?.addEventListener("abort", abort, { once: true });
    const failed = (event: Event) => { event.preventDefault?.(); end(() => reject(new Error("The background clock reader stopped."))); };
    worker.addEventListener("error", failed);
    worker.addEventListener("messageerror", failed);
    worker.addEventListener("message", ({ data }: MessageEvent<WallClockReply>) => {
      if (data.kind === "progress") onProgress?.(data.fraction);
      else if (data.kind === "result") end(() => resolve(data.clocks));
      else end(() => reject(new Error(data.message)));
    });
    worker.postMessage({ source, start });
  });
}
