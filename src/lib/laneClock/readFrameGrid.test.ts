import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { indexCovering, mapToPlayer, toPlayerGrid, type DecodedGrid } from "./readFrameGridClock";
import { compact, decodePackets } from "./readFrameGridDecode";
import { readVideoEdit } from "./readFrameGridEdits";
import { chooseGridSize, copyTile, halvingsFor } from "./readFrameGridSampler";

const frames = (count: number, first: number, step = 1 / 30) => Array.from({ length: count }, (_, index) => first + index * step);
/** One-cell grid whose red value is the frame's index. */
const decoded = (times: number[], editStart: number | null, trackTimes = times): DecodedGrid => ({ columns: 1, rows: 1, times: Float64Array.from(times),
  rgb: Uint8Array.from(times.flatMap((_, index) => [index, 0, 0])), trackTimes, editStart });
const reds = (rgb: Uint8Array) => Array.from(rgb).filter((_, index) => index % 3 === 0);

describe("player clock", () => {
  it("leaves an untrimmed recording alone and rounds like the player", () => {
    const grid = toPlayerGrid(decoded(frames(3, 0), 0), null, true);
    expect(Array.from(grid.times)).toEqual([0, 0.033333, 0.066667]);
    expect(grid.source).toBe("webcodecs");
  });

  it("starts Chromium at the first whole frame of a trimmed recording", () => {
    const grid = toPlayerGrid(decoded(frames(4, -0.01), 0), null, true);
    expect(Array.from(grid.times)).toEqual([0, 0.033333, 0.066667]);
    expect(reds(grid.rgb)).toEqual([1, 2, 3]);
  });

  it("keeps the partly shown first frame where the edit list is followed exactly", () => {
    const grid = toPlayerGrid(decoded(frames(4, -0.01), 0), null, false);
    expect(Array.from(grid.times)).toEqual([0, 0.023333, 0.056667, 0.09]);
    expect(reds(grid.rgb)).toEqual([0, 1, 2, 3]);
  });

  it("lets displayed frames overrule the browser's expected convention", () => {
    const track = { trackTimes: frames(60, -0.01), editStart: 0 };
    const exact = [10, 25, 40].map(index => track.trackTimes[index]);
    const anchored = exact.map(time => time - track.trackTimes[1]);
    expect(mapToPlayer(track, exact, true).shift).toBe(0);
    expect(mapToPlayer(track, anchored, false).shift).toBeCloseTo(-track.trackTimes[1], 9);
    expect(mapToPlayer(track, [0], true).first).toBe(track.trackTimes[1]);
  });

  it("keeps a delayed start, with or without an edit list", () => {
    for (const editStart of [1.5, null]) expect(Array.from(toPlayerGrid(decoded(frames(2, 1.5), editStart), null, true).times)).toEqual([1.5, 1.533333]);
  });

  it("applies the window on the player's clock", () => {
    const track = frames(60, -0.01);
    const grid = toPlayerGrid(decoded(track.slice(10, 40), 0, track), [], true, { start: 0.5, end: 1 });
    expect(grid.times[0]).toBe(0.5);
    expect(grid.times.at(-1)).toBe(1);
    expect(reds(grid.rgb)[0]).toBe(6);
    expect(() => toPlayerGrid(decoded(track, 0), null, true, { start: 9, end: 10 })).toThrow(/selected part/);
  });

  it("finds the frame on screen at a time", () => {
    expect(indexCovering([-0.05, -0.0000001, 0.03], 0)).toBe(1);
    expect(indexCovering([1.5, 1.6], 0)).toBe(0);
  });
});

describe("edit lists", () => {
  const box = (type: string, ...parts: Uint8Array[]) => {
    const size = 8 + parts.reduce((sum, part) => sum + part.length, 0), bytes = new Uint8Array(size);
    new DataView(bytes.buffer).setUint32(0, size);
    bytes.set([...type].map(letter => letter.charCodeAt(0)), 4);
    let at = 8;
    for (const part of parts) { bytes.set(part, at); at += part.length; }
    return bytes;
  };
  const words = (...values: number[]) => { const view = new DataView(new ArrayBuffer(values.length * 4)); values.forEach((value, index) => view.setInt32(index * 4, value)); return new Uint8Array(view.buffer); };
  const track = (handler: number, ...edits: number[][]) => box("trak", box("edts", box("elst", words(0, edits.length, ...edits.flat()))), box("mdia", box("hdlr", words(0, 0, handler, 0))));
  const movie = (...tracks: Uint8Array[]) => new Blob([box("ftyp", words(0)), box("mdat", new Uint8Array(100)), box("moov", box("mvhd", words(0, 0, 0, 600, 0)), ...tracks)] as BlobPart[]);
  const VIDEO = 0x76696465, SOUND = 0x736f756e, NORMAL = 0x10000;

  it("reads the start and end of one segment, including a delay", async () => {
    expect(await readVideoEdit(movie(track(VIDEO, [1200, 145, NORMAL])))).toEqual({ supported: true, start: 0, end: 2 });
    expect(await readVideoEdit(movie(track(VIDEO, [900, -1, NORMAL], [1200, 0, NORMAL])))).toEqual({ supported: true, start: 1.5, end: 3.5 });
  });

  it("rejects several segments, gaps and speed changes on the video track only", async () => {
    const several = [[600, 0, NORMAL], [600, 900, NORMAL]];
    for (const edits of [several, [[600, 0, NORMAL], [600, -1, NORMAL]], [[600, 0, NORMAL / 2]]]) expect((await readVideoEdit(movie(track(VIDEO, ...edits)))).supported).toBe(false);
    expect(await readVideoEdit(movie(track(SOUND, ...several), track(VIDEO, [1200, 0, NORMAL])))).toEqual({ supported: true, start: 0, end: 2 });
  });

  it("treats files without a readable movie index as untrimmed", async () => {
    for (const blob of [new Blob([]), new Blob([new Uint8Array(64)]), new Blob([words(0x1a45dfa3, 1, 2, 3)] as BlobPart[])]) expect(await readVideoEdit(blob)).toEqual({ supported: true, start: null, end: Infinity });
  });
});

describe("grid size and packing", () => {
  it("follows the upright shape and gives up cells before frames", () => {
    expect(chooseGridSize({ width: 1080, height: 1920 }, 900)).toEqual({ columns: 96, rows: 171 });
    expect(chooseGridSize({ width: 1920, height: 1080 }, 900)).toEqual({ columns: 96, rows: 54 });
    const fast = chooseGridSize({ width: 1080, height: 1920 }, 7200);
    expect(fast.columns).toBeGreaterThanOrEqual(48);
    expect(fast.columns * fast.rows * 3 * 7200).toBeLessThan(200 * 1024 * 1024);
    expect(chooseGridSize({ width: 1080, height: 1920 }, 7200, 80).columns).toBe(80);
    expect(() => chooseGridSize({ width: 1080, height: 1920 }, 200_000)).toThrow(/too long/);
  });

  it("never shrinks by more than two in one bilinear step", () => {
    for (const width of [96, 192, 193, 480, 1080, 1920, 2160, 3840]) {
      const scale = 2 ** halvingsFor(width, 96);
      expect(width / (96 * scale)).toBeLessThanOrEqual(2);
      if (scale > 1) expect(width / (96 * scale)).toBeGreaterThan(1);
    }
  });

  it("copies a tile without alpha or its neighbours", () => {
    const atlas = Uint8Array.from({ length: 4 * 2 * 4 }, (_, index) => index);
    const rgb = new Uint8Array(15);
    copyTile(atlas, 4, 2, 0, 2, 2, rgb, 3);
    expect(Array.from(rgb)).toEqual([0, 0, 0, 8, 9, 10, 12, 13, 14, 24, 25, 26, 28, 29, 30]);
  });

  it("closes gaps left by undecodable packets", () => {
    const result = compact(1, 1, [0, 1, 2], Uint8Array.from([1, 1, 1, 2, 2, 2, 3, 3, 3]), Uint8Array.from([1, 0, 1]));
    expect([Array.from(result.times), Array.from(result.rgb)]).toEqual([[0, 2], [1, 1, 1, 3, 3, 3]]);
  });
});

describe("decoder lifecycle", () => {
  let decoder: FakeDecoder, open = 0, mostOpen = 0, mostQueued = 0, silent = false;
  class FakeDecoder extends EventTarget {
    state = "unconfigured"; decodeQueueSize = 0; private idle: Array<() => void> = [];
    constructor(private readonly init: VideoDecoderInit) { super(); decoder = this; }
    configure() { this.state = "configured"; }
    decode(chunk: { timestamp: number }) {
      mostQueued = Math.max(mostQueued, ++this.decodeQueueSize);
      if (silent) return;
      setTimeout(() => {
        if (this.state === "closed") return;
        this.decodeQueueSize--;
        mostOpen = Math.max(mostOpen, ++open);
        this.init.output({ timestamp: chunk.timestamp, close: () => { open--; } } as unknown as VideoFrame);
        this.dispatchEvent(new Event("dequeue"));
        if (!this.decodeQueueSize) this.idle.splice(0).forEach(done => done());
      });
    }
    flush() { return this.decodeQueueSize ? new Promise<void>(resolve => this.idle.push(resolve)) : Promise.resolve(); }
    close() { this.state = "closed"; }
  }
  const times = frames(100, 0);
  async function* packets() { for (const timestamp of times) yield { timestamp, duration: 1 / 30, type: "key", data: new Uint8Array(1) } as never; }
  const sampler = () => ({ add: vi.fn(), flush: vi.fn() });
  const config = { codec: "avc1.42001f" };

  beforeEach(() => {
    open = mostOpen = mostQueued = 0; silent = false;
    vi.stubGlobal("VideoDecoder", FakeDecoder);
    vi.stubGlobal("EncodedVideoChunk", class { timestamp: number; constructor(init: { timestamp: number }) { this.timestamp = init.timestamp; } });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("samples every frame once, bounds the queue and closes every frame", async () => {
    const target = sampler();
    const found = await decodePackets(packets(), config, times, target);
    expect(found.every(Boolean)).toBe(true);
    expect(target.add.mock.calls.map(call => call[1])).toEqual(times.map((_, index) => index));
    expect(target.flush).toHaveBeenCalledOnce();
    expect([open, mostOpen]).toEqual([0, 1]);
    expect(mostQueued).toBeLessThanOrEqual(12);
    expect(decoder.state).toBe("closed");
  });

  it("stops with an AbortError and closes the decoder", async () => {
    const controller = new AbortController(), target = sampler();
    target.add.mockImplementation((_, index) => { if (index === 20) controller.abort(new Error("custom")); });
    await expect(decodePackets(packets(), config, times, target, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect([decoder.state, open]).toEqual(["closed", 0]);
  });

  it("closes the frame when sampling fails and reports a silent decoder", async () => {
    const target = sampler();
    target.add.mockImplementation(() => { throw new Error("canvas lost"); });
    await expect(decodePackets(packets(), config, times, target)).rejects.toThrow("canvas lost");
    expect(open).toBe(0);
    vi.useFakeTimers();
    silent = true;
    const stalled = expect(decodePackets(packets(), config, times, sampler())).rejects.toThrow(/stopped responding/);
    await vi.advanceTimersByTimeAsync(11_000);
    await stalled;
  });
});
