/**
 * A rerun either replaces the committed analysis as a whole or leaves it alone.
 * Uses real local video and detectors. The imported markers and calibration are
 * deliberately synthetic workflow state, never event annotations or accuracy.
 * Run against a frozen production preview, e.g. CLIMBIQ_E2E_URL=http://127.0.0.1:4173/.
 *
 * Cases, each in its own browser:
 *   review       the cue search only proposes a Start; earlier detected times stay
 *   no-found     the cue search finds nothing in 0–0.5 s; earlier detected times stay
 *   user-set     times the user entered survive a completed cue-path rerun
 *   lane-replace the lane clock replaces earlier detected times, both at once
 *   lane-user-set times the user entered survive a completed lane-clock rerun
 *
 * Options: --cases= --scopes= --file= (cue cases) --lane-file= --start-offset=
 * --report= --allow-dev, plus --only= and --jobs= from the shared runner.
 * Also cover a discovered lane rejected by the body audit with:
 *   node e2e/analysis-transaction.mjs --file=12.24.mov --start-offset=-2 --cases=review --report=test-results/analysis-transaction-audit.json
 * The deliberately early correction is a workflow stimulus, not a timing label.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { appUrl, argument, cueSearchUrl, privateVideo, runPhases } from "./suite.mjs";
import { readSessionLibraryJson } from "./session-library.mjs";

const everyCase = ["review", "no-found", "user-set", "lane-replace", "lane-user-set"];
const fileName = argument("file", "IMG_9075.MOV"), laneFileName = argument("lane-file", "12.96.mov");
const startOffset = Number(argument("start-offset", "0"));
const cases = argument("cases", everyCase.join(",")).split(",");
const chosenScopes = argument("scopes", "")?.split(",").filter(Boolean);
const reportPath = path.resolve(argument("report", "test-results/analysis-transaction.json"));
const allowDev = process.argv.includes("--allow-dev");
assert(cases.length && cases.every(value => everyCase.includes(value)), `--cases must contain ${everyCase.join(", ")}.`);
assert(chosenScopes.every(value => ["full", "timing-only"].includes(value)), "--scopes must contain full and/or timing-only.");
assert(Number.isFinite(startOffset) && Math.abs(startOffset) <= 2, "--start-offset must be within the real setting's −2 to 2 second range.");

const report = { startedAt: new Date().toISOString(), appUrl, fileName, laneFileName, startOffset, passed: false,
  methodology: { syntheticAcceptedState: true, independentAccuracyClaim: false, realDetectors: true,
    description: "Seeded marker values and saved RGB calibration are workflow fixtures, not event labels. Uncommitted reruns must retain all committed evidence while displaying only a new unaccepted proposal; committed reruns must never show one old and one new time.", allowDev },
  sourceFingerprints: {}, cases: [] };

const seededStart = 1, seededFinish = metadata => Math.min(metadata.duration - 1, 8);
function seedSession(id, metadata, { videoFileName, scenario }) {
  assert(metadata.duration > 3, "Transaction fixture requires at least three seconds of video.");
  const byUser = scenario.endsWith("user-set");
  const marker = (markerId, label, rawTime, source) => ({ id: markerId, label, rawTime, climbTime: rawTime - seededStart,
    detectedRawTime: rawTime, offsetApplied: 0, source: byUser ? "Manual" : source, confidence: "Medium",
    acceptanceMode: byUser ? "manual-entry" : "automatic",
    note: "Synthetic prior accepted workflow state; not an event annotation." });
  return { id, attemptLineageId: id, version: 1, name: `Transaction fixture ${id}`,
    createdAt: "2026-09-22T00:00:00.000Z", updatedAt: "2026-09-22T00:00:00.000Z",
    date: "2026-09-22", climberName: "", location: "Local workflow test", attemptType: "Training",
    notes: "Retain this saved note and calibration. All seeded marker values are synthetic workflow state, never timing truth.",
    videoFileName, videoMetadata: { ...metadata, fileName: videoFileName, metadataLoaded: true }, zones: {},
    startLightCalibration: { beforeStartRGB: { r: 17, g: 91, b: 33 }, afterStartRGB: { r: 19, g: 29, b: 117 },
      calibrationFrameBeforeTime: 0.1, calibrationFrameAfterTime: 0.2 },
    timestamps: [marker("startSignal", "Start Signal", seededStart, "Start light detection"),
      marker("finishPad", "Finish Pad", seededFinish(metadata), "Finish light detection")],
    settings: { startSearchStart: 0, startSearchEnd: scenario === "no-found" ? 0.5 : 12,
      startSensitivity: "medium", startLightVisibility: "clear", startDetectionProfile: "auto", reactionTimeOffset: 0.2,
      startSignalOffset: startOffset, movementSensitivity: "medium", firstMovementDefinition: "earliest",
      committedLaunchMinDelay: 0.1, firstMovementOffset: 0, officialTotalTime: "" } };
}

const committedSnapshot = dataset => ({ session: dataset.session, markers: dataset.acceptedTimestamps, zones: dataset.zones,
  calibration: dataset.calibration, settings: dataset.settings, biomechanics: dataset.biomechanics,
  sourceFrameTimingAudit: dataset.sourceFrameTimingAudit, hold10Evidence: dataset.hold10SecondPassEvidence });
const accepted = (snapshot, id) => snapshot.markers.find(marker => marker.markerId === id);
const modelRequest = url => /\/models\/|\.task(?:\?|$)|vision_wasm|poseInference[.-]worker|\/wasm\//i.test(url);

/** Every Start/Finish pair the marker table shows, in order, from now on. */
const watchPairs = app => app.evaluate(`(() => {
  const read = () => ['Start Signal', 'Finish Pad'].map(label => {
    const row = [...document.querySelectorAll('#timing-markers tbody tr')].find(row => row.cells[0]?.textContent.includes(label));
    if (!row) throw new Error('Marker table row is missing: ' + label);
    return row.cells[1].textContent.trim();
  });
  const pairs = window.__shownPairs = [read()];
  new MutationObserver(() => { const pair = read(); if (pair.join() !== pairs.at(-1).join()) pairs.push(pair); })
    .observe(document.querySelector('main'), { subtree: true, childList: true, characterData: true });
})()`);

async function runCase(open, result, { scenario, scope }) {
  const lane = scenario.startsWith("lane-"), videoFileName = lane ? laneFileName : fileName;
  Object.assign(result, { scenario, scope, videoFileName });
  const app = await open({ url: lane ? appUrl : cueSearchUrl });
  const { evaluate, until } = app;
  if (!allowDev) assert(!app.build.entryScripts.some(url => url.includes("@vite/client")), "Use an immutable production preview; --allow-dev is for workflow debugging only.");
  await app.upload(privateVideo(videoFileName));
  const metadata = await evaluate("(() => { const video = document.querySelector('video'); return { duration: video.duration, videoWidth: video.videoWidth, videoHeight: video.videoHeight }; })()");
  const seed = seedSession(`transaction-${scenario}-${scope}`, metadata, { videoFileName, scenario });
  const seedPath = path.join(app.browser.temporaryRoot, `${seed.id}.json`);
  await writeFile(seedPath, JSON.stringify(seed));
  // Saved attempts can also hold recording pickers, so name the import by what it accepts.
  await app.setFile("#saved-attempts input[type=file][accept*=json]", seedPath);
  await until("Boolean(document.querySelector('[data-video-attachment-choice]'))", "imported saved session needs explicit source association");
  await app.click("Attach to this attempt");
  await until("Boolean(document.querySelector('#upload .analyze-button:not(:disabled)')) && document.querySelector('[data-session-storage-state]')?.dataset.sessionStorageState === 'ready'", "saved analysis reattached to decoded video");
  await app.selectScope(scope);
  if (scope === "full") await app.trackLightly();
  await app.click("Review finish / mark pad");
  await until("Boolean(document.querySelector('.timestamp-review .primary:not(:disabled)')) && !document.querySelector('video').seeking", "prior Finish review decoded");
  const review = () => evaluate("({ label: document.querySelector('.timestamp-review')?.textContent ?? null, cursor: document.querySelector('video').currentTime })");
  result.priorReview = await review();
  assert.match(result.priorReview.label, /Accept finish/, "Fixture did not open its prior Finish callback.");
  const before = result.before = committedSnapshot(await app.dataset());
  assert.equal(before.session.notes, seed.notes, "Fixture notes were not imported.");
  for (const marker of seed.timestamps) assert.equal(accepted(before, marker.id)?.acceptedRawTime, marker.rawTime, `Fixture ${marker.label} was not imported.`);
  assert.equal(accepted(before, "finishPad").acceptanceMode, seed.timestamps[1].acceptanceMode, "Fixture provenance was not imported.");
  const savedBefore = await readSessionLibraryJson(evaluate);
  app.requests.length = 0;
  await watchPairs(app);
  result.status = await app.analyze();

  const dataset = await app.dataset(), after = result.after = committedSnapshot(dataset);
  result.shownPairs = await evaluate("window.__shownPairs");
  result.changedCommittedFields = Object.keys(before).filter(key => { try { assert.deepEqual(after[key], before[key]); return false; } catch { return true; } });
  result.reviewButton = await evaluate("[...document.querySelectorAll('button')].find(button => button.textContent.includes('Review suggested start'))?.textContent.trim() ?? null");
  result.reviewAfter = await review();
  result.proposalCandidates = dataset.candidates.startSignal;
  result.modelRequests = app.requests.filter(modelRequest);
  assert.equal(await readSessionLibraryJson(evaluate), savedBefore, "Rerun changed the saved library without Save.");

  if (scenario === "review" || scenario === "no-found") {
    if (scenario === "review") {
      assert(result.reviewButton, `Fixture did not pause with a fresh Start review proposal: ${result.status}`);
      assert(result.proposalCandidates.length > 0, "Review proposal candidates are missing.");
      assert.match(result.status, /Start (?:evidence|cues).*review/i, "Fixture did not enter the expected review branch.");
      assert(!result.reviewAfter.label?.includes("Accept finish"), "The old Finish acceptance callback remained visible at the new Start proposal cursor.");
    } else {
      assert.match(result.status, /Start could not be confirmed/i, "Fixture did not enter the expected no-found branch.");
      assert.equal(result.reviewButton, null, "No-found rerun unexpectedly retained a Start proposal.");
      assert(Math.abs(result.reviewAfter.cursor - result.priorReview.cursor) < 0.002, "No-found rerun did not restore the prior review cursor.");
    }
    assert.deepEqual(after, before, "Uncommitted rerun partly replaced previous accepted analysis.");
    assert.equal(result.shownPairs.length, 1, "Uncommitted rerun changed the displayed times along the way.");
    assert.deepEqual(result.modelRequests, [], "Uncommitted Start must not start pose/model work.");
    return;
  }

  // A completed rerun. The finish callback belonged to the times before it.
  assert.match(result.status, scope === "full" ? /^(?:Done|Timing finished)/ : /analysis complete/, "The rerun did not complete.");
  assert(!result.reviewAfter.label?.includes("Accept finish"), "The old Finish acceptance callback survived a completed rerun.");
  assert.equal(after.session.notes, seed.notes, "Rerun changed the attempt's notes.");
  if (scenario.endsWith("user-set")) {
    for (const id of ["startSignal", "finishPad"]) assert.deepEqual(accepted(after, id), accepted(before, id), `Rerun changed a ${id} time the user set.`);
    assert.equal(result.shownPairs.length, 1, "Rerun changed the user's times along the way.");
    return;
  }
  const start = accepted(after, "startSignal"), finish = accepted(after, "finishPad");
  for (const [marker, source, old] of [[start, "Start light detection", seededStart], [finish, "Finish light detection", seededFinish(metadata)]]) {
    assert.equal(marker.source, source, "The replacement was not read from the lane light.");
    assert.equal(marker.acceptanceMode, "automatic");
    assert(Math.abs(marker.acceptedRawTime - old) > 0.05, "The fixture's times must differ from the measured ones.");
  }
  assert(Math.abs(finish.climbTime - (finish.acceptedRawTime - start.acceptedRawTime)) < 0.0015, "The total does not belong to the shown Start and Finish.");
  assert.equal(result.shownPairs.length, 2, `Start and Finish were not replaced together: ${JSON.stringify(result.shownPairs)}`);
  assert(result.shownPairs[1].every((time, index) => time !== result.shownPairs[0][index]), "One old time was shown beside a new one.");
  assert(before.calibration.beforeStartRGB, "Fixture colours were not imported.");
  assert.equal(after.calibration.beforeStartRGB, null, "Colours sampled for the earlier light were kept for the new one.");
  const frames = after.biomechanics?.result?.frames ?? [];
  result.trackedFrames = frames.length;
  if (scope === "full") {
    assert(frames.length > 0, "Full rerun published no tracking.");
    assert(frames.every(frame => frame.rawTime >= start.acceptedRawTime - 0.05 && frame.rawTime <= finish.acceptedRawTime + 0.05), "Tracking belongs to another Start or Finish.");
  } else assert.equal(frames.length, 0, "Timing-only rerun published tracking.");
}

for (const name of new Set(cases.map(value => value.startsWith("lane-") ? laneFileName : fileName))) {
  const hash = createHash("sha256"); let bytes = 0;
  for await (const chunk of createReadStream(privateVideo(name))) { hash.update(chunk); bytes += chunk.length; }
  report.sourceFingerprints[name] = { bytes, sha256: hash.digest("hex") };
}
const defaultScopes = { "user-set": ["timing-only"], "lane-replace": ["full"], "lane-user-set": ["timing-only"] };
const phases = cases.flatMap(scenario => (chosenScopes.length ? chosenScopes : defaultScopes[scenario] ?? ["full", "timing-only"])
  .map(scope => ({ name: `${scenario}-${scope}`, run: (open, result) => runCase(open, result, { scenario, scope }) })));
const { passed, results } = await runPhases("analysis-transaction", phases);
Object.assign(report, { passed, cases: results, finishedAt: new Date().toISOString() });
await mkdir(path.dirname(reportPath), { recursive: true });
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(`Report ${reportPath}`);
