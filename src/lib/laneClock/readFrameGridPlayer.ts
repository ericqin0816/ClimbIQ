import { hasUsableVideoMetadata, seekToFrameObservation, waitForMetadata } from "../videoFrameSampler";
import type { PlayerClock } from "./readFrameGridClock";
import { chooseGridSize, GridSampler } from "./readFrameGridSampler";
import type { FrameGrid } from "./types";

const abortError = () => new DOMException("Video timing cancelled.", "AbortError");
const COARSE_FRAMES = 900;

/** A private player for one recording. It never touches the visible one. */
async function withPlayer<T>(source: Blob, signal: AbortSignal | undefined, use: (video: HTMLVideoElement) => Promise<T>): Promise<T> {
  if (signal?.aborted) throw abortError();
  const video = document.createElement("video");
  const url = URL.createObjectURL(source);
  let abort: (() => void) | undefined;
  try {
    const aborted = new Promise<never>((_, reject) => {
      abort = () => reject(abortError());
      signal?.addEventListener("abort", abort, { once: true });
    });
    aborted.catch(() => undefined);
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = url;
    video.load();
    const work = (async () => {
      await waitForMetadata(video);
      if (!hasUsableVideoMetadata(video)) throw new Error("The recording has no usable picture.");
      return use(video);
    })();
    work.catch(() => undefined);
    return await Promise.race([work, aborted]);
  } finally {
    if (abort) signal?.removeEventListener("abort", abort);
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

/** Seek, then report the presentation time of the frame on screen, if exposed. */
async function presentAt(video: HTMLVideoElement, time: number, signal?: AbortSignal): Promise<number | undefined> {
  const canCallback = typeof video.requestVideoFrameCallback === "function";
  let handle = 0, timer: ReturnType<typeof setTimeout> | undefined, mediaTime: number | undefined;
  const nativeFrame = typeof VideoFrame === "function";
  const presented = canCallback ? new Promise<void>(resolve => {
    handle = video.requestVideoFrameCallback((_, metadata) => { mediaTime = metadata.mediaTime; resolve(); });
  }) : undefined;
  try {
    const { decoded, cursorTime } = await seekToFrameObservation(video, time, { exact: true, signal });
    // Some engines copy the cursor instead of exposing the frame's own time.
    if (nativeFrame && decoded && Math.abs(decoded.mediaTime - cursorTime) > 0.000002) return decoded.mediaTime;
    // Without a native frame the callback also confirms the new picture arrived.
    if (presented) await Promise.race([presented, new Promise(resolve => { timer = setTimeout(resolve, 80); })]);
    return mediaTime;
  } finally {
    clearTimeout(timer);
    if (canCallback) video.cancelVideoFrameCallback(handle);
  }
}

/** Which clock does this browser's player put on this file? Null when unknown. */
export async function observePlayerClock(source: Blob, signal?: AbortSignal): Promise<PlayerClock | null> {
  if (typeof document === "undefined") return null;
  try {
    return await withPlayer(source, signal, async video => {
      const mediaTimes: PlayerClock = [];
      for (const fraction of [0.31, 0.52, 0.73]) {
        const time = await presentAt(video, video.duration * fraction, signal).catch(() => undefined);
        if (time !== undefined) mediaTimes.push(time);
      }
      return mediaTimes;
    });
  } catch {
    if (signal?.aborted) throw abortError();
    return null;
  }
}

/** Fallback without WebCodecs: sample a private player, at most once per frame. */
export async function readFrameGridBySeeking(source: Blob, options: {
  signal?: AbortSignal; onProgress?(fraction: number): void; columns?: number; window?: { start: number; end: number };
} = {}): Promise<FrameGrid> {
  const { signal, onProgress } = options;
  if (typeof document === "undefined") throw new Error("This background task cannot open a video player.");
  return withPlayer(source, signal, async video => {
    // Chromium can report a short duration until it has read the last frames.
    await presentAt(video, video.duration, signal).catch(() => undefined);
    if (signal?.aborted) throw abortError();
    const start = Math.max(0, options.window?.start ?? 0), end = Math.min(video.duration, options.window?.end ?? video.duration);
    if (!(end > start)) throw new Error("No video frames fall inside the selected part of the recording.");
    const rate = Math.max(15, Math.min(30, COARSE_FRAMES / (end - start)));
    const planned = Math.max(1, Math.floor((end - start) * rate));
    const frame = { width: video.videoWidth, height: video.videoHeight };
    const { columns, rows } = chooseGridSize(frame, planned, options.columns);
    const rgb = new Uint8Array(planned * columns * rows * 3), times: number[] = [];
    const sampler = new GridSampler(frame, columns, rows, rgb);
    let failures = 0, stale = 0, lastError: unknown;
    try {
      for (let index = 0; index < planned; index++) {
        // Half a step in, so rounding cannot pick the neighbour of a boundary frame.
        const cursor = start + (index + 0.5) / rate;
        try {
          const time = await presentAt(video, cursor, signal) ?? video.currentTime;
          if (signal?.aborted) throw abortError();
          if (time >= start - 1e-6 && (!times.length || time > times[times.length - 1] + 1e-6)) {
            sampler.add(video, times.length);
            times.push(time);
          }
        } catch (error) {
          if (signal?.aborted) throw abortError();
          lastError = error;
          // A stale picture is only a missing sample. A dead seek costs seconds each.
          if (error instanceof Error && error.name === "DecodedFrameNotReadyError") stale++;
          else if (++failures >= 3) throw error;
        }
        onProgress?.((index + 1) / planned);
      }
      sampler.flush();
    } finally {
      sampler.dispose();
    }
    // The last frames of a file often cannot be shown; losing most of it is a failure.
    if (times.length < 2 || stale > planned / 2) throw lastError ?? new Error("The player did not expose its frames.");
    return { columns, rows, times: Float64Array.from(times), rgb: rgb.subarray(0, times.length * columns * rows * 3), source: "seek" };
  });
}
