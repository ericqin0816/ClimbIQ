import { access, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { appUrl, argument, cueSearchUrl, delay, privateVideo, recoveryVideo, runPhases } from "./suite.mjs";

// Real browser interruption tests. No video pixels or user library are exported.
// Each phase starts fresh in its own browser. Phases named cues-* force the
// separate start and finish search; lane-* use the lane light, the usual path.
const primary = privateVideo("12.96.mov");
const replacement = privateVideo("IMG_9076.MOV");
await Promise.all([primary, replacement, recoveryVideo].map(file => access(file)));

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const stateExpression = `(() => {
  const v = document.querySelector('video');
  return { fileName: document.querySelector('.upload-copy strong')?.textContent, source: v?.src,
    currentTime: v?.currentTime, paused: v?.paused, seeking: v?.seeking,
    busy: Boolean(document.querySelector('#upload .analyze-button')?.disabled), status: document.querySelector('.quick-analysis-box .status-message')?.textContent,
    time: document.querySelector('#results .summary-primary-metric strong')?.textContent,
    markers: [...document.querySelectorAll('tbody tr')].filter(r => ['Start Signal','Earliest Visible Motion','Finish Pad'].includes(r.firstElementChild?.textContent.trim()))
      .map(r => [...r.querySelectorAll('td')].slice(0,5).map(c => c.textContent.trim())) };
})()`;
const reaches = (app, pattern, label, timeout = 150000) => app.until(`new RegExp(${JSON.stringify(pattern)}, 'i').test(${app.statusText})`, label, timeout);
const cancel = async app => {
  await app.evaluate("[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Cancel').click()");
  const started = Date.now();
  await app.until(`!(${stateExpression}).busy`, "cancellation", 30000);
  return Date.now() - started;
};

/** Cancel one stage of a first analysis: nothing may change, leak or publish late. */
function stage(name, { url, file = primary, other = replacement, pattern, timed = false }) {
  return { name, async run(open, result) {
    const app = await open({ url });
    await app.upload(file);
    await app.evaluate(`(async () => { const v = document.querySelector('video'); v.pause(); v.currentTime = 2.5;
      if (v.seeking) await new Promise(r => v.addEventListener('seeked', r, { once: true })); })()`);
    const before = await app.evaluate(stateExpression);
    await app.startAnalysis();
    await reaches(app, pattern, `${name} phase`);

    // Even a programmatic file change must respect the busy-state guard.
    await app.chooseVideo(other);
    const blocked = await app.evaluate(stateExpression);
    if (blocked.fileName !== before.fileName || blocked.source !== before.source) throw new Error("Replacement was allowed during analysis.");
    if (!blocked.busy) throw new Error("The stage ended before it could be cancelled.");
    const atCancel = await app.evaluate(stateExpression);
    result.cancelledAfterMs = await cancel(app);
    const after = await app.evaluate(stateExpression);
    if (!/cancelled/i.test(after.status)) throw new Error(`Cancellation was not acknowledged: ${after.status}`);
    if (!after.paused || after.seeking || Math.abs(after.currentTime - before.currentTime) > 0.002) throw new Error("The paused video cursor was not restored.");
    if (!same(after.markers, atCancel.markers)) throw new Error("Accepted markers changed after cancellation.");
    if (timed) {
      // The time was already shown while tracking ran, so cancelling keeps it.
      if (!/^\d+\.\d{3}s$/.test(atCancel.time) || after.time !== atCancel.time) throw new Error(`Cancelling tracking lost the time: ${atCancel.time} then ${after.time}.`);
      if (after.markers.some(row => /Start Signal|Finish Pad/.test(row[0]) && row[1] === "Not set")) throw new Error("Cancelling tracking cleared Start or Finish.");
      if ((await app.dataset()).biomechanics?.result) throw new Error("Cancelled tracking published a partial body result.");
    } else if (after.markers.some(row => row[0] === "Finish Pad" && row[1] !== "Not set") && atCancel.time === "—") throw new Error("A time appeared after cancelling.");
    await delay(1200);
    const settled = await app.evaluate(stateExpression);
    if (settled.busy || !same(settled.markers, after.markers) || settled.status !== after.status) throw new Error("A stale task published after cancellation.");
    Object.assign(result, { restoredCursor: after.currentTime, replacementBlocked: true, markersRetained: true, status: after.status, time: after.time });
  } };
}

const evidenceExpression = `({ com: document.getElementById('biomechanics-results-heading')?.closest('section')?.textContent ?? '',
  hold10: document.querySelector('.hold10-second-pass')?.textContent ?? '', previews: document.querySelectorAll('.hold10-evidence-frames img').length,
  previewsLoaded: [...document.querySelectorAll('.hold10-evidence-frames img')].every(img => img.complete && img.naturalWidth > 0) })`;

/** Cancel a rerun before its replacement Start commits: the whole earlier analysis must come back. */
async function completeThenCancelRerun(app, result, pattern) {
  await app.upload(primary);
  await app.trackLightly();
  await app.analyze();
  await app.until(`(({ previews, previewsLoaded }) => previews >= 5 && previewsLoaded)(${evidenceExpression})`, "contact previews load");
  const evidence = await app.evaluate(evidenceExpression);
  const dataset = await app.dataset();
  if (!dataset.analysisBuild || !same(dataset.analysisBuild, dataset.exportBuild)) throw new Error("Completed automatic analysis did not capture its execution build.");
  // The source-frame strip includes approach and follow-through context, with 5–9 distinct frames.
  if (!evidence.com || evidence.previews < 5 || evidence.previews > 9 || !evidence.previewsLoaded) {
    result.priorEvidence = evidence;
    throw new Error("The first run did not establish complete evidence.");
  }
  const prior = await app.evaluate(stateExpression);
  await app.startAnalysis();
  await reaches(app, pattern, "rerun preflight");
  await cancel(app);
  const check = async when => {
    const now = await app.evaluate(stateExpression);
    if (!same(now.markers, prior.markers) || now.time !== prior.time) {
      result.markers = { prior: prior.markers, now: now.markers, status: now.status };
      throw new Error(`${when}: cancelling before a replacement Start discarded the earlier timing.`);
    }
    if (!same(await app.evaluate(evidenceExpression), evidence)) throw new Error(`${when}: cancelled preflight lost the earlier COM or Hold 10 evidence.`);
    const restored = await app.dataset();
    if (!same(restored.startLaneEvidenceAudit, dataset.startLaneEvidenceAudit)) throw new Error(`${when}: cancelled preflight lost earlier lane identities or evidence.`);
    if (!same(restored.analysisBuild, dataset.analysisBuild)) throw new Error(`${when}: cancelled preflight reassigned the earlier analysis build.`);
    if (!same(restored.zones, dataset.zones) || !same(restored.calibration, dataset.calibration)) throw new Error(`${when}: cancelled preflight changed zones or calibration.`);
  };
  await check("At once");
  await delay(1200);
  await check("After settling");
  Object.assign(result, { cancelledRerunPreservedPriorTiming: true, cancelledRerunPreservedPriorEvidence: true,
    cancelledRerunPreservedLaneEvidence: true, cancelledRerunPreservedAnalysisBuild: true });
  return dataset;
}

/** Swap recordings while the first is still opening, then try an invalid file. */
async function replaceRapidly(app, result) {
  await app.chooseVideo(primary);
  await app.upload(replacement);
  const replaced = await app.evaluate(stateExpression);
  if (Math.abs(replaced.currentTime) > 0.001 || replaced.markers.some(row => row[1] !== "Not set")) throw new Error("Rapid replacement kept an old cursor or accepted marker.");
  await app.evaluate(`(() => { const input = document.querySelector('.upload-dropzone input[type=file]'); const transfer = new DataTransfer();
    transfer.items.add(new File(['not a video'], 'invalid.txt', {type:'text/plain'})); input.files = transfer.files; input.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  const invalid = await app.evaluate(stateExpression);
  if (invalid.source !== replaced.source || invalid.fileName !== replaced.fileName || !(await app.evaluate("Boolean(document.querySelector('.upload-error')?.textContent)"))) throw new Error("Invalid replacement destroyed the valid recording or did not report an error.");
  const dataset = await app.dataset();
  if (dataset.startLaneEvidenceAudit?.entries?.length || dataset.startLaneEvidenceAudit?.activeLightLaneId) throw new Error("Lane evidence leaked into a replacement video.");
  if (dataset.analysisBuild !== null) throw new Error("Replacement recording inherited an earlier detector build.");
  Object.assign(result, { rapidReplacementPassed: true, replacementClearedLaneEvidence: true, replacementClearedAnalysisBuild: true, invalidReplacementPreservedVideo: true });
}

const cues = options => ({ url: cueSearchUrl, ...options });
const { passed, results } = await runPhases("cancel", [
  // Longest first, so the short ones fill in around them.
  { name: "cues-rerun", async run(open, result) {
    const app = await open({ url: cueSearchUrl });
    const { startLaneEvidenceAudit: ledger } = await completeThenCancelRerun(app, result, "Verifying that the selected athlete launches");
    if (!ledger?.entries?.length || !ledger.activeLightLaneId) throw new Error("No earlier lane evidence was established.");
    await replaceRapidly(app, result);
  } },
  { name: "lane-rerun", async run(open, result) {
    const app = await open();
    await completeThenCancelRerun(app, result, "Reading every frame for the lane lights");
    await replaceRapidly(app, result);
  } },
  stage("cues-pose", cues({ pattern: "Following the climber:" })),
  stage("cues-target", cues({ file: recoveryVideo, pattern: "Locating finish targets|Inspecting automatic target" })),
  stage("cues-finish", cues({ pattern: "finish|return-color" })),
  stage("cues-motion", cues({ pattern: "Comparing lane lights, final beep, and body motion" })),
  stage("cues-detail", cues({ file: replacement, other: primary, pattern: "Inspecting faint lane lights at higher detail" })),
  stage("lane-tracking", { pattern: "Following the climber:", timed: true }),
  stage("lane-frames", { pattern: "Reading every frame for the lane lights" }),
  stage("cues-start", cues({ pattern: "Finding the start|Reading|Scanning lane" })),
]);
const reportPath = path.resolve(argument("report", "test-results/analysis-cancellation.json"));
await mkdir(path.dirname(reportPath), { recursive: true });
await writeFile(reportPath, JSON.stringify({ appUrl, isGroundTruthLabel: false, passed, phases: results }, null, 2) + "\n");
