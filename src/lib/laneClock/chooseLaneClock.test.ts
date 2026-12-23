import { describe, expect, it } from "vitest";
import { chooseLaneClock, frameTime, laneClockDetection } from "./chooseLaneClock";
import type { LaneClock } from "./types";

const clock = (x: number, start: number, total: number, confidence: LaneClock["confidence"] = "High"): LaneClock => ({
  id: `lane:${x}`, region: { x: x - 0.05, y: 0.75, width: 0.1, height: 0.08 },
  start: { time: start, previousTime: start - 1 / 30 }, finish: { time: start + total, previousTime: start + total - 1 / 30 },
  total, confidence, fit: 0.98, evidence: ["The light changed and returned."], concerns: [],
});
const choose = (clocks: LaneClock[], options = {}) => chooseLaneClock({ clocks, reason: null }, options);

describe("chooseLaneClock", () => {
  it("accepts one clear lane", () => {
    expect(choose([clock(0.33, 9.4, 12.24)])).toMatchObject({ kind: "accept", clock: { total: 12.24 }, otherClimbs: 0 });
  });
  it("never accepts a Low reading", () => {
    expect(choose([clock(0.33, 9.4, 12.24, "Low")]).kind).toBe("none");
  });
  it("asks which climber when two lanes finish together", () => {
    const choice = choose([clock(0.75, 5, 9.1), clock(0.3, 5, 10.4)]);
    expect(choice).toMatchObject({ kind: "choose-climber", sharedStart: { time: 5 }, reason: "Two climbers finished in this video: left 10.40 s, right 9.10 s." });
  });
  it("does not claim a shared start when the lanes started apart", () => {
    expect(choose([clock(0.75, 5, 9.1), clock(0.3, 6.5, 10.4)])).toMatchObject({ kind: "choose-climber", sharedStart: null });
  });
  it("times the chosen climber", () => {
    const climber = { x: 0.1, y: 0.4, width: 0.4, height: 0.4 };
    expect(choose([clock(0.75, 5, 9.1), clock(0.3, 5, 10.4)], { climber })).toMatchObject({ kind: "accept", clock: { total: 10.4 } });
  });
  it("never gives the chosen climber the other lane's time", () => {
    const climber = { x: 0.6, y: 0.4, width: 0.3, height: 0.4 };
    expect(choose([clock(0.33, 9.4, 12.24)], { climber }).kind).toBe("none");
  });
  it("reports repeat climbs on one lane without asking for a climber", () => {
    expect(choose([clock(0.33, 5, 10), clock(0.33, 40, 11)])).toMatchObject({ kind: "accept", otherClimbs: 1 });
  });
  it("stops when an entered official total disagrees", () => {
    expect(choose([clock(0.33, 9.4, 12.24)], { officialTotalSeconds: 10 }).kind).toBe("none");
    expect(choose([clock(0.33, 9.4, 12.24)], { officialTotalSeconds: 12.2 }).kind).toBe("accept");
  });
});

describe("frame times", () => {
  it("round up so a seek lands on the frame that showed the change", () => {
    expect(frameTime(9.4133333)).toBe(9.414);
    expect(frameTime(9.4)).toBe(9.4);
    expect(frameTime(21.6550001)).toBe(21.655);
  });
  it("carry the observed frame interval into review", () => {
    const result = laneClockDetection(clock(0.33, 9.4, 12.24), "finish", 724);
    expect(result).toMatchObject({ detected: true, rawTime: 21.64, confidence: "High", debug: { framesSampled: 724 } });
    expect(result.observationIntervalSeconds).toBeCloseTo(1 / 30, 6);
  });
});
