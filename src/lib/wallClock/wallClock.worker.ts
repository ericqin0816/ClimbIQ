import { BlobSource, CanvasSink, Input, Logging, LogLevel, MATROSKA, MP4, QTFF, WEBM } from "mediabunny";
import type { StoppedClock } from "./clockTimes";
import { searchWallClock, type FramesAt } from "./searchWallClock";

export interface WallClockRequest { source: Blob; /** Source seconds at which the climb starts. */ start: number }
/** A cut-out of the video that shows the clock, so the user can check the digits. */
export interface ClockCutout { width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> }
export type SeenClock = StoppedClock & { cutout: ClockCutout };
export type WallClockReply =
  | { kind: "progress"; fraction: number }
  | { kind: "result"; clocks: SeenClock[]; frameCount: number }
  | { kind: "error"; message: string };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WallClockRequest>) => void) | null;
  postMessage(message: WallClockReply, transfer?: Transferable[]): void;
};

/** Larger than this and a phone needs seconds per frame. Smaller and the clock at the top is a smudge. */
const LONGEST_SIDE = 1280;

async function read({ source, start }: WallClockRequest): Promise<void> {
  Logging.level = LogLevel.Silent;
  const input = new Input({ source: new BlobSource(source), formats: [QTFF, MP4, WEBM, MATROSKA] });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error("The recording has no video track.");
    const width = await track.getDisplayWidth(), height = await track.getDisplayHeight(), shrink = Math.min(1, LONGEST_SIDE / Math.max(width, height));
    const end = await track.computeDuration();
    const sink = new CanvasSink(track, { width: Math.round(width * shrink), height: Math.round(height * shrink), fit: "fill", poolSize: 1 });
    const images = async function* (times: number[]) {
      for await (const frame of sink.canvasesAtTimestamps(times)) if (frame) {
        const context = frame.canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
        yield { time: frame.timestamp, image: context.getImageData(0, 0, frame.canvas.width, frame.canvas.height) };
      }
    };
    const framesAt: FramesAt = async function* (times) {
      for await (const { time, image } of images(times)) yield { time, width: image.width, height: image.height, rgb: withoutAlpha(image.data) };
    };
    const { clocks, frames } = await searchWallClock(framesAt, { start, end, onProgress: fraction => scope.postMessage({ kind: "progress", fraction }) });
    const shown: SeenClock[] = [];
    for (const clock of clocks) for await (const { image } of images([clock.seen.time])) shown.push({ ...clock, cutout: cutOut(image, clock.seen) });
    scope.postMessage({ kind: "result", clocks: shown, frameCount: frames });
  } finally { input.dispose(); }
}

function withoutAlpha(rgba: Uint8ClampedArray): Uint8Array {
  const rgb = new Uint8Array(rgba.length / 4 * 3);
  for (let from = 0, to = 0; from < rgba.length; from += 4, to += 3) { rgb[to] = rgba[from]; rgb[to + 1] = rgba[from + 1]; rgb[to + 2] = rgba[from + 2]; }
  return rgb;
}

/** The clock with some wall around it, so it can be recognised. */
function cutOut({ width, height, data }: ImageData, seen: StoppedClock["seen"]): ClockCutout {
  const box = { x: seen.x * width, y: seen.y * height, width: seen.width * width, height: seen.height * height };
  const x0 = Math.max(0, Math.round(box.x - box.width / 2 - box.height)), x1 = Math.min(width, Math.round(box.x + box.width / 2 + box.height));
  const y0 = Math.max(0, Math.round(box.y - box.height * 1.1)), y1 = Math.min(height, Math.round(box.y + box.height * 1.1));
  const rgba = new Uint8ClampedArray((x1 - x0) * (y1 - y0) * 4);
  for (let y = y0; y < y1; y++) rgba.set(data.subarray((y * width + x0) * 4, (y * width + x1) * 4), (y - y0) * (x1 - x0) * 4);
  return { width: x1 - x0, height: y1 - y0, rgba };
}

scope.onmessage = ({ data }) => {
  read(data).catch(error => scope.postMessage({ kind: "error", message: error instanceof Error ? error.message : String(error) }));
};
