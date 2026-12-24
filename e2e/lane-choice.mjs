/**
 * Which climb is yours? Synthetic lamps with known times, checked in the app.
 * The lamps are drawn, so this tests the choice and never real-wall accuracy.
 *   node e2e/lane-choice.mjs [--only=race,repeat,official] [--jobs=N]
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { runPhases } from "./suite.mjs";

const bundled = path.resolve("node_modules/.climbiq-tools/imageio_ffmpeg/binaries/ffmpeg-win-x86_64-v7.1.exe");
const ffmpeg = process.env.CLIMBIQ_FFMPEG ?? (existsSync(bundled) ? bundled : "ffmpeg");
const work = path.resolve("test-results/lane-choice");
await mkdir(work, { recursive: true });
const FRAME = 1 / 30;

/** A grey wall. Each lamp glows green, then blue while its climb runs, and a body goes up beside it. */
async function draw(name, duration, lamps) {
  const file = path.join(work, `${name}.mp4`);
  const lights = [], bodies = [];
  for (const { x, climbs } of lamps) {
    const running = climbs.map(([start, finish]) => `between(t,${start - FRAME / 2},${finish - FRAME / 2})`).join("+");
    lights.push(`drawbox=x=${x - 16}:y=572:w=32:h=20:color=0x00FF50:t=fill:enable='not(${running})'`,
      `drawbox=x=${x - 16}:y=572:w=32:h=20:color=0x1040FF:t=fill:enable='${running}'`);
    for (const [start, finish] of climbs) for (let step = 0; step < 40; step++) {
      const at = share => (start + 0.3 + (finish - start - 0.3) * share).toFixed(3);
      bodies.push(`drawbox=x=${x - 12 + (step % 2) * 6}:y=${470 - step * 10}:w=24:h=50:color=0x402818:t=fill:enable='between(t,${at(step / 40)},${at((step + 1) / 40)})'`);
    }
  }
  // A lamp spreads light. A sharp-edged box is what the app calls a graphic.
  const filters = [...lights, "gblur=sigma=13:steps=3", ...bodies, "noise=alls=4:allf=t"];
  await promisify(execFile)(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=c=0x808488:s=360x640:r=30:d=${duration}`,
    "-vf", filters.join(","), "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", "-an", file], { windowsHide: true });
  return file;
}

const race = () => draw("race", 16, [{ x: 100, climbs: [[3, 11]] }, { x: 260, climbs: [[3, 13.5]] }]);
const repeat = () => draw("repeat", 32, [{ x: 180, climbs: [[3, 11], [18, 27.5]] }]);
const single = name => draw(name, 16, [{ x: 180, climbs: [[3, 11]] }]);

const picker = `(() => { const group = document.querySelector('.lane-picker');
  return group && { heading: group.querySelector('h2').textContent, choices: [...group.querySelectorAll('button[aria-label]')].map(button => button.getAttribute('aria-label')) }; })()`;
const times = async app => {
  const markers = (await app.dataset()).acceptedTimestamps;
  return Object.fromEntries(markers.map(marker => [marker.markerId, { time: marker.acceptedRawTime, mode: marker.acceptanceMode }]));
};
const close = (actual, expected, what) => assert(actual !== null && Math.abs(actual - expected) <= FRAME + 0.002, `${what}: ${actual} instead of ${expected}`);
const open = async (start, file) => { const app = await start(); await app.upload(file); await app.selectScope("timing-only"); return app; };
const choose = async (app, index) => {
  await app.evaluate(`document.querySelectorAll('.lane-picker button[aria-label]')[${index}].click()`);
  await app.until(`!document.querySelector('.lane-picker') && ${app.idle}`, "the chosen climb is timed", 60000);
};

const report = await runPhases("lane-choice", [
  { name: "race", async run(start, result) {
    const app = await open(start, await race());
    await app.analyze(60000);
    result.offered = await app.evaluate(picker);
    assert.deepEqual(result.offered?.choices.map(label => label.split(",")[0]), ["Left lane", "Right lane"]);
    assert.equal((await times(app)).startSignal.time, null, "A time was accepted before anyone chose.");
    await choose(app, 1);
    const chosen = await times(app);
    close(chosen.startSignal.time, 3, "right start"); close(chosen.finishPad.time, 13.5, "right finish");
    assert.equal(await app.evaluate(picker), null, "The picker stayed after choosing.");
  } },
  { name: "repeat", async run(start, result) {
    const app = await open(start, await repeat());
    await app.analyze(60000);
    result.offered = await app.evaluate(picker);
    assert.deepEqual(result.offered?.choices.map(label => label.split(",")[0]), ["Climb 1 at 0:03", "Climb 2 at 0:18"]);
    await choose(app, 1);
    let chosen = await times(app);
    close(chosen.startSignal.time, 18, "second start"); close(chosen.finishPad.time, 27.5, "second finish");
    // Asking again must keep the current time until another climb is picked.
    await app.analyze(60000);
    assert.equal((await app.evaluate(picker))?.choices.length, 2);
    assert.deepEqual(await times(app), chosen, "Asking which climb replaced the last answer.");
    await choose(app, 0);
    chosen = await times(app);
    close(chosen.startSignal.time, 3, "first start"); close(chosen.finishPad.time, 11, "first finish");
  } },
  { name: "official", async run(start, result) {
    const app = await open(start, await single("official"));
    const official = async value => {
      await app.evaluate(`(() => { const input = [...document.querySelectorAll('label')].find(label => /^Official total time/.test(label.textContent.trim()))?.querySelector('input');
        if (!input) throw new Error('No official time field.');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${value}'); input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    };
    await official("9.5");
    result.status = await app.analyze(30000);
    assert.match(result.status, /8\.00 s, but you entered an official time of 9\.50 s/);
    assert.equal((await times(app)).startSignal.time, null, "A time that disagrees with the official one was accepted.");
    await official("8.02");
    await app.analyze(30000);
    const agreed = await times(app);
    close(agreed.startSignal.time, 3, "start"); close(agreed.finishPad.time, 11, "finish");
  } },
]);
await writeFile(path.join(work, "report.json"), JSON.stringify(report, null, 2));
