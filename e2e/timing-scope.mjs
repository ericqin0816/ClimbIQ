/**
 * Real-video full/timing-only parity and workload regression.
 * Run against an immutable production preview with COACHING_ENABLED=0.
 * Example: CLIMBIQ_E2E_URL=http://127.0.0.1:4173 node e2e/timing-scope.mjs
 * No requests, pixels, detections, or marker values are mocked. Automated Start
 * acceptance below is a workflow test, never an independent event annotation.
 *
 * Phases run in their own browsers, up to four at once, which is what makes this
 * quick and also what makes the durations comparable only within one report. Use
 * --jobs=1 when the durations themselves are the point.
 *
 * Options: --files= --repeats= --cue-file= --weak-start= --skip-weak-start
 * --skip-followup --report= --allow-dev, plus --only= and --jobs=.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { appUrl, argument, cueSearchUrl, privateVideo, runPhases, videoDirectory } from "./suite.mjs";

const fileNames = argument("files", process.env.CLIMBIQ_BENCHMARK_FILES ?? "12.24.mov,IMG_9199.MOV").split(",").map(value => value.trim()).filter(Boolean);
const repeats = Number(argument("repeats", "2"));
const cueFile = argument("cue-file", "12.96.mov");
const weakStartFile = argument("weak-start", "IMG_9075.MOV");
const skipWeakStart = process.argv.includes("--skip-weak-start");
const skipFollowup = process.argv.includes("--skip-followup");
const allowDev = process.argv.includes("--allow-dev");
const reportPath = path.resolve(argument("report", "test-results/timing-scope.json"));
const jobs = Math.max(1, Math.min(4, Number(argument("jobs", "4")) || 4));
const modelRequest = url => /\/models\/|\.task(?:\?|$)|vision_wasm|poseInference[.-]worker|\/wasm\//i.test(url);
const laneWorker = url => /\/laneClock\.worker[.-]/i.test(url);
assert(Number.isInteger(repeats) && repeats > 0 && repeats <= 10, "--repeats must be an integer from 1 to 10.");
assert(fileNames.length > 0, "At least one --files recording is required.");

const report = {
  startedAt: new Date().toISOString(), appUrl, videoDirectory, repeats,
  methodology: {
    measurement: "Browser performance.now() immediately before Analyze click to first fully idle UI; 250 ms quiet confirmation is excluded.",
    workload: "Unmodified local recordings, real detectors, no mocked network or inference. No independent timing ground truth is asserted.",
    isolation: "Every run of a pair has its own temporary Chrome profile and an empty cache; alternating pair order.",
    concurrency: jobs === 1 ? "One browser at a time." : `Up to ${jobs} phases at once on one computer, so durations include contention. Use --jobs=1 for durations to quote.`,
    comparison: "Exact accepted Start/Finish values, source, confidence, sampling interval, and acceptance provenance on the same frozen build.",
    timingPaths: "Pairs use the lane clock, which is what a visitor gets. One pair and the weak Start use ?timing=cues, the fallback for walls without a readable light.",
    reverseScope: "The same document runs timing-only, Full, then timing-only again with the model cache deliberately retained. Existing evidence may remain during preflight; no new preview work or retained movement output is allowed after completion.",
    scope: "Desktop browser measurements on these clips only; not iPhone performance or event-accuracy evidence.",
    weakStart: "Automated acceptance of the displayed suggested frame tests continuation only; it is not a verified Start annotation.",
    allowDev,
  },
  passed: false, sourceFingerprints: {}, app: null, pairs: [], laterFull: null, reverseTimingOnly: null, weakStart: null, phases: [],
};

async function sourceFingerprint(fileName) {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(privateVideo(fileName))) { hash.update(chunk); bytes += chunk.length; }
  return { bytes, sha256: hash.digest("hex") };
}

const countWork = `(() => {
  window.__timingScopeWorkerRequests = [];
  window.__timingScopePngEncodes = 0;
  const encode = HTMLCanvasElement.prototype.toDataURL;
  HTMLCanvasElement.prototype.toDataURL = function(...args) {
    if (!args[0] || args[0] === 'image/png') window.__timingScopePngEncodes++;
    return Reflect.apply(encode, this, args);
  };
  if (window.Worker) window.Worker = new Proxy(window.Worker, { construct(target, args, newTarget) {
    window.__timingScopeWorkerRequests.push(String(args[0]));
    return Reflect.construct(target, args, newTarget);
  }});
})();`;

/** A fresh browser with the recording ready to analyze. */
async function openWith(open, fileName, { cues = false, nativeFrames = true } = {}) {
  const app = await open({ url: cues ? cueSearchUrl : appUrl, beforeLoad: nativeFrames ? countWork : `${countWork} Object.defineProperty(window, "VideoFrame", { value: undefined, configurable: true });`, clearCache: true });
  if (!allowDev) assert(!app.build.entryScripts.some(url => url.includes("@vite/client")), "This benchmark requires a frozen production preview; --allow-dev is for workflow debugging only.");
  await app.upload(privateVideo(fileName));
  // The scope choice appears with the video.
  assert.equal(await app.evaluate(`document.querySelector('select[aria-label="Analysis scope"]')?.value`), "full", "Full analysis must remain the default on a fresh page.");
  assert.equal(await app.evaluate("document.querySelector('video')?.currentTime"), 0, "A fresh video must start at the zero cursor.");
  return Object.assign(app, { cues });
}

// Observe the real busy control before clicking. Completion is recorded in the
// browser, so CDP polling and Node scheduling do not inflate measured duration.
async function timedClick(app, selector = "#upload .analyze-button") {
  app.requests.length = 0;
  app.workers.length = 0;
  await app.evaluate(`(() => {
    window.__timingScopeWorkerRequests = [];
    window.__timingScopePngEncodes = 0;
    window.__timingScopeProbe?.stop?.();
    const clicked = document.querySelector(${JSON.stringify(selector)});
    if (!clicked || clicked.disabled) throw new Error('Timed action is unavailable.');
    for (let parent = clicked.parentElement; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS') parent.open = true;
    const initialPreviewSources = new Set([...document.querySelectorAll('.candidate-previews img')].map(image => image.getAttribute('src')));
    const probe = window.__timingScopeProbe = { startedAt: performance.now(), done: false, sawBusy: false,
      idleSince: null, durationMs: null, statusTransitions: [], maxCandidatePreviewImages: 0,
      initialCandidatePreviewImages: document.querySelectorAll('.candidate-previews img').length,
      maxNewCandidatePreviewImages: 0 };
    let frame;
    const sample = () => {
      if (probe.done) return;
      const now = performance.now();
      const run = document.querySelector('#upload .analyze-button');
      const busy = Boolean(run?.disabled);
      probe.sawBusy ||= busy;
      if (probe.sawBusy) {
        const status = document.querySelector('.quick-analysis-box .status-message')?.textContent.trim() ?? '';
        if (status !== probe.statusTransitions.at(-1)?.status && probe.statusTransitions.length < 1000)
          probe.statusTransitions.push({ elapsedMs: now - probe.startedAt, status });
        const previews = [...document.querySelectorAll('.candidate-previews img')];
        probe.maxCandidatePreviewImages = Math.max(probe.maxCandidatePreviewImages, previews.length);
        probe.maxNewCandidatePreviewImages = Math.max(probe.maxNewCandidatePreviewImages,
          previews.filter(image => !initialPreviewSources.has(image.getAttribute('src'))).length);
      }
      if (probe.sawBusy && !busy) {
        probe.idleSince ??= now;
        if (now - probe.idleSince >= 250) { probe.durationMs = probe.idleSince - probe.startedAt; probe.done = true; observer.disconnect(); return; }
      } else probe.idleSince = null;
    };
    const observer = new MutationObserver(sample);
    observer.observe(document.querySelector('main') ?? document.body, { attributes: true, childList: true, subtree: true, characterData: true });
    const tick = () => { sample(); if (!probe.done) frame = requestAnimationFrame(tick); };
    probe.stop = () => { observer.disconnect(); cancelAnimationFrame(frame); };
    clicked.click();
    tick();
  })()`);
  try {
    await app.until("window.__timingScopeProbe?.done", "analysis and queued video work to become idle", 180000);
    return await app.evaluate(`(() => { const { stop, ...measurement } = window.__timingScopeProbe; return measurement; })()`);
  } finally { await app.evaluate(`window.__timingScopeProbe?.stop?.()`).catch(() => undefined); }
}

const markerKeys = ["markerId", "acceptedRawTime", "climbTime", "detectedRawTime", "offsetApplied", "source", "confidence", "observationIntervalSeconds", "accepted", "acceptanceMode", "userAccepted", "userAdjusted"];
function acceptedTiming(dataset) {
  return ["startSignal", "finishPad"].map(id => {
    const marker = dataset.acceptedTimestamps.find(value => value.markerId === id);
    assert(marker, `Dataset is missing ${id}.`);
    return Object.fromEntries(markerKeys.map(key => [key, marker[key] ?? null]));
  });
}

async function collect(app, measurement) {
  const dataset = await app.dataset();
  const dom = await app.evaluate(`({
    selectedScope: document.querySelector('select[aria-label="Analysis scope"]')?.value,
    completedScope: document.querySelector('[data-last-analysis-scope]')?.dataset.lastAnalysisScope
      ?? document.querySelector('[data-analysis-scope]')?.dataset.analysisScope ?? null,
    activeScope: document.querySelector('[data-analysis-scope]')?.dataset.analysisScope ?? null,
    workerRequests: window.__timingScopeWorkerRequests,
    pngFrameEncodes: window.__timingScopePngEncodes,
    candidatePreviewImages: document.querySelectorAll('.candidate-previews img').length,
    routeMarkerCount: document.querySelectorAll('.video-route-hold').length,
    suggestedStart: [...document.querySelectorAll('button')].find(button => button.textContent.includes('Review suggested start'))?.textContent.trim() ?? null,
    status: document.querySelector('.quick-analysis-box .status-message')?.textContent.trim() ?? ''
  })`);
  return {
    timingPath: app.cues ? "cues" : "lane-clock", ...measurement, ...dom, markers: acceptedTiming(dataset),
    otherAcceptedMarkers: dataset.acceptedTimestamps.filter(marker => !["startSignal", "finishPad"].includes(marker.markerId) && marker.acceptedRawTime !== null),
    movementCandidateCount: dataset.candidates.firstMovement.length,
    poseValidFrames: dataset.biomechanics?.result?.metrics?.validFrames ?? 0,
    poseFrameCount: dataset.biomechanics?.result?.frames?.length ?? 0,
    sourceFrameTimingAudit: dataset.sourceFrameTimingAudit,
    hold10EvidencePresent: Boolean(dataset.hold10SecondPassEvidence),
    modelRequests: [...new Set(app.requests.filter(modelRequest))],
    workerTargetsCreated: [...app.workers],
    exceptions: [...app.exceptions],
  };
}

function assertTimingOnly(result, label) {
  assert.equal(result.poseFrameCount, 0, `${label}: timing-only published pose frames.`);
  assert.equal(result.poseValidFrames, 0, `${label}: timing-only published COM measurements.`);
  assert.equal(result.sourceFrameTimingAudit, null, `${label}: timing-only retained a pose sampling audit.`);
  assert.equal(result.hold10EvidencePresent, false, `${label}: timing-only ran the Hold 10 second pass.`);
  assert.equal(result.movementCandidateCount, 0, `${label}: timing-only published movement candidates.`);
  assert.deepEqual(result.otherAcceptedMarkers, [], `${label}: timing-only published movement or Hold 10 markers.`);
  assert.equal(result.candidatePreviewImages, 0, `${label}: timing-only retained candidate previews.`);
  assert.equal(result.maxNewCandidatePreviewImages, 0, `${label}: timing-only generated new candidate previews.`);
  assert.equal(result.pngFrameEncodes, 0, `${label}: timing-only encoded a PNG frame, indicating candidate-preview capture work.`);
  if (result.initialCandidatePreviewImages === 0)
    assert.equal(result.maxCandidatePreviewImages, 0, `${label}: timing-only queued candidate preview work.`);
  assert.equal(result.routeMarkerCount, 0, `${label}: timing-only registered route holds.`);
  assert.deepEqual(result.modelRequests, [], `${label}: timing-only requested pose/model resources.`);
  // The lane clock reads frames in its own worker. Nothing else may start one, and the cue search starts none.
  assert.deepEqual(result.workerRequests.filter(url => result.timingPath === "cues" || !laneWorker(url)), [], `${label}: timing-only constructed a worker.`);
  // CDP reports a new worker before it has an address, so compare how many there were.
  assert.equal(result.workerTargetsCreated.length, result.workerRequests.length, `${label}: CDP observed another worker created during timing-only.`);
  assert(!result.statusTransitions.some(entry => /Detecting the first visible movement|Checking that the camera stayed fixed|Following the climber|Registering the 20|Camera looks stable|Hold 10 second pass/i.test(entry.status)), `${label}: timing-only entered a movement analysis stage.`);
  assert.deepEqual(result.exceptions, [], `${label}: browser raised an uncaught exception.`);
}

/** Movement previews seek the video many times, so they wait for the tools that show them. */
async function assertPreviewsOnDemand(app, label) {
  const images = "document.querySelectorAll('.candidate-previews img').length";
  assert.equal(await app.evaluate(images), 0, `${label}: previews were captured before the review tools opened.`);
  await app.evaluate("(document.getElementById('review-tools').open = true)");
  await app.until(`${images} >= 3 && ${app.idle}`, "movement previews once the review tools are open", 60000);
}

function assertFull(result, label) {
  assert(result.markers.every(marker => marker.acceptedRawTime !== null), `${label}: expected accepted Start and Finish on this complete test clip.`);
  assert(result.poseValidFrames > 0, `${label}: full analysis did not produce valid pose measurements.`);
  assert(result.movementCandidateCount > 0, `${label}: full analysis did not produce movement candidates.`);
  assert.equal(result.pngFrameEncodes, 0, `${label}: full analysis captured movement previews nobody had opened.`);
  assert.deepEqual(result.exceptions, [], `${label}: browser raised an uncaught exception.`);
}

async function runPair(open, { fileName, repeat, order, cues }) {
  const pair = { fileName, repeat, timingPath: cues ? "cues" : "lane-clock", order, runs: {}, parity: false };
  report.pairs.push(pair);
  for (const scope of order) {
    const app = await openWith(open, fileName, { cues });
    await app.selectScope(scope);
    // The fallback pair is here for parity. Only lane-clock pairs measure the default tracking.
    if (cues && scope === "full") await app.trackLightly();
    const result = pair.runs[scope] = await collect(app, await timedClick(app));
    if (scope === "timing-only") assertTimingOnly(result, fileName);
    else assertFull(result, fileName);
    console.log(`${fileName} ${pair.timingPath} repeat ${repeat}: ${scope} ${(result.durationMs / 1000).toFixed(3)}s`);
    await app.close();
  }
  assert.deepEqual(pair.runs["timing-only"].markers, pair.runs.full.markers, `${fileName}: accepted Start/Finish provenance differs between scopes.`);
  pair.parity = true;
  pair.differenceMs = pair.runs.full.durationMs - pair.runs["timing-only"].durationMs;
}

/** Timing-only, then Full, then timing-only again on one page. */
async function runFollowup(open, fileName) {
  const app = await openWith(open, fileName);
  const run = async scope => {
    await app.selectScope(scope);
    if (scope === "full") await app.trackLightly();
    return { fileName, pairedMeasurement: false, ...(await collect(app, await timedClick(app))) };
  };
  const first = await run("timing-only");
  assertTimingOnly(first, fileName);
  report.laterFull = await run("full");
  assertFull(report.laterFull, `${fileName} full after timing-only`);
  await assertPreviewsOnDemand(app, fileName);
  assert.deepEqual(report.laterFull.markers, first.markers, `${fileName}: running Full afterwards changed accepted timing evidence.`);
  report.reverseTimingOnly = await run("timing-only");
  assertTimingOnly(report.reverseTimingOnly, `${fileName} timing-only after Full`);
  assert.deepEqual(report.reverseTimingOnly.markers, report.laterFull.markers, `${fileName}: switching Full to timing-only changed accepted timing evidence.`);
  assert.equal(report.reverseTimingOnly.completedScope, "timing-only", "The reverse run completed with the wrong scope.");
}

/**
 * Only the cue search pauses for a Start it is unsure of. Its evidence belongs to
 * the frame on screen at the time it proposed: accepting that frame continues the
 * paused run, and accepting any other one keeps Start and leaves the rest to a new run.
 */
async function runWeakStart(open, { nativeFrames, step = false }) {
  const app = await openWith(open, weakStartFile, { cues: true, nativeFrames });
  await app.selectScope("timing-only");
  const paused = await collect(app, await timedClick(app));
  assertTimingOnly(paused, "weak Start paused");
  assert(paused.suggestedStart, "The weak-Start fixture no longer pauses for manual Start review.");
  assert(paused.markers.every(marker => marker.acceptedRawTime === null), "Weak Start accepted timing before manual review.");
  await app.selectScope("full");
  await app.evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find(button => button.textContent.includes('Review suggested start'));
    if (!button || button.disabled) throw new Error('Suggested Start review is unavailable.');
    button.click();
  })()`);
  await app.until("Boolean(document.querySelector('.timestamp-review .primary:not(:disabled)'))", "decoded review frame");
  if (step) {
    const label = "(document.querySelector('.timestamp-review .primary:not(:disabled)')?.textContent ?? '')", shown = await app.evaluate(label);
    await app.evaluate("document.querySelector('[data-frame-step=previous]').click()");
    await app.until(`${label} && ${label} !== ${JSON.stringify(shown)}`, "the previous frame on screen");
  }
  const reviewFrame = await app.evaluate(`({
    acceptLabel: document.querySelector('.timestamp-review .primary')?.textContent,
    provenance: document.querySelector('[data-frame-time-source]')?.dataset.frameTimeSource,
    rawTime: document.querySelector('video')?.currentTime
  })`);
  let resumed;
  if (step) {
    await app.evaluate("document.querySelector('.timestamp-review .primary').click()");
    await app.until(`/^Start accepted at .*The Start frame changed/.test(${app.statusText})`, "changed Start accepted without its old lane evidence");
    await app.until(app.idle, "analyze available again");
    await app.selectScope("timing-only");
    resumed = await collect(app, await timedClick(app));
    assert.equal(resumed.markers[0].acceptanceMode, "frame-review", "Running again replaced the Start frame the user accepted.");
    assert.equal(resumed.markers[0].acceptedRawTime, Number(/([\d.]+)s/.exec(reviewFrame.acceptLabel)[1]), "Running again moved the Start frame the user accepted.");
  } else {
    resumed = await collect(app, await timedClick(app, ".timestamp-review .primary"));
    assert.equal(resumed.selectedScope, "full", "The selection must change while the original context remains timing-only.");
  }
  (report.weakStart ??= {})[step ? "changedFrame" : nativeFrames ? "suggestedFrame" : "suggestedTime"] = { fileName: weakStartFile, isGroundTruthAnnotation: false, paused, reviewFrame, resumed };
  assertTimingOnly(resumed, "weak Start resumed");
  assert.equal(resumed.completedScope, "timing-only", "Manual Start continuation lost its originally captured timing-only scope.");
  assert(resumed.markers[0].acceptedRawTime !== null, "Manual Start acceptance did not survive continuation.");
  assert.notEqual(resumed.markers[0].acceptanceMode, "automatic", "Automated review workflow was incorrectly labeled automatic Start detection.");
}

function summarizePairs() {
  const median = values => {
    const sorted = [...values].sort((a, b) => a - b);
    const midpoint = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[midpoint] : (sorted[midpoint - 1] + sorted[midpoint]) / 2;
  };
  return [...new Set(report.pairs.map(pair => `${pair.fileName}|${pair.timingPath}`))].map(key => {
    const [fileName, timingPath] = key.split("|");
    const completed = report.pairs.filter(pair => pair.fileName === fileName && pair.timingPath === timingPath && pair.parity);
    if (!completed.length) return { fileName, timingPath, completePairs: 0 };
    const full = completed.map(pair => pair.runs.full.durationMs);
    const timing = completed.map(pair => pair.runs["timing-only"].durationMs);
    return { fileName, timingPath, completePairs: completed.length,
      fullMedianMs: median(full), timingOnlyMedianMs: median(timing),
      fullRangeMs: [Math.min(...full), Math.max(...full)], timingOnlyRangeMs: [Math.min(...timing), Math.max(...timing)],
      pairedDifferenceMedianMs: median(completed.map(pair => pair.differenceMs)),
    };
  });
}

const phases = [];
if (!skipFollowup) phases.push({ name: "followup", run: open => runFollowup(open, fileNames[0]) });
if (cueFile) phases.push({ name: "cues-pair", run: open => runPair(open, { fileName: cueFile, repeat: 1, order: ["timing-only", "full"], cues: true }) });
if (!skipWeakStart) phases.push(
  { name: "cues-weak-start", run: open => runWeakStart(open, { nativeFrames: false }) },
  { name: "cues-weak-start-frame", run: open => runWeakStart(open, { nativeFrames: true }) },
  { name: "cues-changed-start", run: open => runWeakStart(open, { nativeFrames: true, step: true }) });
for (let repeat = 1; repeat <= repeats; repeat += 1) for (const [index, fileName] of fileNames.entries()) phases.push({
  name: `${fileName}-${repeat}`,
  run: open => runPair(open, { fileName, repeat, order: (repeat - 1 + index) % 2 === 0 ? ["timing-only", "full"] : ["full", "timing-only"] }),
});
for (const fileName of new Set([...fileNames, ...(cueFile ? [cueFile] : []), ...(skipWeakStart ? [] : [weakStartFile])])) report.sourceFingerprints[fileName] = await sourceFingerprint(fileName);
const { passed, results } = await runPhases("timing-scope", phases);
Object.assign(report, { passed, phases: results, app: results.find(result => result.build)?.build ?? null, finishedAt: new Date().toISOString(), summary: summarizePairs() });
await mkdir(path.dirname(reportPath), { recursive: true });
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(`Report ${reportPath}`);
