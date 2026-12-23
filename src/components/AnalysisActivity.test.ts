import { describe, expect, it } from "vitest";
import { readAnalysisStep, readTrackingProgress } from "./AnalysisActivity";

describe("readAnalysisStep", () => {
  it("follows the lane-light path", () => {
    expect(readAnalysisStep("Reading every frame for the lane lights: 43/100…")).toEqual({ path: "lane", step: 0, fraction: .43 });
    expect(readAnalysisStep("Matching the lane lights to your climb…")).toEqual({ path: "lane", step: 1, fraction: 0 });
  });

  it("follows the cue search, which looks for start and finish separately", () => {
    expect(readAnalysisStep("Scanning lane lights: 61/61 frames…")).toEqual({ path: "cues", step: 0, fraction: 1 });
    expect(readAnalysisStep("Inspecting lane 1/1: 40/80 frames for the start-light change…")).toMatchObject({ path: "cues", step: 0, fraction: .5 });
    expect(readAnalysisStep("Start found. Checking the verified lane light for the finish…")).toMatchObject({ path: "cues", step: 1 });
  });

  it("does not guess the path from the shared opening line or unknown text", () => {
    expect(readAnalysisStep("Finding the start signal…")).toBeUndefined();
    expect(readAnalysisStep("Something new")).toBeUndefined();
  });
});

it("reads body tracking progress in order and ignores unknown text", () => {
  const seen = ["Start and lane identified. Detecting the first visible movement…", "Timing finished. Checking that the camera stayed fixed…",
    "Timing finished. Registering the 20 visible route holds...", "Timing finished. Following the climber and calculating center of mass…",
    "Following the climber: 65/130 frames…", "Following the climber: 130/130 frames…"].map(readTrackingProgress);
  expect(seen).toEqual([...seen].sort((a, b) => a! - b!));
  expect(seen[4]).toBeCloseTo(.525);
  expect(readTrackingProgress("Something new")).toBeUndefined();
});
