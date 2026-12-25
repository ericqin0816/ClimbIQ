/**
 * Start beeps, a climber who leaves on the last one, and a clock on the wall
 * that stops at a known time. Everything is drawn, so this tests the question
 * the app asks and what it does with the answer, never real-wall accuracy.
 *   node e2e/wall-clock.mjs [--only=choose,refuse] [--jobs=N]
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { drawClock } from "../src/lib/wallClock/__fixtures__/drawClock.ts";
import { runPhases } from "./suite.mjs";

const bundled = path.resolve("node_modules/.climbiq-tools/imageio_ffmpeg/binaries/ffmpeg-win-x86_64-v7.1.exe");
const ffmpeg = process.env.CLIMBIQ_FFMPEG ?? (existsSync(bundled) ? bundled : "ffmpeg");
const work = path.resolve("test-results/wall-clock");
await mkdir(work, { recursive: true });
const RATE = 30, SECONDS = 16, START = 4, WIDTH = 640, HEIGHT = 360, SOUND_RATE = 16000;

function encode(file, frames, wave) {
  return new Promise((done, fail) => {
    const child = spawn(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-i", wave, "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${WIDTH}x${HEIGHT}`, "-r", String(RATE), "-i", "-",
      "-map", "1:v", "-map", "0:a", "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-shortest", file], { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });
    let problem = "";
    child.stderr.on("data", chunk => { problem += chunk; });
    child.on("error", fail);
    child.on("close", code => code === 0 ? done(file) : fail(new Error(problem.slice(-400))));
    (async () => { for (const frame of frames()) if (!child.stdin.write(frame)) await new Promise(ready => child.stdin.once("drain", ready)); child.stdin.end(); })().catch(fail);
  });
}

/** Two beeps and a higher one, a second apart, as a 16-bit WAV file. */
async function beeps(file) {
  const count = SECONDS * SOUND_RATE, wav = Buffer.alloc(44 + count * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + count * 2, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(SOUND_RATE, 24); wav.writeUInt32LE(SOUND_RATE * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(count * 2, 40);
  for (let index = 0; index < count; index++) {
    const time = index / SOUND_RATE, tone = [[START - 2, 554, 0.15], [START - 1, 554, 0.15], [START, 1108, 0.3]].find(([at, , length]) => time >= at && time < at + length);
    const value = (Math.random() - 0.5) * 0.02 + (tone ? 0.3 * Math.sin(2 * Math.PI * tone[1] * time) : 0);
    wav.writeInt16LE(Math.round(value * 32767), 44 + index * 2);
  }
  await writeFile(file, wav);
  return file;
}

/** `clocks` are the times at which each lane's clock stops. */
async function film(name, clocks) {
  const paint = (x, y) => 128 + 25 * Math.sin(x * 0.11 + Math.sin(y * 0.05) * 2) + 20 * Math.sin(y * 0.08 + x * 0.02);
  const wall = Buffer.alloc(WIDTH * HEIGHT * 3);
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) wall.fill(Math.round(paint(x, y)), (y * WIDTH + x) * 3, (y * WIDTH + x) * 3 + 3);
  function* frames() {
    for (let index = 0; index < SECONDS * RATE; index++) {
      const time = index / RATE, frame = Buffer.from(wall);
      clocks.forEach((stop, lane) => {
        const left = 60 + lane * 330, shown = Math.max(0, Math.min(stop, time - START)).toFixed(2);
        const clock = drawClock(shown, { x: left + 20, y: 24, tall: 26, width: WIDTH, height: 70 });
        for (let y = 10; y < 60; y++) clock.rgb.subarray((y * WIDTH + left) * 3, (y * WIDTH + left + 110) * 3).forEach((value, at) => { frame[(y * WIDTH + left) * 3 + at] = value; });
        const climbed = Math.max(0, Math.min(1, (time - START) / stop)), middle = Math.round(320 - climbed * 230), x0 = left + 40;
        for (let y = middle - 26; y < Math.min(HEIGHT, middle + 26); y++) for (let x = x0; x < x0 + 30; x++) frame.fill((x >> 3) + (y >> 3) & 1 ? 235 : 20, (y * WIDTH + x) * 3, (y * WIDTH + x) * 3 + 3);
      });
      yield frame;
    }
  }
  return encode(path.join(work, `${name}.mp4`), frames, await beeps(path.join(work, `${name}.wav`)));
}

const picker = `(() => { const group = document.querySelector('.wall-clock-picker');
  return group && { heading: group.querySelector('h2').textContent, choices: [...group.querySelectorAll('button[aria-label]')].map(button => button.getAttribute('aria-label')),
    pictures: [...group.querySelectorAll('canvas')].every(canvas => canvas.width > 20 && canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some(value => value > 0 && value < 255)),
    otherPrompt: Boolean(document.querySelector('.next-step-card')) }; })()`;
const times = async app => Object.fromEntries((await app.dataset()).acceptedTimestamps.map(marker => [marker.markerId, { time: marker.acceptedRawTime, mode: marker.acceptanceMode }]));
const close = (actual, expected, what) => assert(actual !== null && Math.abs(actual - expected) <= 0.05, `${what}: ${actual} instead of ${expected}`);
const ask = async (start, file, result) => {
  const app = await start();
  await app.upload(file);
  await app.selectScope("timing-only");
  await app.analyze(90000);
  result.offered = await app.evaluate(picker);
  assert(result.offered, `No clock was offered: ${await app.evaluate(app.statusText)}`);
  assert.equal(result.offered.pictures, true, "The clock is not shown next to its digits.");
  assert.equal(result.offered.otherPrompt, false, "Two questions are asked at once.");
  const before = await times(app);
  close(before.startSignal.time, START, "start");
  assert.equal(before.finishPad.time, null, "The clock was used before anyone confirmed it.");
  return app;
};
const press = async (app, target) => {
  await app.evaluate(`${target}.click()`);
  await app.until(`!document.querySelector('.wall-clock-picker') && ${app.idle}`, "the answer is taken", 60000);
};

const report = await runPhases("wall-clock", [
  { name: "choose", async run(start, result) {
    const app = await ask(start, await film("choose", [6.36]), result);
    assert.deepEqual(result.offered.choices, ["Use 6.36 seconds"]);
    await press(app, "document.querySelector('.wall-clock-picker button[aria-label]')");
    const { startSignal, finishPad } = await times(app);
    assert(Math.abs(finishPad.time - startSignal.time - 6.36) < 0.0015, `The climb lasts ${finishPad.time - startSignal.time}.`);
    assert.equal(finishPad.mode, "manual-entry");
    // Another run keeps the finish the user confirmed.
    await app.analyze(60000);
    assert.equal((await times(app)).finishPad.time, finishPad.time);
  } },
  { name: "refuse", async run(start, result) {
    const app = await ask(start, await film("refuse", [6.36]), result);
    await press(app, "document.querySelector('.wall-clock-picker .quiet')");
    const after = await times(app);
    close(after.startSignal.time, START, "start");
    assert.equal(after.finishPad.time, null, "A clock that was turned down set the finish.");
    assert.equal(await app.evaluate("Boolean(document.querySelector('.next-step-card'))"), true, "Nothing says what to do next.");
  } },
]);
await writeFile(path.join(work, "report.json"), JSON.stringify(report, null, 2));
