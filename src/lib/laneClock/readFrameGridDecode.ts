import { BlobSource, EncodedPacketSink, Input, Logging, LogLevel, MATROSKA, MP4, QTFF, WEBM, type EncodedPacket } from "mediabunny";
import { indexCovering, toMicroseconds, type DecodedGrid } from "./readFrameGridClock";
import { readVideoEdit } from "./readFrameGridEdits";
import { chooseGridSize, GridSampler } from "./readFrameGridSampler";

export interface DecodeOptions {
  signal?: AbortSignal;
  onProgress?(fraction: number): void;
  columns?: number;
  window?: { start: number; end: number };
}

/** Chunks waiting inside the decoder. Enough for hardware pipelining, few enough to bound memory. */
const DECODE_QUEUE = 12;
/** Allows for the sub-frame clock shift that is only known after decoding. */
const WINDOW_MARGIN = 0.25;
/** H.264 and HEVC reorder at most 16 frames. */
const REORDER_LIMIT = 16;
const STALL_SECONDS = 10;

export const abortError = () => new DOMException("Video timing cancelled.", "AbortError");
export function throwIfAborted(signal?: AbortSignal): void { if (signal?.aborted) throw abortError(); }

/** Decode every frame of the primary video track. Works in a worker or a page. */
export async function decodeFrameGrid(source: Blob, options: DecodeOptions = {}): Promise<DecodedGrid> {
  const { signal, window } = options;
  throwIfAborted(signal);
  if (typeof VideoDecoder !== "function" || typeof EncodedVideoChunk !== "function") throw new Error("This browser has no WebCodecs video decoder.");
  const edit = await readVideoEdit(source);
  if (!edit.supported) throw new Error("The recording's edit list has several segments.");
  // iPhone files carry audio and metadata tracks that do not concern timing.
  Logging.level = LogLevel.Silent;
  const input = new Input({ source: new BlobSource(source), formats: [QTFF, MP4, WEBM, MATROSKA] });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error("The recording has no video track.");
    const config = await track.getDecoderConfig();
    if (!config) throw new Error("The recording's video codec is not recognised.");
    const sink = new EncodedPacketSink(track);

    // Packet times come from the container index, so this reads almost nothing.
    const exact = new Map<number, number>();
    for await (const packet of sink.packets(undefined, undefined, { metadataOnly: true })) {
      throwIfAborted(signal);
      exact.set(toMicroseconds(packet.timestamp), packet.timestamp);
    }
    const ordered = [...exact.values()].filter(time => time <= edit.end + 1e-6).sort((a, b) => a - b);
    const trackTimes = ordered.slice(indexCovering(ordered, edit.start ?? 0));
    const times = !window ? trackTimes : trackTimes.filter(time => time >= window.start - WINDOW_MARGIN && time <= window.end + WINDOW_MARGIN);
    if (!times.length) throw new Error("No video frames fall inside the selected part of the recording.");

    const frame = { width: await track.getDisplayWidth(), height: await track.getDisplayHeight(), rotation: await track.getRotation(), flip: await track.getFlip() };
    const { columns, rows } = chooseGridSize(frame, times.length, options.columns);
    const rgb = new Uint8Array(times.length * columns * rows * 3);
    const startPacket = (window && times[0] > 0 ? await sink.getKeyPacket(times[0], { verifyKeyPackets: true }) : null) ?? undefined;

    let lastError: unknown;
    // A hardware decoder can be busy or fail on a file the software one reads.
    for (const hardwareAcceleration of ["no-preference", "prefer-software"] as const) {
      const candidate: VideoDecoderConfig = { ...config, hardwareAcceleration };
      const support = await VideoDecoder.isConfigSupported(candidate).catch(() => null);
      throwIfAborted(signal);
      if (!support?.supported) {
        lastError ??= new Error(`This browser cannot decode ${config.codec} video.`);
        continue;
      }
      const sampler = new GridSampler(frame, columns, rows, rgb);
      try {
        const found = await decodePackets(sink.packets(startPacket), candidate, times, sampler, signal, options.onProgress);
        return { ...compact(columns, rows, times, rgb, found), trackTimes, editStart: edit.start };
      } catch (error) {
        throwIfAborted(signal);
        lastError = error;
      } finally {
        sampler.dispose();
      }
    }
    throw lastError;
  } catch (error) {
    throwIfAborted(signal);
    throw error;
  } finally {
    input.dispose();
  }
}

export async function decodePackets(packets: AsyncIterable<EncodedPacket>, config: VideoDecoderConfig, times: number[],
  sampler: Pick<GridSampler, "add" | "flush">, signal?: AbortSignal, onProgress?: (fraction: number) => void): Promise<Uint8Array> {
  const indices = new Map(times.map((time, index) => [toMicroseconds(time), index]));
  const lastTime = times[times.length - 1];
  const found = new Uint8Array(times.length);
  let done = 0, idleSeconds = 0;
  let fail!: (reason: unknown) => void;
  const failed = new Promise<never>((_, reject) => { fail = reject; });
  failed.catch(() => undefined);
  const decoder = new VideoDecoder({
    output(frame) {
      idleSeconds = 0;
      try {
        const index = indices.get(frame.timestamp);
        if (index === undefined || found[index]) return;
        sampler.add(frame, index);
        found[index] = 1;
        if (++done % 16 === 0) onProgress?.(done / times.length);
      } catch (error) {
        fail(error);
      } finally {
        frame.close();
      }
    },
    error: fail,
  });
  const abort = () => fail(abortError());
  signal?.addEventListener("abort", abort, { once: true });
  // Counting ticks, not elapsed time, so a suspended phone is not a stall.
  const watchdog = setInterval(() => { if (++idleSeconds >= STALL_SECONDS) fail(new Error("The video decoder stopped responding.")); }, 1000);
  const run = async () => {
    let beyond = 0;
    for await (const packet of packets) {
      while (decoder.state === "configured" && decoder.decodeQueueSize >= DECODE_QUEUE) await queueChange(decoder);
      if (decoder.state !== "configured") return;
      decoder.decode(new EncodedVideoChunk({ type: packet.type, data: packet.data,
        timestamp: toMicroseconds(packet.timestamp), duration: toMicroseconds(packet.duration) }));
      beyond = packet.timestamp > lastTime ? beyond + 1 : 0;
      if (beyond > REORDER_LIMIT) break;
    }
    await decoder.flush();
    sampler.flush();
  };
  try {
    throwIfAborted(signal);
    decoder.configure(config);
    await Promise.race([run(), failed]);
    if (!done) throw new Error("The video decoder returned no frames.");
    onProgress?.(1);
    return found;
  } finally {
    clearInterval(watchdog);
    signal?.removeEventListener("abort", abort);
    if (decoder.state !== "closed") decoder.close();
  }
}

/** The timer covers WebKit versions that never dispatch "dequeue". */
function queueChange(decoder: VideoDecoder): Promise<void> {
  return new Promise(resolve => {
    const finish = () => { clearTimeout(timer); decoder.removeEventListener("dequeue", finish); resolve(); };
    const timer = setTimeout(finish, 10);
    decoder.addEventListener("dequeue", finish);
  });
}

/** Close gaps left by packets the decoder could not turn into a picture. */
export function compact(columns: number, rows: number, times: number[], rgb: Uint8Array, found: Uint8Array): Pick<DecodedGrid, "columns" | "rows" | "times" | "rgb"> {
  const frameBytes = columns * rows * 3;
  const kept: number[] = [];
  for (let index = 0; index < times.length; index++) {
    if (!found[index]) continue;
    if (kept.length !== index) rgb.copyWithin(kept.length * frameBytes, index * frameBytes, (index + 1) * frameBytes);
    kept.push(times[index]);
  }
  return { columns, rows, times: Float64Array.from(kept), rgb: rgb.subarray(0, kept.length * frameBytes) };
}
