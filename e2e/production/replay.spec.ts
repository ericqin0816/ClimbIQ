import { test, expect } from "./fixtures";
import { createPracticeSession } from "../../src/lib/practiceRecordings";
import { buildWallCalibration } from "../../src/lib/wallCalibration";

/** A straight, evenly paced climb: 1 m to 13 m between the practice clip's start and finish. */
function trackedSession(name: string, seconds: number) {
  const session = createPracticeSession("a");
  const settings = { sampleFps: 10 as const, minVisibility: .5, minMassCoverage: .7, smoothingWindowSeconds: .2, anthropometricModel: "athletevision-published-male-reference" as const };
  const frames = Array.from({ length: Math.round(seconds * 10) + 1 }, (_, index) => {
    const height = 1 + 12 * index / (seconds * 10), wall = { xMeters: 1.5, yMeters: height }, image = { x: .5, y: 1 - height / 15 };
    const joint = (id: number, x: number, up: number) => ({ index: id, x: .5 + x / 3, y: image.y - up / 15, z: 0, visibility: .95 });
    return { rawTime: 1 + index / 10, climbTime: index / 10, poseDetected: true, poseSelected: true, valid: true, massCoverage: 1, meanVisibility: .95,
      imageCom: image, wallCom: wall, smoothedWallCom: wall, speedMps: 12 / seconds, verticalSpeedMps: 12 / seconds,
      landmarks: [joint(11, -.2, .4), joint(12, .2, .4), joint(13, -.3, .6), joint(14, .3, .6), joint(15, -.2, .85), joint(16, .2, .85),
        joint(23, -.12, 0), joint(24, .12, 0), joint(25, -.25, -.4), joint(26, .25, -.4), joint(27, -.2, -.8), joint(28, .2, -.8)] };
  });
  return { ...session, id: `replay-${name}`, attemptLineageId: `replay-${name}`, name,
    timestamps: session.timestamps.map(marker => marker.id === "finishPad" ? { ...marker, rawTime: 1 + seconds, climbTime: seconds } : marker),
    biomechanics: { version: 1 as const, settings, calibration: buildWallCalibration([{ x: 0, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 0 }, { x: 0, y: 0 }], 1, true),
      result: { version: 1, createdAt: "2026-12-23T00:00:00.000Z", method: "MediaPipe Pose Landmarker", model: "Pose Landmarker Full", modelVersion: "float16/1",
        coordinateSystem: "calibrated-wall-plane", startRawTime: 1, endRawTime: 1 + seconds, settings, frames, warnings: [],
        metrics: { requestedFrames: frames.length, detectedFrames: frames.length, validFrames: frames.length, trackingCoverage: 1, validCoverage: 1, meanMassCoverage: 1, quality: "High" } } } };
}

test("a saved climb replays without its video and races another", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.locator("[data-session-storage-state]")).toHaveAttribute("data-session-storage-state", "ready");
  for (const session of [trackedSession("Slower run", 5.6), trackedSession("Quick run", 5)]) {
    await page.locator('input[accept="application/json,.json"]').setInputFiles({ name: "climb.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(session)) });
    await expect(page.locator(".library-transfer")).toContainText(session.name);
  }
  const replay = page.getByRole("region", { name: "Replay", exact: true }), position = replay.getByLabel("Replay position");
  await replay.scrollIntoViewIfNeeded();
  await expect(replay).toHaveAttribute("data-playing", "false"); // Reduced motion: nothing starts by itself.

  await position.fill("2.5");
  await expect(replay.locator(".replay-stats")).toContainText("7.0 m");
  await replay.getByRole("button", { name: "Play", exact: true }).click();
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(2.7);
  await replay.getByRole("button", { name: "Pause", exact: true }).click();

  // Something is painted: the climber's spotlight makes the wall brighter than the hall.
  const painted = await replay.locator("canvas").evaluate((canvas: HTMLCanvasElement) =>
    new Set(canvas.getContext("2d")!.getImageData(0, canvas.height / 2, canvas.width, 1).data).size);
  expect(painted).toBeGreaterThan(20);

  await replay.getByLabel("Race a saved climb").selectOption({ label: "Slower run, 5.60 s" });
  await position.fill(String(await position.getAttribute("max")));
  await expect(replay.locator(".replay-stats")).toContainText("0.60 s faster");
  await expect(replay.getByRole("button", { name: "Play again", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
