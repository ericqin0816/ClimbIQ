import { describe, expect, it, vi } from "vitest";
import { analyzeLaneClock, type LaneClockDependencies } from "./analyzeLaneClock";
import type { LaneClockReply, LaneClockRequest } from "./laneClock.worker";

class FakeWorker extends EventTarget {
  sent: LaneClockRequest[] = [];
  terminate = vi.fn();
  postMessage(message: LaneClockRequest) { this.sent.push(message); }
  reply(data: LaneClockReply) { this.dispatchEvent(new MessageEvent("message", { data })); }
}
const source = new Blob(["video"]);
const answer: LaneClockReply = { kind: "result", result: { clocks: [], reason: "none" }, decoder: "webcodecs", frameCount: 7 };
const settle = () => new Promise(resolve => setTimeout(resolve));

function setup(overrides: Partial<LaneClockDependencies> = {}) {
  const worker = new FakeWorker();
  const clock = [1];
  const dependencies: LaneClockDependencies = {
    createWorker: vi.fn(() => worker),
    observePlayerClock: vi.fn(async () => clock),
    readFrameGridBySeeking: vi.fn(async () => ({ columns: 1, rows: 1, times: new Float64Array(2), rgb: new Uint8Array(6), source: "seek" as const })),
    runInline: vi.fn(async () => ({ clocks: [], reason: "inline", decoder: "webcodecs" as const, frameCount: 3 })),
    ...overrides,
  };
  return { worker, clock, dependencies };
}

describe("analyzeLaneClock", () => {
  it("sends the recording and the player's clock, then ends its worker", async () => {
    const { worker, clock, dependencies } = setup();
    const onProgress = vi.fn();
    const running = analyzeLaneClock(source, { minimumTotal: 4, onProgress }, dependencies);
    await settle();
    expect(worker.sent).toEqual([{ kind: "analyze", source, options: { minimumTotal: 4 } }, { kind: "player-clock", clock }]);
    worker.reply({ kind: "progress", stage: "decode", fraction: 0.5 });
    worker.reply(answer);
    expect(await running).toEqual({ clocks: [], reason: "none", decoder: "webcodecs", frameCount: 7, elapsedMs: expect.any(Number) });
    expect(onProgress.mock.calls).toEqual([["decode", 0.5]]);
    expect(worker.terminate).toHaveBeenCalled();
    worker.reply({ kind: "progress", stage: "fit", fraction: 1 });
    expect(onProgress).toHaveBeenCalledOnce();
  });

  it("cancels at once, even while a helper is stuck, and ignores late replies", async () => {
    const { worker, dependencies } = setup({ observePlayerClock: () => new Promise(() => undefined) });
    const controller = new AbortController(), onProgress = vi.fn();
    const running = analyzeLaneClock(source, { signal: controller.signal, onProgress }, dependencies);
    controller.abort(new Error("custom reason"));
    expect(worker.terminate).toHaveBeenCalled();
    await expect(running).rejects.toMatchObject({ name: "AbortError" });
    worker.reply({ kind: "progress", stage: "decode", fraction: 1 });
    worker.reply(answer);
    await settle();
    expect(onProgress).not.toHaveBeenCalled();
    expect(worker.sent).toHaveLength(1);
  });

  it("does not start a worker for an already cancelled call", async () => {
    const { dependencies } = setup();
    await expect(analyzeLaneClock(source, { signal: AbortSignal.abort() }, dependencies)).rejects.toMatchObject({ name: "AbortError" });
    expect(dependencies.createWorker).not.toHaveBeenCalled();
  });

  it("reads through the player when the worker cannot decode the file", async () => {
    const { worker, dependencies } = setup();
    const running = analyzeLaneClock(source, {}, dependencies);
    worker.reply({ kind: "unreadable", message: "no HEVC" });
    await settle();
    expect(worker.sent.at(-1)).toMatchObject({ kind: "fit", grid: { source: "seek" } });
    worker.reply({ ...answer, decoder: "seek" });
    expect((await running).decoder).toBe("seek");
  });

  it("gives one clear error when neither path works", async () => {
    const { worker, dependencies } = setup({ readFrameGridBySeeking: async () => { throw new Error("no player"); } });
    const running = analyzeLaneClock(source, {}, dependencies);
    worker.reply({ kind: "unreadable", message: "no HEVC" });
    await expect(running).rejects.toMatchObject({ message: expect.stringMatching(/could not read the recording/), cause: expect.stringMatching(/no HEVC.*no player/) });
    expect(worker.terminate).toHaveBeenCalled();
  });

  it("runs on the page only when the worker never started", async () => {
    const blocked = setup();
    const inline = analyzeLaneClock(source, {}, blocked.dependencies);
    blocked.worker.dispatchEvent(new Event("error"));
    expect((await inline).reason).toBe("inline");
    const missing = setup({ createWorker: () => { throw new Error("no workers"); } });
    expect((await analyzeLaneClock(source, {}, missing.dependencies)).reason).toBe("inline");

    const crashed = setup();
    const running = analyzeLaneClock(source, {}, crashed.dependencies);
    crashed.worker.reply({ kind: "progress", stage: "decode", fraction: 0 });
    crashed.worker.dispatchEvent(new Event("error"));
    await expect(running).rejects.toThrow(/stopped/);
    expect(crashed.dependencies.runInline).not.toHaveBeenCalled();
  });

  it("passes on a fitting error", async () => {
    const { worker, dependencies } = setup();
    const running = analyzeLaneClock(source, {}, dependencies);
    worker.reply({ kind: "error", message: "fit failed" });
    await expect(running).rejects.toThrow("fit failed");
  });
});
