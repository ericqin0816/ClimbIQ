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
  const leftClimber = { x: 0.1, y: 0.4, width: 0.4, height: 0.4 }, rightClimber = { x: 0.6, y: 0.4, width: 0.3, height: 0.4 };
  it("accepts one clear lane and never a Low reading", () => {
    expect(choose([clock(0.33, 9.4, 12.24)])).toMatchObject({ kind: "accept", clock: { total: 12.24 } });
    expect(choose([clock(0.33, 9.4, 12.24, "Low")]).kind).toBe("none");
  });
  it("asks when two lanes finish, left lane first, even if they started apart", () => {
    expect(choose([clock(0.75, 5, 9.1), clock(0.3, 5.2, 10.4)])).toMatchObject({ kind: "choose", sameLane: false, clocks: [{ total: 10.4 }, { total: 9.1 }] });
  });
  it("asks about neighbouring lanes in a wide shot", () => {
    expect(choose([clock(0.42, 5, 10), clock(0.58, 5, 8.4)])).toMatchObject({ kind: "choose", sameLane: false });
  });
  it("asks which of several climbs on one lane, in order", () => {
    expect(choose([clock(0.33, 21, 12.5), clock(0.33, 3, 10)])).toMatchObject({ kind: "choose", sameLane: true, clocks: [{ total: 10 }, { total: 12.5 }] });
  });
  it("times the chosen climber", () => {
    expect(choose([clock(0.75, 5, 9.1), clock(0.3, 5, 10.4)], { climber: leftClimber })).toMatchObject({ kind: "accept", clock: { total: 10.4 } });
  });
  it("never gives the chosen climber the other lane's time", () => {
    expect(choose([clock(0.33, 9.4, 12.24)], { climber: rightClimber }).kind).toBe("none");
    // Neighbouring lamp in reach, but the climber's own lamp never showed a finish.
    const unfinished = [{ id: "lane:right", region: clock(0.75, 5, 9).region, start: { time: 5, previousTime: 4.97 } }];
    expect(chooseLaneClock({ clocks: [clock(0.62, 5, 10)], unfinished, reason: null }, { climber: rightClimber }).kind).toBe("none");
  });
  it("matches the climb the user already marked, or says none does", () => {
    const climbs = [clock(0.33, 3, 10), clock(0.33, 21, 12.5)];
    expect(choose(climbs, { ownStart: 21.4 })).toMatchObject({ kind: "accept", clock: { total: 12.5 } });
    expect(choose(climbs, { ownFinish: 12.2 })).toMatchObject({ kind: "accept", clock: { total: 10 } });
    expect(choose(climbs, { ownStart: 3, ownFinish: 25 }).kind).toBe("none");
  });
  it("uses an official total to pick the climb, and says so when nothing agrees", () => {
    expect(choose([clock(0.33, 3, 10), clock(0.33, 21, 12.5)], { officialTotalSeconds: 12.45 })).toMatchObject({ kind: "accept", clock: { total: 12.5 } });
    expect(choose([clock(0.33, 9.4, 12.24)], { officialTotalSeconds: 10 })).toMatchObject({ kind: "disagrees", reason: expect.stringContaining("12.24 s, but you entered an official time of 10.00 s") });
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
