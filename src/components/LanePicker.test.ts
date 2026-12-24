import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { LaneClock } from "../lib/laneClock/types";
import LanePicker, { laneChoiceLabels } from "./LanePicker";

const clock = (x: number, start: number, total: number, concerns: string[] = []): LaneClock => ({
  id: `lane:${x}`, region: { x, y: .8, width: .1, height: .1 }, start: { time: start, previousTime: start - .03 },
  finish: { time: start + total, previousTime: start + total - .03 }, total, confidence: concerns.length ? "Medium" : "High", fit: 1, evidence: [], concerns });

describe("laneChoiceLabels", () => {
  it("names lanes by where they are", () => {
    expect(laneChoiceLabels({ sameLane: false, clocks: [clock(.2, 5, 10.4), clock(.7, 5, 9.1)] })).toEqual(["Left lane", "Right lane"]);
    expect(laneChoiceLabels({ sameLane: false, clocks: [clock(.1, 5, 10), clock(.4, 5, 9), clock(.8, 5, 8)] })).toEqual(["Left lane", "Middle lane", "Right lane"]);
  });

  it("numbers repeat climbs and says where they start in the video", () => {
    expect(laneChoiceLabels({ sameLane: true, clocks: [clock(.3, 3.9, 10), clock(.3, 71.2, 12.5)] })).toEqual(["Climb 1 at 0:03", "Climb 2 at 1:11"]);
  });

  it("adds the time when the side alone is not enough", () => {
    expect(laneChoiceLabels({ sameLane: false, clocks: [clock(.7, 3, 10), clock(.2, 30, 9)] })).toEqual(["Right lane at 0:03", "Left lane at 0:30"]);
    expect(laneChoiceLabels({ sameLane: false, clocks: [clock(.2, 3, 10), clock(.7, 3, 9), clock(.21, 40, 8)] })).toEqual(["Left lane at 0:03", "Right lane at 0:03", "Left lane at 0:40"]);
  });
});

it("offers one button per climb and says why a time is less certain", () => {
  const html = renderToStaticMarkup(createElement(LanePicker, { onChoose() {}, onKeep() {}, choice: { sameLane: false, reason: "Two climbers finished in this video. Which one is you?",
    clocks: [clock(.2, 5, 10.4), clock(.7, 5, 9.1, ["Longer than most speed climbs."])] } }));
  expect(html.match(/<button/g)).toHaveLength(2);
  expect(html).toContain('aria-label="Left lane, 10.40 seconds"');
  expect(html).toContain('aria-label="Right lane, 9.10 seconds. Longer than most speed climbs."');
});
