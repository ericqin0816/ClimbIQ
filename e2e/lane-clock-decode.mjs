import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { build, preview } from "vite";
import { createProtocolClient } from "./cdp-client.mjs";
import { startTestBrowser } from "./test-browser.mjs";
import { productionHeadersPlugin, productionPreviewHeaders } from "../scripts/lib/production-headers.mjs";

// Encoded synthetic clocks, checked in a production bundle under the deployed
// CSP. Every frame carries its own number, so times are compared with pixels.
//   node e2e/lane-clock-decode.mjs                 synthetic checks
//   node e2e/lane-clock-decode.mjs --measure FILE  local timing, player and FFmpeg agreement
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const work = path.join(root, "test-results/lane-clock-decode");
const clips = path.join(work, "clips"), site = path.join(work, "site"), outDir = path.join(work, "dist");
const ffmpeg = process.env.CLIMBIQ_FFMPEG ?? "ffmpeg";
const run = promisify(execFile);
const measured = process.argv[2] === "--measure" ? process.argv.slice(3) : null;
const ff = (...args) => run(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...args], { windowsHide: true, maxBuffer: 1 << 30, encoding: "buffer" });
await Promise.all([clips, site].map(directory => mkdir(directory, { recursive: true })));

const WIDTH = 384, HEIGHT = 672, BITS = 10, FPS = 30, FRAMES = 120;
const QUADRANTS = [["red", 0, 0], ["0x00C000", 1, 0], ["blue", 0, 1], ["0xE0E0E0", 1, 1]];
const COLOURS = [[255, 0, 0], [0, 192, 0], [0, 0, 255], [224, 224, 224]];

/** Four coloured corners show orientation; ten black/white cells give the frame number. */
function picture(extra = "") {
  const corners = QUADRANTS.map(([colour, x, y]) => `drawbox=x=${x * WIDTH / 2}:y=${y * HEIGHT / 2}:w=${WIDTH / 2}:h=${HEIGHT / 2}:color=${colour}:t=fill`);
  const bits = Array.from({ length: BITS }, (_, bit) => [`drawbox=x=${32 + bit * 32}:y=320:w=32:h=32:color=black:t=fill`,
    `drawbox=x=${32 + bit * 32}:y=320:w=32:h=32:color=white:t=fill:enable='mod(floor(n/${2 ** bit}),2)'`]).flat();
  return [...corners, ...bits, "scale=out_color_matrix=bt709:out_range=tv", "format=yuv420p", extra].filter(Boolean).join(",");
}
const source = (fps = FPS, frames = FRAMES) => ["-f", "lavfi", "-i", `color=c=black:s=${WIDTH}x${HEIGHT}:r=${fps}:d=${frames / fps}`];
const encode = (bframes = 3) => ["-c:v", "libx264", "-crf", "14", "-bf", String(bframes), "-g", "30", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", "-an"];

/** Rewrite the single edit-list entry; optionally play two separate segments. */
async function rewriteEdit(from, to, change) {
  const bytes = await readFile(path.join(clips, from));
  const elst = bytes.indexOf("elst"), mdhd = bytes.indexOf("mdhd"), mvhd = bytes.indexOf("mvhd");
  assert.equal(bytes.readUInt32BE(elst + 8), 1);
  const movie = bytes.readUInt32BE(mvhd + 16), media = bytes.readUInt32BE(mdhd + 16), start = bytes.readInt32BE(elst + 16);
  const entry = (from, to) => {
    const row = Buffer.alloc(12);
    row.writeUInt32BE(Math.round((to - from) * movie), 0); row.writeInt32BE(start + Math.round(from * media), 4); row.writeUInt32BE(0x10000, 8);
    return row;
  };
  const rows = change.map(([from, to]) => entry(from, to));
  const added = (rows.length - 1) * 12;
  // The index follows the media data here, so growing it moves no sample.
  assert(bytes.indexOf("moov") > bytes.indexOf("mdat"));
  for (const name of ["elst", "edts", "trak", "moov"]) { const at = bytes.indexOf(name) - 4; bytes.writeUInt32BE(bytes.readUInt32BE(at) + added, at); }
  bytes.writeUInt32BE(rows.length, elst + 8);
  const shown = Math.round(change.reduce((sum, [from, to]) => sum + to - from, 0) * movie);
  bytes.writeUInt32BE(shown, mvhd + 20);
  bytes.writeUInt32BE(shown, bytes.indexOf("tkhd") + 24);
  await writeFile(path.join(clips, to), Buffer.concat([bytes.subarray(0, elst + 12), ...rows, bytes.subarray(elst + 24)]));
}

const all = Array.from({ length: FRAMES }, (_, index) => index);
const fixtures = [
  { name: "normal.mp4", numbers: all },
  { name: "rotated-90.mp4", numbers: all }, { name: "rotated-180.mp4", numbers: all }, { name: "rotated-270.mp4", numbers: all },
  { name: "variable-rate.mov", numbers: all.filter(n => n < 40 || n % 3 === 0) },
  { name: "delayed-start.mp4", numbers: all, firstTime: 1.5 },
  { name: "delayed-start.webm", numbers: all, firstTime: 1.5 },
  { name: "high-rate-240.mp4", numbers: Array.from({ length: 480 }, (_, index) => index) },
  // Cut 10 ms into frame 15, as a phone trim does, with undisplayed frames kept.
  // Chromium discards the partial frame and starts the clock at frame 16.
  { name: "trimmed.mp4", numbers: all.slice(16, 105), firstTime: 0 },
  // Frames 15-44, then 75-104. Only the player can place these, with some gaps.
  { name: "two-segments.mp4", decoder: "seek", numberAt: time => Math.round(time < 1 ? 15 + time * FPS : 75 + (time - 1) * FPS) },
];

async function makeFixtures() {
  await Promise.all([
    ff(...source(), "-vf", picture(), ...encode(), path.join(clips, "normal.mp4")),
    ...[["90", "transpose=1"], ["180", "hflip,vflip"], ["270", "transpose=2"]].map(async ([angle, turn]) => {
      const upright = path.join(clips, `coded-${angle}.mp4`);
      await ff(...source(), "-vf", picture(turn), ...encode(), upright);
      await ff("-display_rotation", angle, "-i", upright, "-c", "copy", path.join(clips, `rotated-${angle}.mp4`));
    }),
    ff(...source(), "-vf", picture("select='lt(n,40)+not(mod(n,3))'"), "-fps_mode", "vfr", ...encode(2), path.join(clips, "variable-rate.mov")),
    ff("-itsoffset", "1.5", ...source(), "-vf", picture(), ...encode(), path.join(clips, "delayed-start.mp4")),
    ff("-itsoffset", "1.5", ...source(), "-vf", picture(), "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-crf", "20", "-b:v", "0", path.join(clips, "delayed-start.webm")),
    ff(...source(240, 480), "-vf", picture(), ...encode(), path.join(clips, "high-rate-240.mp4")),
  ]);
  await rewriteEdit("normal.mp4", "trimmed.mp4", [[15 / FPS + 0.01, 104.5 / FPS]]);
  await rewriteEdit("normal.mp4", "two-segments.mp4", [[0.5, 1.5], [2.5, 3.5]]);
}

async function buildSite() {
  const library = path.join(root, "src/lib/laneClock").replaceAll("\\", "/");
  await writeFile(path.join(site, "index.html"), '<!doctype html><meta charset="utf-8"><title>Lane clock decode test</title><script type="module" src="/entry.js"></script><input id="files" type="file">');
  await writeFile(path.join(site, "entry.js"), `import { analyzeLaneClock } from "${library}/analyzeLaneClock.ts";
    window.analyzeLaneClock = analyzeLaneClock; window.loadReader = () => import("${library}/readFrameGrid.ts");`);
  // The fit is another module's job. Here it only reports what reached the worker.
  await writeFile(path.join(site, "fit.js"), `export const fitLaneClocks = (grid, options) => ({ clocks: [], reason: JSON.stringify({
    columns: grid.columns, rows: grid.rows, first: grid.times[0], last: grid.times.at(-1), bytes: grid.rgb.length, options,
    hash: grid.rgb.reduce((hash, value) => Math.imul(hash ^ value, 16777619) >>> 0, 2166136261) }) });`);
  const plugins = () => [{ name: "report-grid-instead-of-fit", enforce: "pre", resolveId: id => id.endsWith("/fitLaneClock") ? path.join(site, "fit.js") : null }];
  await build({ root: site, configFile: false, logLevel: "error", plugins: plugins(), worker: { plugins }, build: { outDir, emptyOutDir: true } });
  const assets = path.join(outDir, "assets");
  return Object.fromEntries(await Promise.all((await readdir(assets)).map(async name => {
    const bytes = await readFile(path.join(assets, name));
    return [name, { bytes: (await stat(path.join(assets, name))).size, gzip: gzipSync(bytes).length }];
  })));
}

const report = { synthetic: !measured, outcomes: [] };
let server, browser, socket, send;
try {
  const [assets] = await Promise.all([buildSite(), measured ? undefined : makeFixtures()]);
  report.assets = assets;
  server = await preview({ root: site, configFile: false, logLevel: "error", plugins: [productionHeadersPlugin()], build: { outDir },
    preview: { host: "127.0.0.1", port: 0, headers: productionPreviewHeaders } });
  const url = `http://127.0.0.1:${server.httpServer.address().port}/`;
  assert.match((await fetch(url)).headers.get("content-security-policy") ?? "", /worker-src 'self'/, "The test page must run under the deployed CSP");
  browser = await startTestBrowser({ label: "lane-clock", startupMs: 30_000, port: 0 });
  const target = await (await fetch(`http://127.0.0.1:${browser.port}/json/new?${encodeURIComponent(url)}`, { method: "PUT" })).json();
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  ({ send } = createProtocolClient(socket, { timeoutMs: 180_000 }));
  const evaluate = async expression => {
    const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    return reply.result.value;
  };
  await send("Runtime.enable");
  for (let attempt = 0; !(await evaluate("Boolean(window.analyzeLaneClock)").catch(() => false)); attempt++) {
    if (attempt > 100) throw new Error("The test page did not load.");
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  report.browser = (await send("Browser.getVersion")).product;
  const input = (await send("Runtime.evaluate", { expression: "document.getElementById('files')" })).result.objectId;
  const choose = file => send("DOM.setFileInputFiles", { objectId: input, files: [path.resolve(file)] });

  if (measured) {
    for (const file of measured) {
      await choose(file);
      const outcome = await evaluate(`(${measureInPage})()`);
      const { sample, size, ...rest } = outcome;
      const entry = { file: path.basename(file), ...rest, ffmpeg: await compareWithFfmpeg(file, sample, size) };
      report.outcomes.push(entry);
      console.log(JSON.stringify(entry));
    }
  } else {
    for (const fixture of fixtures) {
      await choose(path.join(clips, fixture.name));
      const outcome = await evaluate(`(${inspectInPage})(${JSON.stringify({ WIDTH, HEIGHT, BITS })})`);
      report.outcomes.push({ fixture: fixture.name, ...outcome });
      checkFixture(fixture, outcome);
    }
    await choose(path.join(clips, "high-rate-240.mp4"));
    report.lifecycle = await evaluate(`(${lifecycleInPage})()`);
    const { cancelled, unreadable, windowed, workers, seeked } = report.lifecycle;
    assert.equal(cancelled.name, "AbortError");
    assert(cancelled.afterAbortMs < 100, `Cancel took ${cancelled.afterAbortMs} ms`);
    assert.equal(cancelled.lateProgress, 0);
    assert.equal(workers.created, workers.terminated);
    assert.match(unreadable, /could not read the recording/);
    assert.deepEqual([windowed.first, windowed.last, windowed.count], [0.5, 1, 121]);
    assert.equal(seeked.source, "seek");
    assert(seeked.count >= 45, `Seeking read ${seeked.count} frames`);
  }
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.error = error.stack ?? String(error);
  process.exitCode = 1;
} finally {
  await writeFile(path.join(work, measured ? "measure.json" : "report.json"), JSON.stringify(report, null, 2));
  if (!measured) for (const { fixture, source, times, compared, worstTimeDifference, worker } of report.outcomes) {
    console.log(`${fixture}: ${source}, ${times.length} frames, ${compared} player checks, worst ${worstTimeDifference}s, ${Math.round(worker.elapsedMs)} ms`);
  }
  console.log(JSON.stringify({ passed: report.passed, error: report.error, browser: report.browser, lifecycle: report.lifecycle, assets: report.assets }, null, 1));
  // Last, so a slow browser exit cannot hide the results.
  try { await browser?.close(send); } finally { socket?.close(); await server?.close(); }
}

function checkFixture(fixture, outcome) {
  const label = fixture.name;
  assert.equal(outcome.source, fixture.decoder ?? "webcodecs", label);
  assert.deepEqual([outcome.columns, outcome.rows], [96, 168], label);
  if (fixture.numbers) assert.deepEqual(outcome.numbers, fixture.numbers, `${label} frame numbers`);
  if (fixture.firstTime !== undefined) assert.equal(outcome.times[0], fixture.firstTime, `${label} first time`);
  assert(outcome.times.every((time, index) => !index || time > outcome.times[index - 1]), `${label} times must increase`);
  if (fixture.numberAt) {
    assert(outcome.numbers.length >= 40, `${label} read ${outcome.numbers.length} frames`);
    assert.deepEqual(outcome.numbers, outcome.times.map(fixture.numberAt), `${label} frame numbers`);
    assert.equal(outcome.worker.decoder, "seek", label);
    return;
  }
  // The same frame number and presentation time as the visible player.
  assert(outcome.compared >= 8, label);
  assert.deepEqual(outcome.disagreements, [], `${label} player agreement`);
  assert(outcome.worstTimeDifference < 2e-6, `${label} differs by ${outcome.worstTimeDifference}s`);
  outcome.corners.forEach((colour, index) => colour.forEach((value, channel) =>
    assert(Math.abs(value - COLOURS[index][channel]) <= 8, `${label} corner ${index} is ${colour}`)));
  // The worker saw exactly the grid the page-side reader produced.
  assert.equal(outcome.worker.frameCount, outcome.times.length, label);
  assert.equal(outcome.worker.decoder, outcome.source, label);
  assert.deepEqual([outcome.worker.grid.first, outcome.worker.grid.last], [outcome.times[0], outcome.times.at(-1)], label);
  if (outcome.source === "webcodecs") assert.equal(outcome.worker.grid.hash, outcome.hash, label);
  assert.deepEqual(outcome.worker.grid.options, { minimumTotal: 4 }, label);
}

async function inspectInPage({ WIDTH, HEIGHT, BITS }) {
  const file = document.getElementById("files").files[0];
  const { readFrameGrid } = await window.loadReader();
  const grid = await readFrameGrid(file);
  const { columns, rows, times, rgb } = grid;
  const at = (frame, x, y) => { const from = ((frame * rows + Math.floor(y * rows)) * columns + Math.floor(x * columns)) * 3; return Array.from(rgb.subarray(from, from + 3)); };
  const numberFrom = read => Array.from({ length: BITS }, (_, bit) => read((48 + bit * 32) / WIDTH, 336 / HEIGHT)[1] > 128 ? 2 ** bit : 0).reduce((a, b) => a + b);
  const numbers = Array.from(times, (_, frame) => numberFrom((x, y) => at(frame, x, y)));
  const video = document.createElement("video");
  video.muted = true; video.preload = "auto"; video.src = URL.createObjectURL(file);
  await new Promise((resolve, reject) => { video.onloadeddata = resolve; video.onerror = () => reject(new Error("The player rejected the fixture.")); });
  const canvas = new OffscreenCanvas(WIDTH, HEIGHT), context = canvas.getContext("2d", { willReadFrequently: true });
  const disagreements = [];
  let compared = 0, worstTimeDifference = 0;
  const step = Math.max(1, Math.floor(times.length / 12));
  for (let index = 0; index < times.length - 2; index += step) {
    video.currentTime = (times[index] + times[index + 1]) / 2;
    await new Promise(resolve => { video.onseeked = resolve; });
    await new Promise(resolve => setTimeout(resolve, 20));
    const frame = new VideoFrame(video), shown = frame.timestamp / 1e6;
    frame.close();
    context.drawImage(video, 0, 0, WIDTH, HEIGHT);
    const number = numberFrom((x, y) => Array.from(context.getImageData(x * WIDTH, y * HEIGHT, 1, 1).data));
    compared++;
    if (number !== numbers[index]) disagreements.push({ time: times[index], shown, number, expected: numbers[index] });
    worstTimeDifference = Math.max(worstTimeDifference, Math.abs(shown - times[index]));
  }
  URL.revokeObjectURL(video.src);
  const { reason, ...worker } = await window.analyzeLaneClock(file, { minimumTotal: 4 });
  return { source: grid.source, columns, rows, times: Array.from(times), numbers, compared, disagreements, worstTimeDifference,
    corners: [[.25, .25], [.75, .25], [.25, .75], [.75, .75]].map(([x, y]) => at(1, x, y)),
    hash: rgb.reduce((hash, value) => Math.imul(hash ^ value, 16777619) >>> 0, 2166136261), worker: { ...worker, grid: JSON.parse(reason) } };
}

async function lifecycleInPage() {
  const file = document.getElementById("files").files[0], NativeWorker = window.Worker;
  const workers = { created: 0, terminated: 0 };
  window.Worker = class extends NativeWorker {
    constructor(...args) { super(...args); workers.created++; }
    terminate() { if (!this.ended) { this.ended = true; workers.terminated++; } super.terminate(); }
  };
  try {
    const controller = new AbortController();
    let abortedAt = 0, lateProgress = 0;
    const cancelled = await window.analyzeLaneClock(file, { signal: controller.signal, onProgress(stage, fraction) {
      if (abortedAt) lateProgress++;
      else if (stage === "decode" && fraction > 0) { abortedAt = performance.now(); controller.abort(); }
    } }).then(() => ({ name: "resolved" }), error => ({ name: error.name, afterAbortMs: performance.now() - abortedAt }));
    await new Promise(resolve => setTimeout(resolve, 300));
    const unreadable = await window.analyzeLaneClock(new Blob([new Uint8Array(4096)], { type: "video/mp4" })).then(() => "resolved", error => error.message);
    const { readFrameGrid } = await window.loadReader();
    const part = await readFrameGrid(file, { window: { start: 0.5, end: 1 } });
    const Decoder = window.VideoDecoder;
    window.VideoDecoder = undefined;
    const seeked = await readFrameGrid(file).finally(() => { window.VideoDecoder = Decoder; });
    return { cancelled: { ...cancelled, lateProgress }, unreadable, workers, windowed: { first: part.times[0], last: part.times.at(-1), count: part.times.length },
      seeked: { source: seeked.source, count: seeked.times.length } };
  } finally { window.Worker = NativeWorker; }
}

async function measureInPage() {
  const file = document.getElementById("files").files[0];
  const { readFrameGrid } = await window.loadReader();
  const runs = [];
  for (let index = 0; index < 3; index++) { const result = await window.analyzeLaneClock(file); runs.push(Math.round(result.elapsedMs)); }
  const { times, rgb, columns, rows, source } = await readFrameGrid(file);
  const video = document.createElement("video");
  video.muted = true; video.preload = "auto"; video.src = URL.createObjectURL(file);
  await new Promise((resolve, reject) => { video.onloadeddata = resolve; video.onerror = () => reject(new Error("The player rejected the recording.")); });
  let compared = 0, same = 0, worst = 0;
  const others = [], step = Math.max(1, Math.floor(times.length / 60));
  for (let index = 0; index < times.length - 1; index += step) {
    video.currentTime = (times[index] + times[index + 1]) / 2;
    await new Promise(resolve => { video.onseeked = resolve; });
    await new Promise(resolve => setTimeout(resolve, 10));
    const frame = new VideoFrame(video), difference = Math.abs(frame.timestamp / 1e6 - times[index]);
    frame.close();
    compared++;
    if (difference < 2e-6) same++; else others.push([index, times[index], difference]);
    worst = Math.max(worst, difference);
  }
  const frameBytes = columns * rows * 3, picks = [];
  for (let index = 5; index < times.length - 5; index += Math.ceil(times.length / 60)) picks.push(index);
  const bytes = new Uint8Array(picks.length * frameBytes);
  picks.forEach((index, slot) => bytes.set(rgb.subarray(index * frameBytes, (index + 1) * frameBytes), slot * frameBytes));
  let binary = "";
  for (let from = 0; from < bytes.length; from += 32768) binary += String.fromCharCode(...bytes.subarray(from, from + 32768));
  return { elapsedMs: runs, frameCount: times.length, decoder: source, first: Array.from(times.slice(0, 3)), last: times.at(-1),
    player: { duration: video.duration, compared, same, worst, others: others.slice(0, 5) }, sample: { picks, rgb: btoa(binary) }, size: { columns, rows } };
}

/** FFmpeg may drop the frame that covers a trimmed start, so allow a whole-frame offset. */
async function compareWithFfmpeg(file, sample, { columns, rows }) {
  const { stdout } = await ff("-i", file, "-map", "0:v:0", "-fps_mode", "passthrough", "-vf",
    `scale=${columns}:${rows}:flags=area+accurate_rnd+full_chroma_int:in_color_matrix=bt709:in_range=tv`, "-pix_fmt", "rgb24", "-f", "rawvideo", "-");
  const ours = Buffer.from(sample.rgb, "base64"), frameBytes = columns * rows * 3;
  let best;
  for (const offset of [-2, -1, 0, 1]) {
    let sum = 0, bias = 0, count = 0, large = 0;
    sample.picks.forEach((index, slot) => {
      const from = (index + offset) * frameBytes;
      if (from < 0 || from + frameBytes > stdout.length) return;
      for (let byte = 0; byte < frameBytes; byte++) {
        const difference = ours[slot * frameBytes + byte] - stdout[from + byte];
        sum += Math.abs(difference); bias += difference; if (Math.abs(difference) > 6) large++; count++;
      }
    });
    const result = { offset, frames: stdout.length / frameBytes, meanAbsolute: +(sum / count).toFixed(3), bias: +(bias / count).toFixed(3), over6Percent: +(100 * large / count).toFixed(3) };
    if (!best || result.meanAbsolute < best.meanAbsolute) best = result;
  }
  return best;
}
