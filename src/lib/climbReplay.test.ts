import { describe, expect, it } from "vitest";
import type { BiomechanicsFrame, BiomechanicsResult } from "../types";
import { compactBiomechanicsSession } from "./biomechanicsSession";
import { buildReplayTrack, REPLAY_JOINTS } from "./climbReplay";
import { buildDemoClimb, DEMO_SECONDS } from "./demoClimb";
import { SPEED_ROUTE_BOLTS } from "./speedRouteBoltGrid";
import { buildWallCalibration } from "./wallCalibration";

// The image is exactly the lane: 0..1 across is 3 m, 1..0 down is 15 m.
const calibration = buildWallCalibration([{ x: 0, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 0 }, { x: 0, y: 0 }], 0, true);
const frame = (time: number, height: number, over: Partial<BiomechanicsFrame> = {}): BiomechanicsFrame => ({
  rawTime: 10 + time, climbTime: time, valid: true, poseDetected: true, poseSelected: true, massCoverage: 1, meanVisibility: 1, speedMps: 2,
  imageCom: { x: .5, y: 1 - height / 15 }, wallCom: { xMeters: 1.5, yMeters: height }, smoothedWallCom: { xMeters: 1.5, yMeters: height },
  landmarks: Object.values(REPLAY_JOINTS).map(index => ({ index, x: .5, y: 1 - (height + (index === 15 ? .6 : 0)) / 15, z: 0, visibility: .9 })), ...over });
const climb = (frames: BiomechanicsFrame[], seconds = 5) => ({ version: 1, startRawTime: 10, endRawTime: 10 + seconds, frames,
  settings: { sampleFps: 10, minVisibility: .5, minMassCoverage: .7, smoothingWindowSeconds: .2, anthropometricModel: "athletevision-published-male-reference" } }) as unknown as BiomechanicsResult;
const steady = (skip: (time: number) => boolean = () => false) =>
  Array.from({ length: 51 }, (_, index) => index / 10).filter(time => !skip(time)).map(time => frame(time, 1 + time * 2));

describe("climb replay", () => {
  it("puts tracked joints at their wall position and moves evenly between samples", () => {
    const track = buildReplayTrack(climb(steady()), calibration)!;
    expect(track.duration).toBeCloseTo(5);
    const moment = track.at(2.05);
    expect(moment.center![1]).toBeCloseTo(5.1);
    expect(moment.body!.wristL![0]).toBeCloseTo(1.5);
    expect(moment.body!.wristL![1]).toBeCloseTo(5.7);
  });
  it("draws nobody where nobody was tracked", () => {
    const track = buildReplayTrack(climb(steady(time => time > 2 && time < 3.5)), calibration)!;
    expect(track.at(2.7)).toEqual({});
    expect(track.path.filter(point => !point.joined)).toHaveLength(2); // the first sample, and the one after the gap
    expect(track.at(4).center![1]).toBeCloseTo(9);
  });
  it("drops joints that are hidden or impossibly far from the body", () => {
    const frames = steady().map(item => ({ ...item, landmarks: item.landmarks.map(point =>
      point.index === 13 ? { ...point, visibility: .1 } : point.index === 28 ? { ...point, y: 0 } : point) }));
    const body = buildReplayTrack(climb(frames), calibration)!.at(1).body!;
    expect(body.elbowL).toBeUndefined();
    expect(body.ankleR).toBeUndefined();
    expect(body.kneeR).toBeDefined();
  });
  it("lights each hold when a hand gets level with it", () => {
    const track = buildReplayTrack(climb(steady()), calibration)!;
    const ten = SPEED_ROUTE_BOLTS[9].wall.yMeters;
    expect(track.passed.get(10)).toBeCloseTo((ten - 1 - .6 - .08) / 2, 1);
    expect([...track.passed.values()].every((time, index, all) => !index || time >= all[index - 1])).toBe(true);
  });
  it("needs a measured wall and enough tracking", () => {
    expect(buildReplayTrack(climb(steady()), undefined)).toBeUndefined();
    expect(buildReplayTrack(climb(steady().slice(0, 4)), calibration)).toBeUndefined();
    expect(buildReplayTrack(undefined, calibration)).toBeUndefined();
  });
  it("plays the same after a climb is saved", () => {
    const result = climb(steady());
    const saved = compactBiomechanicsSession({ version: 1, calibration, settings: result.settings, result });
    const twice = compactBiomechanicsSession(saved);
    expect(twice).toEqual(saved);
    const body = buildReplayTrack(saved.result, saved.calibration)!.at(2).body!;
    expect(Object.keys(body).sort()).toEqual(Object.keys(REPLAY_JOINTS).sort());
    expect(body.kneeL![1]).toBeCloseTo(5, 2);
  });
});

it("sends the drawn climber from the mats to the pad with every joint in place", () => {
  const track = buildDemoClimb();
  expect(track.duration).toBe(DEMO_SECONDS);
  for (let time = 0; time <= DEMO_SECONDS; time += .1) {
    const { body, center } = track.at(time);
    expect(Object.keys(body!)).toHaveLength(13);
    expect([...Object.values(body!).flat(), ...center!].every(Number.isFinite)).toBe(true);
  }
  const top = track.at(DEMO_SECONDS).body!;
  expect(Math.max(top.wristL![1], top.wristR![1])).toBeCloseTo(14.7, 1);
});
