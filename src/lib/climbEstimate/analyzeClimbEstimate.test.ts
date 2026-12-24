import { describe, expect, it, vi } from "vitest";
import { analyzeClimbEstimate, type ClimbEstimateDependencies } from "./analyzeClimbEstimate";
import type { ClimbEstimateReply, ClimbEstimateRequest } from "./climbEstimate.worker";

class FakeWorker extends EventTarget {
  sent: ClimbEstimateRequest[] = [];
  terminate = vi.fn();
  postMessage(message: ClimbEstimateRequest) { this.sent.push(message); }
  reply(data: ClimbEstimateReply) { this.dispatchEvent(new MessageEvent("message", { data })); }
}
const source = new Blob(["video"]), settle = () => new Promise(resolve => setTimeout(resolve));
const start = { time: 3, plusOrMinus: 0.08, confidence: "Medium" as const, cue: "beeps" as const };
const answer: ClimbEstimateReply = { kind: "result", result: { start, reason: "heard" }, frameCount: 9 };

function setup(overrides: Partial<ClimbEstimateDependencies> = {}) {
  const worker = new FakeWorker(), sound = { samples: new Float32Array(4), sampleRate: 8000 };
  const dependencies: ClimbEstimateDependencies = {
    createWorker: vi.fn(() => worker), readClimbSound: vi.fn(async () => sound), observePlayerClock: vi.fn(async () => [1]),
    readFrameGridBySeeking: vi.fn(async () => ({ columns: 1, rows: 1, times: new Float64Array(2), rgb: new Uint8Array(6), source: "seek" as const })),
    ...overrides,
  };
  return { worker, sound, dependencies };
}

describe("analyzeClimbEstimate", () => {
  it("sends the sound, the recording and the player's clock, then ends its worker", async () => {
    const { worker, sound, dependencies } = setup(), onProgress = vi.fn();
    const running = analyzeClimbEstimate(source, { startWindow: { start: 1, end: 5 }, onProgress }, dependencies);
    await settle();
    expect(worker.sent).toEqual([{ kind: "analyze", source, sound, options: { startWindow: { start: 1, end: 5 } } }, { kind: "player-clock", clock: [1] }]);
    worker.reply({ kind: "progress", stage: "decode", fraction: 0.5 });
    worker.reply(answer);
    expect(await running).toEqual({ start, reason: "heard", frameCount: 9, elapsedMs: expect.any(Number) });
    expect(onProgress.mock.calls).toEqual([["listen", 0], ["decode", 0.5]]);
    expect(worker.terminate).toHaveBeenCalled();
  });

  it("declines a silent recording without starting a worker", async () => {
    const { dependencies } = setup({ readClimbSound: async () => null });
    expect(await analyzeClimbEstimate(source, {}, dependencies)).toMatchObject({ start: null, reason: expect.stringMatching(/No start beeps/) });
    expect(dependencies.createWorker).not.toHaveBeenCalled();
  });

  it("cancels at once and ignores late replies", async () => {
    const { worker, dependencies } = setup(), controller = new AbortController();
    const running = analyzeClimbEstimate(source, { signal: controller.signal }, dependencies);
    await settle();
    controller.abort();
    expect(worker.terminate).toHaveBeenCalled();
    worker.reply(answer);
    await expect(running).rejects.toMatchObject({ name: "AbortError" });
    await expect(analyzeClimbEstimate(source, { signal: AbortSignal.abort() }, dependencies)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("reads through the player when the worker cannot decode the file, and reports when neither can", async () => {
    const tones = [{ kind: "horn" as const, time: 4, score: 1, hz: 646 }], { worker, dependencies } = setup();
    const running = analyzeClimbEstimate(source, {}, dependencies);
    await settle();
    worker.reply({ kind: "unreadable", message: "no HEVC", tones });
    await settle();
    expect(worker.sent.at(-1)).toMatchObject({ kind: "fit", tones, grid: { source: "seek" } });
    worker.reply(answer);
    expect((await running).start).toEqual(start);

    const broken = setup({ readFrameGridBySeeking: async () => { throw new Error("no player"); } });
    const failing = analyzeClimbEstimate(source, {}, broken.dependencies);
    await settle();
    broken.worker.reply({ kind: "unreadable", message: "no HEVC", tones });
    await expect(failing).rejects.toMatchObject({ message: expect.stringMatching(/could not read the recording/) });
  });
});
