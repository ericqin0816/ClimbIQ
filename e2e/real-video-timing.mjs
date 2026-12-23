import { readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createProtocolClient } from "./cdp-client.mjs";
import { startTestBrowser } from "./test-browser.mjs";
import { readSessionLibraryJson, saveCurrentSession, waitForSessionLibraryChange } from "./session-library.mjs";
import { verifyReviewPresentation } from "./review-presentation.mjs";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { analysisFailureFromOutcome, evaluateKnownVideoFailure } from "../scripts/lib/known-video-failures.mjs";
import { assessUserVideoReference, isUnverifiedReviewCursor, sourceFingerprintMatches } from "../scripts/lib/user-video-reference.mjs";

const appUrl = process.env.CLIMBIQ_E2E_URL ?? "http://127.0.0.1:5173/";
const videoDirectory = path.resolve(process.env.CLIMBIQ_VIDEO_DIR ?? ".private-media/private-videos");
const cueSearchOnly = new URL(appUrl).searchParams.get("timing") === "cues";
const fullWorkflow = process.argv.includes("--full");
const disableFrameCallback = process.env.CLIMBIQ_E2E_DISABLE_FRAME_CALLBACK === "1";
const disableVideoFrame = process.env.CLIMBIQ_E2E_DISABLE_VIDEO_FRAME === "1";
const rejectAnalysisAudioRate = process.env.CLIMBIQ_E2E_REJECT_AUDIO_RATE === "1";
const fpsArgument = process.argv.find(value => value.startsWith("--fps="));
const poseFps = fpsArgument ? Number(fpsArgument.slice(6)) : undefined;
if (poseFps !== undefined && ![5, 10, 15].includes(poseFps)) throw new Error("--fps must be 5, 10, or 15.");
const reportFile = process.argv.find(value => value.startsWith("--report="))?.slice(9);
const commandLineFiles = process.argv.slice(2).filter((value) => value !== "--full" && !value.startsWith("--fps=") && !value.startsWith("--report=")).map((value) => value.trim()).filter(Boolean);
const environmentFiles = process.env.CLIMBIQ_BENCHMARK_FILES?.split(",").map((value) => value.trim()).filter(Boolean);
const requestedFiles = commandLineFiles.length ? commandLineFiles : environmentFiles;
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
let browser, protocolSocket;

async function openProtocol() {
  browser = await startTestBrowser({ label: "timing", args: ["--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"] });
  const { port } = browser;
  const targetResponse = await fetch(
    `http://127.0.0.1:${port}/json/new?${encodeURIComponent(disableFrameCallback || disableVideoFrame || rejectAnalysisAudioRate ? "about:blank" : appUrl)}`,
    { method: "PUT" },
  );
  if (!targetResponse.ok) throw new Error(`Could not open ${appUrl}. Start the development server first.`);
  const target = await targetResponse.json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  protocolSocket = socket;
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const { send } = createProtocolClient(socket);
  const evaluate = async (expression) => {
    const response = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (response.exceptionDetails) throw new Error(`${response.exceptionDetails.exception?.description ?? response.exceptionDetails.text}\nDuring: ${expression.slice(0, 300)}`);
    return response.result.value;
  };
  await send("Runtime.enable");
  await send("Page.enable");
  if (disableFrameCallback || disableVideoFrame || rejectAnalysisAudioRate) {
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: (disableFrameCallback ? "Object.defineProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback', { value: undefined, configurable: true });" : "") +
        (disableVideoFrame ? "Object.defineProperty(window, 'VideoFrame', { value: undefined, configurable: true });" : "") +
        (rejectAnalysisAudioRate ? `(() => {
          const NativeContext = window.AudioContext;
          window.__climbiqAudioContextRequests = [];
          window.AudioContext = new Proxy(NativeContext, { construct(target, args) {
            const rate = args[0]?.sampleRate ?? null;
            window.__climbiqAudioContextRequests.push(rate);
            if (rate === 8000) throw new DOMException('Test: requested sample rate unsupported', 'NotSupportedError');
            return Reflect.construct(target, args);
          }});
        })();` : ""),
    });
    await send("Page.navigate", { url: appUrl });
  }
  return { socket, send, evaluate };
}

async function waitUntil(evaluate, predicate, timeoutMs, label) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await evaluate(predicate);
      if (value) return value;
    } catch (error) {
      // Read-only readiness polling can straddle a deliberate page reload.
      // Retry only transient document replacement; never repeat UI mutations.
      if (!/context was destroyed|Cannot find context|Inspected target navigated or closed/i.test(String(error))) throw error;
    }
    await delay(150);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

async function uploadFile(protocol, filePath) {
  const { send, evaluate } = protocol;
  await waitUntil(
    evaluate,
    `(() => { const input = document.querySelector('.upload-dropzone input[type="file"]'); return Boolean(input && !input.disabled); })()`,
    20000,
    "the previous video task to release the upload input",
  );
  // Resolve the input by reference for DOM.setFileInputFiles.
  const reference = await send("Runtime.evaluate", {
    expression: `document.querySelector('.upload-dropzone input[type="file"]')`,
    returnByValue: false,
  });
  if (!reference.result.objectId) throw new Error("Video upload input could not be addressed.");
  await send("DOM.setFileInputFiles", { files: [filePath], objectId: reference.result.objectId });
  const expectedName = path.basename(filePath);
  await waitUntil(
    evaluate,
    `document.querySelector('.upload-copy strong')?.textContent.trim() === ${JSON.stringify(expectedName)} && (document.querySelector('.video-meta-line')?.textContent.includes('Ready') || Boolean(document.querySelector('.upload-error')))`,
    15000,
    `${expectedName} metadata`,
  );
  const error = await evaluate(`document.querySelector('.upload-error')?.textContent ?? ''`);
  if (error) throw new Error(error);
  const initialCursor = await evaluate(`({ raw: document.querySelector('video')?.currentTime,
    display: document.querySelector('.time-pill')?.textContent })`);
  if (initialCursor.raw !== 0 || !initialCursor.display?.includes('0.000s')) {
    throw new Error(`A newly attached video retained a stale cursor: ${JSON.stringify(initialCursor)}`);
  }
}

async function runTiming(protocol, fileName) {
  const { evaluate } = protocol;
  await uploadFile(protocol, path.join(videoDirectory, fileName));
  if (rejectAnalysisAudioRate) await evaluate("window.__climbiqAudioContextRequests = []");
  if (poseFps !== undefined) {
    await evaluate(`(() => {
      const select = [...document.querySelectorAll('select')].find(s => [...s.options].some(o => o.textContent.includes('5 per second')));
      if (!select) throw new Error('Pose sampling control was not found.');
      select.value = ${JSON.stringify(String(poseFps))};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
  }
  await evaluate(`([...document.querySelectorAll('button')].find((button) => button.textContent.includes('Run full analysis'))).click()`);
  await waitUntil(
    evaluate,
    `([...document.querySelectorAll('button')].some((button) => button.textContent.includes('Analyzing climb') && button.disabled))`,
    5000,
    `${fileName} analysis start`,
  );
  const started = Date.now();
  let cancelledAfterTiming = false;
  let completed = false;
  while (Date.now() - started < (fullWorkflow ? 300000 : 95000)) {
    const state = await evaluate(`(() => {
      const buttons = [...document.querySelectorAll('button')];
      const run = buttons.find((button) => button.textContent.includes('Run full analysis') || button.textContent.includes('Analyzing climb'));
      const cancel = buttons.find((button) => button.textContent.trim() === 'Cancel');
      const reviewStart = buttons.find((button) => button.textContent.includes('Review suggested start'));
      const finishRow = [...document.querySelectorAll('tbody tr')].find((row) => row.firstElementChild?.textContent.trim() === 'Finish Pad');
      const finishAccepted = finishRow && !finishRow.textContent.includes('Not set');
      return {
        done: Boolean(run && !run.disabled && !run.textContent.includes('Analyzing')),
        cancelVisible: Boolean(cancel && !cancel.disabled),
        finishAccepted: Boolean(finishAccepted),
        reviewStart: reviewStart?.textContent.trim() ?? '',
        timingFinished: /Timing finished|Camera looks stable|Registering the 20|Following the climber/.test(document.querySelector('.quick-analysis-box .status-message')?.textContent ?? ''),
      };
    })()`);
    // This runner measures timing only. Once an accepted finish exists, stop
    // the expensive pose stage while preserving accepted marker state.
    if (!fullWorkflow && !cancelledAfterTiming && (state.finishAccepted || state.timingFinished) && state.cancelVisible) {
      await evaluate(`([...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Cancel'))?.click()`);
      cancelledAfterTiming = true;
    }
    if (state.done || (state.reviewStart && !state.cancelVisible)) {
      completed = true;
      break;
    }
    await delay(350);
  }
  if (!completed) throw new Error(`${fileName}: analysis did not finish within the workflow timeout.`);

  const outcome = await evaluate(`(() => {
    const marker = (name) => {
      const row = [...document.querySelectorAll('tbody tr')].find((entry) => entry.firstElementChild?.textContent.trim() === name);
      if (!row) return null;
      const cells = [...row.querySelectorAll('td')].map((cell) => cell.textContent.trim());
      return { rawTime: cells[1], climbTime: cells[2], source: cells[3], confidence: cells[4] };
    };
    const buttons = [...document.querySelectorAll('button')];
    const reviewStart = buttons.find((button) => button.textContent.includes('Review suggested start'))?.textContent.trim() ?? null;
    const finishSuggestion = document.querySelector('[data-finish-evidence]') ?? [...document.querySelectorAll('.suggestion-card')]
      .find((card) => card.querySelector('h3')?.textContent.trim() === 'Detected lane-light finish');
    const finishStatus = [...document.querySelectorAll('.status-line')]
      .map((line) => line.textContent.trim())
      .find((text) => /finish|upper timing/i.test(text)) ?? '';
    return {
      start: marker('Start Signal'),
      firstMovement: marker('Earliest Visible Motion'),
      finish: marker('Finish Pad'),
      reviewStart,
      startEvidence: document.querySelector('.evidence-message')?.textContent.trim() ?? '',
      finishStatus,
      finishSuggestion: finishSuggestion?.textContent.trim() ?? '',
      status: document.querySelector('.quick-analysis-box .status-message')?.textContent.trim() ?? '',
      summary: document.querySelector('.run-summary')?.innerText ?? '',
      timingPrecisionNote: document.querySelector('.timing-precision-note')?.textContent ?? '',
      audioContextRequests: window.__climbiqAudioContextRequests,
      routeMarkers: [...document.querySelectorAll('.video-route-hold')].map(group => ({
        holdId: Number(group.querySelector('text')?.textContent),
        x: Number(group.querySelector('circle')?.getAttribute('cx')) / document.querySelector('video').videoWidth,
        y: Number(group.querySelector('circle')?.getAttribute('cy')) / document.querySelector('video').videoHeight,
      })),
    };
  })()`);
  if (rejectAnalysisAudioRate && (!outcome.audioContextRequests?.includes(8000) || !outcome.audioContextRequests?.includes(null))) {
    throw new Error(`${fileName}: the requested-rate rejection did not exercise native default-rate fallback.`);
  }
  if (outcome.routeMarkers.some(marker => !Number.isInteger(marker.holdId) || marker.holdId < 1 || marker.holdId > 20 ||
      !Number.isFinite(marker.x) || !Number.isFinite(marker.y)) ||
      new Set(outcome.routeMarkers.map(marker => marker.holdId)).size !== outcome.routeMarkers.length) {
    throw new Error(`${fileName}: displayed route markers have invalid or duplicate numbering.`);
  }
  const applicationFailure = analysisFailureFromOutcome(outcome);
  let workflow = applicationFailure ? { error: applicationFailure } : undefined;
  if (fullWorkflow && !applicationFailure) {
    try { workflow = await verifySavedWorkflow(protocol); }
    catch (error) {
      workflow = { error: String(error), diagnostic: await evaluate(`({
        startRow: [...document.querySelectorAll('tbody tr')].find(r => r.firstElementChild?.textContent.trim() === 'Start Signal')?.textContent,
        input: (() => { const i = document.querySelector('input[aria-label="Start Signal raw video time"]'); return i ? { value: i.value, disabled: i.disabled, visible: Boolean(i.getClientRects().length) } : null; })(),
        reviewVisible: Boolean(document.querySelector('.timestamp-review')),
        status: document.querySelector('.quick-analysis-box .status-message')?.textContent,
        timingStatus: document.querySelector('.timestamp-status')?.textContent
      })`).catch(() => undefined) };
    }
  }
  return { fileName, elapsedMs: Date.now() - started, cancelledAfterTiming, ...outcome, workflow };
}

async function captureDatasetExport(evaluate) {
  return evaluate(`(() => {
    const original = navigator.clipboard.writeText; let captured;
    Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async text => { captured = text; } });
    try {
      const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Copy JSON');
      if (!button) throw new Error('Copy JSON control is missing.');
      for (let parent = button.parentElement; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS') parent.open = true;
      button.click(); return JSON.parse(captured);
    } finally { Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: original }); }
  })()`);
}

async function verifySavedWorkflow({ evaluate, send }) {
  await waitUntil(evaluate, `![...document.querySelectorAll('p')].some(p => p.textContent.includes('Preparing Hold 10 frames'))`, 10000, "Hold 10 close-up panel");
  const secondPass = await evaluate(`(() => {
    const panel = document.querySelector('.hold10-second-pass');
    const marker = [...document.querySelectorAll('tbody tr')].find(r => r.firstElementChild?.textContent.trim() === 'Hold 10');
    const images = [...document.querySelectorAll('.hold10-evidence-frames img')];
    return { available: Boolean(panel), text: panel?.innerText ?? '', previewCount: images.length,
      previewTimes: [...document.querySelectorAll('.hold10-evidence-frames button')].map(b=>Number(b.dataset.rawTime)),
      coarseRawTime: panel?.dataset.coarseTime ? Number(panel.dataset.coarseTime) : null,
      denseRawTime: panel?.dataset.denseTime ? Number(panel.dataset.denseTime) : null,
      targetSource: panel?.dataset.targetSource, kind: panel?.dataset.evidenceKind,
      previewsLoaded: images.length > 0 && images.every(i => i.complete && i.naturalWidth > 0),
      acceptedHold10: marker?.querySelectorAll('td')[1]?.textContent.trim() ?? 'Not set' };
  })()`);
  // This runner owns its temporary Chrome profile. Exercise the real save,
  // duplicate and reload controls without touching a user's browser sessions.
  await waitUntil(evaluate, `(() => {
    const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Save Session');
    return Boolean(button && button.getClientRects().length && !button.disabled);
  })()`, 20000, "visible Save Session and released video tasks");
  const presentation = process.env.CLIMBIQ_E2E_PRESENTATION_QA === "1" && secondPass.available
    ? await verifyReviewPresentation({evaluate,send}) : undefined;
  const saved = JSON.parse(await saveCurrentSession(evaluate))[0];
  if (!saved) throw new Error("Full workflow failed to save the analysis.");
  if (saved.timestamps.some(marker => marker.rawTime !== null && marker.acceptanceMode !== 'automatic')) {
    throw new Error('Automatic analysis did not record automatic acceptance provenance.');
  }
  const hasFinish = saved.timestamps.some(marker => marker.id === "finishPad" && marker.rawTime !== null);
  const validFrames = saved.biomechanics?.result?.metrics?.validFrames ?? 0;
  const savedNativeFrames = saved.biomechanics?.result?.frames?.filter(frame => Number.isFinite(frame.decodedFrameRawTime)).length ?? 0;
  const timingDataset = await captureDatasetExport(evaluate);
  if (!saved.analysisBuild || JSON.stringify(saved.analysisBuild) !== JSON.stringify(timingDataset.analysisBuild) ||
      JSON.stringify(timingDataset.analysisBuild) !== JSON.stringify(timingDataset.exportBuild)) {
    throw new Error('Accepted detector Start did not retain the actual execution build in saved analysis and dataset provenance.');
  }
  const laneAudit = timingDataset.startLaneEvidenceAudit;
  if (!laneAudit || laneAudit.isGroundTruthLabel !== false || !Array.isArray(laneAudit.entries) ||
      laneAudit.entries.filter(entry => entry.selected).length > 1 ||
      laneAudit.entries.some(entry => entry.selected && !entry.eligible)) {
    throw new Error('Dataset export lost or misrepresented the start-lane evidence ledger.');
  }
  const sourceFrameTimingAudit = timingDataset.sourceFrameTimingAudit;
  const observationIntervals = saved.timestamps.filter(marker => marker.observationIntervalSeconds !== undefined)
    .map(marker => ({ id: marker.id, seconds: marker.observationIntervalSeconds }));
  for (const observation of observationIntervals) {
    const exported = timingDataset.acceptedTimestamps?.find(marker => marker.markerId === observation.id);
    if (exported?.observationIntervalSeconds !== observation.seconds) throw new Error('Dataset export lost boundary observation spacing.');
  }
  if (hasFinish) {
    const precisionNote = await evaluate(`document.querySelector('.timing-precision-note')?.textContent ?? ''`);
    if (!/accuracy/.test(precisionNote)) throw new Error('Accepted timing lacks an explicit precision limitation.');
  }
  if (savedNativeFrames && (sourceFrameTimingAudit?.nativeTimingFrames !== savedNativeFrames || sourceFrameTimingAudit?.isEventAccuracyBound !== false)) {
    throw new Error('Dataset export lost native sampled-frame timing or mislabeled it as event accuracy.');
  }
  if (!hasFinish && !(Number(saved.settings?.officialTotalTime) > 0) && validFrames > 0) {
    throw new Error("An unaccepted finish review cursor supplied COM frames without an official total.");
  }
  if (hasFinish && poseFps !== undefined && saved.biomechanics?.result?.settings?.sampleFps !== poseFps) {
    throw new Error("Full workflow did not use the requested pose sample rate.");
  }
  // Timing can validly complete while camera/calibration checks withhold COM.
  // Known-reference coverage assertions below still catch a lost pose result;
  // exploratory clips report availability separately from save/reload failures.
  const beforeDuplicate = await readSessionLibraryJson(evaluate);
  await evaluate(`(() => {
    const details = document.querySelector('.session-details');
    if (details && !details.open) details.querySelector('summary').click();
    const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Duplicate Session');
    if (!button?.getClientRects().length) throw new Error('Duplicate Session is hidden after opening session management.');
    button.click();
  })()`);
  await waitForSessionLibraryChange(evaluate, beforeDuplicate);
  await evaluate(`window.__climbiqReloadSentinel = true`);
  await send("Page.reload");
  await waitUntil(evaluate, `window.__climbiqReloadSentinel !== true && document.readyState === 'complete' && Boolean(document.querySelector('.comparison-card'))`, 15000, "saved workflow reload");
  await waitUntil(evaluate, `!document.querySelector('[data-session-storage-state]') || document.querySelector('[data-session-storage-state]').dataset.sessionStorageState === 'ready'`, 10000, "saved library load");
  if (hasFinish) {
    await waitUntil(evaluate, `Boolean(document.querySelector('.comparison-details'))`, 10000, "reloaded comparison");
    await evaluate(`document.querySelector('.comparison-details').open = true`);
  }
  const restoredSessions = JSON.parse(await readSessionLibraryJson(evaluate));
  const restored = await evaluate(`(() => {
    return { comparison: document.querySelector('.comparison-content')?.innerText ?? '',
      gainLossClaims: document.querySelectorAll('.comparison-row.gained, .comparison-row.lost').length };
  })()`);
  const original = restoredSessions.find(session => session.id === saved.id);
  const copy = restoredSessions.find(session => session.id !== saved.id);
  if (!original || JSON.stringify(original.timestamps) !== JSON.stringify(saved.timestamps)) {
    throw new Error("Full workflow changed accepted timestamps after save/reload.");
  }
  if (!copy || copy.attemptLineageId !== (original.attemptLineageId ?? original.id)) {
    throw new Error("Duplicating and reloading an analysis lost its original attempt identity.");
  }
  if (hasFinish && (!restored.comparison.includes("Annotation difference") || !restored.comparison.includes("same attempt") || restored.gainLossClaims)) {
    throw new Error("Copied analyses must show annotation differences without performance gain/loss claims after reload.");
  }
  let secondPassRetryPassed;
  let manualReviewWorkflow;
  if (secondPass.available && saved.videoFileName) {
    await uploadFile({ evaluate, send }, path.join(videoDirectory, saved.videoFileName));
    await evaluate(`(() => {
      const select = document.querySelector('.session-load-row select');
      if (!select) throw new Error('Saved-session picker is missing.');
      const details = select.closest('details');
      if (details && !details.open) details.querySelector('summary').click();
      select.value = ${JSON.stringify(saved.id)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitUntil(evaluate, `Boolean(document.querySelector('[data-video-attachment-choice]'))`, 10000, "explicit saved recording association");
    await evaluate(`([...document.querySelectorAll('[data-video-attachment-choice] button')].find(button => button.textContent === 'Attach to this attempt')).click()`);
    const inspectReady = `([...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Inspect Hold 10 more closely' && !b.disabled))`;
    await waitUntil(evaluate, inspectReady, 15000, "restored Hold 10 inspection control");
    const priorTime = await evaluate(`document.querySelector('video').currentTime`);
    await evaluate(`([...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Inspect Hold 10 more closely')).click()`);
    await waitUntil(evaluate, `([...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Cancel closer scan'))`, 10000, "second-pass cancellation control");
    await evaluate(`([...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Cancel closer scan')).click()`);
    await waitUntil(evaluate, inspectReady, 15000, "cancelled second pass to release the video");
    const afterCancel = await evaluate(`document.querySelector('video').currentTime`);
    if (Math.abs(afterCancel - priorTime) > 0.01) throw new Error("Second-pass cancellation did not restore the video position.");
    await evaluate(`([...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Inspect Hold 10 more closely')).click()`);
    await waitUntil(evaluate, `document.querySelectorAll('.hold10-evidence-frames img').length >= 5 && document.querySelectorAll('.hold10-evidence-frames img').length <= 9 && ![...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Cancel closer scan')`, 60000, "second-pass retry evidence");
    const hold10AfterRetry = await evaluate(`([...document.querySelectorAll('tbody tr')].find(r => r.firstElementChild?.textContent.trim() === 'Hold 10'))?.querySelectorAll('td')[1]?.textContent.trim()`);
    if (hold10AfterRetry !== 'Not set') throw new Error("Second-pass retry accepted an unreviewed Hold 10 marker.");
    const retryTargetSource = await evaluate(`document.querySelector('.hold10-second-pass')?.dataset.targetSource`);
    if (secondPass.targetSource === 'visual-alignment' && retryTargetSource !== 'visual-alignment') {
      throw new Error("Second-pass retry lost the registered Hold 10 target after saved-session reload.");
    }
    secondPassRetryPassed = true;
    manualReviewWorkflow = await verifyHold10Review({ evaluate, send }, saved);
  }
  return { savedAndReloaded: true, identicalComparisonPassed: hasFinish,
    presentation,
    observationIntervals,
    secondPass,
    secondPassRetryPassed,
    manualReviewWorkflow,
    sourceFrameTimingAudit,
    startLaneEvidenceAudit: timingDataset.startLaneEvidenceAudit,
    validFrames, requestedFrames: saved.biomechanics?.result?.metrics?.requestedFrames ?? 0,
    sampleFps: saved.biomechanics?.result?.settings?.sampleFps,
    trackingDiagnostics: saved.biomechanics?.result ? {
      identityZone: saved.biomechanics.result.identityZone,
      calibration: saved.biomechanics.calibration,
      warnings: saved.biomechanics.result.warnings,
      metrics: saved.biomechanics.result.metrics,
      frames: saved.biomechanics.result.frames.map(frame => ({
        rawTime: frame.rawTime, poseDetected: frame.poseDetected, poseSelected: frame.poseSelected,
        decodedFrameRawTime: frame.decodedFrameRawTime, sourceFrameDurationSeconds: frame.sourceFrameDurationSeconds,
        valid: frame.valid, imageCom: frame.imageCom, warning: frame.warning,
        speedMps: frame.speedMps, verticalSpeedMps: frame.verticalSpeedMps,
      })),
    } : undefined,
    comparison: restored.comparison };
}

async function verifyHold10Review({ evaluate, send }, saved) {
  const savedLibrary = await readSessionLibraryJson(evaluate);
  const expectedNativeFrames = saved.biomechanics?.result?.frames?.filter(frame => Number.isFinite(frame.decodedFrameRawTime)).length ?? 0;
  const restoredTimingAudit = (await captureDatasetExport(evaluate)).sourceFrameTimingAudit;
  if (expectedNativeFrames && restoredTimingAudit?.nativeTimingFrames !== expectedNativeFrames) {
    throw new Error('Loading the saved analysis lost native source-frame timing metadata.');
  }
  await evaluate(`document.querySelectorAll('.hold10-evidence-frames button')[1].click()`);
  await waitUntil(evaluate, `([...document.querySelectorAll('button')].some(b => b.textContent.trim().startsWith('Set Hold 10 at ') && !b.disabled))`, 10000, "Hold 10 frame acceptance control");
  let pendingSeekCancellationVerified;
  if (await evaluate(`Boolean(document.querySelector('.review-workspace.active'))`)) {
    const offsetTime = await evaluate(`(() => { const v = document.querySelector('video'); v.currentTime += 0.2; return v.currentTime; })()`);
    await waitUntil(evaluate, `!document.querySelector('video').seeking`, 5000, "offset review frame");
    await evaluate(`(() => {
      const buttons = [...document.querySelectorAll('button')];
      buttons.find(b => b.textContent.trim() === 'Return to suggestion').click();
      buttons.find(b => b.textContent.trim() === 'Close review').click();
    })()`);
    const retainedTime = await evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(document.querySelector('video').currentTime))))`);
    if (Math.abs(retainedTime - offsetTime) > 0.001) throw new Error('Closing review did not cancel its queued seek.');
    pendingSeekCancellationVerified = true;
    await evaluate(`document.querySelectorAll('.hold10-evidence-frames button')[1].click()`);
    await waitUntil(evaluate, `Boolean(document.querySelector('.timestamp-review-actions button.primary')) && !document.querySelector('.timestamp-review-actions button.primary').disabled`, 10000, "reopened review frame");
  }
  await evaluate(`([...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Play / pause')).click()`);
  await waitUntil(evaluate, `Boolean(document.querySelector('.timestamp-review-actions button.primary')?.disabled)`, 5000, "review acceptance disabled during playback");
  await evaluate(`([...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Play / pause')).click()`);
  await evaluate(`([...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Return to suggestion')).click()`);
  await waitUntil(evaluate, `!document.querySelector('video').seeking && [...document.querySelectorAll('button')].some(b => b.textContent.trim().startsWith('Set Hold 10 at ') && !b.disabled)`, 10000, "paused, decoded Hold 10 frame");
  // A native presentation/seek event can change readiness between CDP calls.
  // Check and click atomically; the successful action returns immediately and
  // is not repeated. Record provenance at that same acceptance instant.
  const { frameTimeSource } = await waitUntil(evaluate, `(() => {
    const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith('Set Hold 10 at '));
    if (!button || button.disabled || document.querySelector('video').seeking) return false;
    const frameTimeSource = document.querySelector('[data-frame-time-source]')?.dataset.frameTimeSource;
    button.click(); return { frameTimeSource };
  })()`, 10000, "ready Hold 10 acceptance");
  await waitUntil(evaluate, `Boolean(document.querySelector('.hold10-phase-grid'))`, 10000, "contact-defined race phases");
  const accepted = await evaluate(`(() => {
    const row = [...document.querySelectorAll('tbody tr')].find(r => r.firstElementChild?.textContent.trim() === 'Hold 10');
    const cells = [...row.querySelectorAll('td')].map(c => c.textContent.trim());
    return { rawTime: parseFloat(cells[1]), source: cells[3],
      phases: [...document.querySelectorAll('.hold10-phase-grid .metric strong')].map(e => parseFloat(e.textContent)) };
  })()`);
  const start = saved.timestamps.find(m => m.id === 'startSignal').rawTime;
  const finish = saved.timestamps.find(m => m.id === 'finishPad').rawTime;
  if (accepted.source !== 'Manual' || accepted.phases.length !== 2 ||
      Math.abs(accepted.phases[0] - (accepted.rawTime - start)) > 0.001 ||
      Math.abs(accepted.phases[1] - (finish - accepted.rawTime)) > 0.001 ||
      Math.abs(accepted.phases[0] + accepted.phases[1] - (finish - start)) > 0.001) {
    throw new Error('Reviewed Hold 10 did not produce consistent bottom/top race phases.');
  }
  if (await readSessionLibraryJson(evaluate) !== savedLibrary) {
    throw new Error('Unsaved frame review unexpectedly overwrote the saved library.');
  }
  const savedAfterReview = await saveCurrentSession(evaluate);
  const reviewedMarker = JSON.parse(savedAfterReview).find(s => s.id === saved.id)?.timestamps.find(m => m.id === 'hold10');
  if (reviewedMarker?.rawTime !== accepted.rawTime) throw new Error('Saving the reviewed contact did not preserve its timestamp.');
  if (reviewedMarker.acceptanceMode !== 'frame-review') throw new Error('Saving the reviewed contact lost its interactive review provenance.');
  if (frameTimeSource && !reviewedMarker.note?.includes(frameTimeSource === 'presentation' ? 'browser presented-frame timestamp' : 'Frame timestamp unavailable')) {
    throw new Error('Saved marker did not record its presented-frame or fallback time provenance.');
  }
  await evaluate(`(() => {
    const details = document.querySelector('.results-details');
    if (!details.open) details.querySelector('summary').click();
  })()`);
  await waitUntil(evaluate, `(() => { const i = document.querySelector('input[aria-label="Start Signal raw video time"]'); return i && !i.disabled && i.getClientRects().length; })()`, 10000, "visible Start edit input");
  await evaluate(`(() => {
    const input = document.querySelector('input[aria-label="Start Signal raw video time"]');
    input.focus(); if (document.activeElement !== input) throw new Error('Start edit input did not receive focus.');
  })()`);
  // Exercise browser keyboard events rather than focus/value/blur in one
  // JavaScript task: save/reload can replace a row during that synthetic turn.
  await send("Input.insertText", { text: String(start + 0.07) });
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await waitUntil(evaluate, `!document.querySelector('.hold10-second-pass') && !document.querySelector('.hold10-phase-grid')`, 10000, "stale Hold 10 evidence and phases to clear after Start edit");
  const draftCleared = await evaluate(`document.querySelector('input[aria-label="Start Signal raw video time"]').value === ''`);
  if (!draftCleared) throw new Error('The committed marker input retained stale text.');
  if (await readSessionLibraryJson(evaluate) !== savedAfterReview) {
    throw new Error('An unsaved Start edit unexpectedly overwrote the saved library.');
  }
  const editedDataset = await captureDatasetExport(evaluate);
  if (JSON.stringify(editedDataset.analysisBuild) !== JSON.stringify(saved.analysisBuild)) {
    throw new Error('Manual correction reassigned the original detector Start build.');
  }
  const exportedAcceptance = editedDataset.acceptedTimestamps;
  if (expectedNativeFrames && editedDataset.sourceFrameTimingAudit !== null) throw new Error('An edited Start retained stale source-frame audit evidence.');
  const editedStart = exportedAcceptance.find(marker => marker.markerId === 'startSignal');
  if (editedStart?.acceptanceMode !== 'manual-entry' || editedStart.userAccepted !== true ||
      exportedAcceptance.some(marker => marker.isGroundTruthLabel !== false)) {
    throw new Error('Dataset export confused operational acceptance with independent ground truth.');
  }
  return { passed: true, isGroundTruthLabel: false, acceptedRawTime: accepted.rawTime,
    startToHold10Seconds: accepted.phases[0], hold10ToFinishSeconds: accepted.phases[1], staleEvidenceCleared: true,
    frameTimeSource, savedReviewProvenance: true, pendingSeekCancellationVerified, acceptanceModesVerified: true,
    nativeSourceFrameTimingPreserved: expectedNativeFrames > 0 };
}

async function main() {
  const expectations = JSON.parse(await readFile(new URL("../benchmarks/real-video-results.json", import.meta.url), "utf8"));
  const publicResearch = JSON.parse(await readFile(new URL("../benchmarks/public-broadcast-results.json", import.meta.url), "utf8"));
  const knownFailures = JSON.parse(await readFile(new URL("../benchmarks/known-video-failures.json", import.meta.url), "utf8"));
  const labeledClimbs = JSON.parse(await readFile(new URL("../benchmarks/labeled-climbs.json", import.meta.url), "utf8"));
  const userReferences = JSON.parse(await readFile(new URL("../benchmarks/user-reported-references.json", import.meta.url), "utf8"));
  const privateTrials = expectations.trials ?? [];
  const expectedById = new Map([
    ...privateTrials.map((trial) => [trial.id, { trial, baselineStatus: "compared" }]),
    ...(publicResearch.trials ?? []).map((trial) => [trial.id, { trial, baselineStatus: "research-compared" }]),
  ]);
  const available = (await readdir(videoDirectory))
    .filter((fileName) => /\.(mov|mp4|m4v)$/i.test(fileName))
    .sort();
  // Extra exploratory clips can live beside the private regression set without
  // silently becoming required benchmarks. Explicit file arguments still run
  // them and report their observations as unbaselined.
  const files = requestedFiles?.length ? requestedFiles : privateTrials.map((trial) => trial.id);
  if (!files.length) throw new Error(`No benchmark videos found in ${videoDirectory}.`);
  const missing = files.filter((fileName) => !available.includes(fileName));
  if (missing.length) throw new Error(`Benchmark videos not found: ${missing.join(", ")}`);
  const protocol = await openProtocol();
  try {
    await waitUntil(protocol.evaluate, `document.readyState === 'complete' && Boolean(document.querySelector('.upload-dropzone'))`, 15000, "app load");
    const app = await protocol.evaluate(`({ url: location.href, version: document.querySelector('main[data-app-version]')?.dataset.appVersion,
      entryScripts: [...document.scripts].map(script => script.src).filter(Boolean) })`);
    const outcomes = [];
    for (const fileName of files) outcomes.push(await runTiming(protocol, fileName));
    const assertions = outcomes.map((outcome) => {
      const expected = expectedById.get(outcome.fileName);
      // A known total outranks the 2026-09-05 detector observations, which
      // pinned refusals and wrong endpoints as if they were correct.
      const climb = labeledClimbs.clips.find(clip => clip.file === outcome.fileName);
      const total = climb?.label ?? climb?.visualTotal;
      if (total != null && !cueSearchOnly) return validateLabeledTotal(outcome, total, climb.label != null ? "official-total" : "wall-timer-total");
      return validateOutcome(outcome, expected?.trial, expected?.baselineStatus);
    });
    const failures = assertions.flatMap((assertion) => assertion.errors.map((error) => `${assertion.fileName}: ${error}`));
    const safetyAssertions = [];
    const userReferenceAssertions = [];
    for (const outcome of outcomes) {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(path.join(videoDirectory, outcome.fileName))) hash.update(chunk);
      outcome.sourceSha256 = hash.digest("hex");
      const expectedSource = expectedById.get(outcome.fileName)?.trial.sourceSha256;
      if (expectedSource !== undefined) {
        outcome.sourceIdentityMatchesReference = sourceFingerprintMatches(expectedSource, outcome.sourceSha256);
        if (!outcome.sourceIdentityMatchesReference) failures.push(`${outcome.fileName}: source checksum does not match its regression reference.`);
      }
      for (const reference of userReferences.reports.filter(reference => reference.sourceFileName === outcome.fileName)) {
        const assertion = assessUserVideoReference(reference, outcome, outcome.sourceSha256, fullWorkflow);
        userReferenceAssertions.push(assertion);
        failures.push(...assertion.errors.map(error => `${outcome.fileName}: ${error}`));
      }
    }
    for (const testCase of knownFailures.cases.filter(testCase => files.includes(testCase.fileName))) {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(path.join(videoDirectory, testCase.fileName))) hash.update(chunk);
      const result = evaluateKnownVideoFailure(testCase, outcomes.find(outcome => outcome.fileName === testCase.fileName), hash.digest("hex"));
      safetyAssertions.push(result);
      if (result.failed) failures.push(`${testCase.fileName}: ${result.reason}`);
    }
    const report = { appUrl, app, videoDirectory, fullWorkflow, disableFrameCallback, disableVideoFrame, rejectAnalysisAudioRate, passed: failures.length === 0, assertions, safetyAssertions, userReferenceAssertions, outcomes };
    if (reportFile) {
      await mkdir(path.dirname(path.resolve(reportFile)), { recursive: true });
      await writeFile(reportFile, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
    }
    console.log(JSON.stringify(report, null, 2));
    if (failures.length) process.exitCode = 1;
  } finally {
    try { await browser.close(protocol.send); } finally { protocol.socket.close(); }
  }
}

/** The app must time this climb by itself, within about a frame and a half at 30 fps. */
function validateLabeledTotal(outcome, total, baselineStatus) {
  const errors = outcome.workflow?.error ? [`Full workflow: ${outcome.workflow.error}`] : [];
  const measured = parseTime(outcome.finish?.climbTime);
  if (measured === null) errors.push(`No total was measured; the known total is ${total.toFixed(2)}s.`);
  else if (Math.abs(measured - total) > 0.05) errors.push(`Measured ${measured.toFixed(3)}s; the known total is ${total.toFixed(2)}s.`);
  return { fileName: outcome.fileName, baselineStatus, errors, observations: [{ kind: "total", knownSeconds: total, measuredSeconds: measured,
    errorSeconds: measured === null ? null : Number((measured - total).toFixed(3)) }] };
}

function validateOutcome(outcome, expected, baselineStatus = "unbaselined") {
  const errors = [];
  const observations = [];
  if (outcome.workflow?.error) return { fileName: outcome.fileName, baselineStatus, errors: [`Full workflow: ${outcome.workflow.error}`] };
  if (!expected) return { fileName: outcome.fileName, baselineStatus: "unbaselined", errors };
  if (outcome.workflow && Number.isFinite(expected.com?.fullWorkflowMinimumValidCoverage)) {
    const coverage = outcome.workflow.requestedFrames > 0 ? outcome.workflow.validFrames / outcome.workflow.requestedFrames : 0;
    if (coverage < expected.com.fullWorkflowMinimumValidCoverage) {
      errors.push(`Full COM workflow retained ${(coverage * 100).toFixed(1)}% usable frames; expected at least ${(expected.com.fullWorkflowMinimumValidCoverage * 100).toFixed(1)}%.`);
    }
  }
  if (outcome.workflow && expected.hold10?.fullWorkflowRequiresSecondPass) {
    const evidence = outcome.workflow.secondPass;
    if (!evidence?.available || evidence.previewCount < 5 || evidence.previewCount > 9 || !evidence.previewsLoaded) {
      errors.push("Full workflow did not produce a loaded, bounded Hold 10 context filmstrip.");
    }
    if (evidence?.previewsLoaded) {
      const times=evidence.previewTimes ?? [];
      if (new Set(times).size!==times.length || times.some((t,i)=>!Number.isFinite(t)||(i>0&&t<=times[i-1])))
        errors.push("Hold 10 filmstrip repeats frames or has unordered timestamps.");
      const candidates=[evidence.coarseRawTime,evidence.denseRawTime].filter(t=>typeof t==='number'&&Number.isFinite(t));
      if (candidates.length && (!times.length || times[0]>=Math.min(...candidates)-.1 || times.at(-1)<=Math.max(...candidates)+.1))
        errors.push("Hold 10 filmstrip omitted approach/follow-through around its available estimates.");
      if (candidates.some(candidate=>!times.some(time=>Math.abs(time-candidate)<.06)))
        errors.push("Hold 10 filmstrip omitted a frame near a displayed estimate.");
    }
    if (evidence?.acceptedHold10 !== 'Not set') errors.push("Second-pass evidence incorrectly accepted Hold 10 without frame review.");
    if (expected.hold10.fullWorkflowRequiresRegisteredHold && evidence?.targetSource !== 'visual-alignment') {
      errors.push("Full workflow did not recover the visibly registered Hold 10 target.");
    }
  }
  const acceptedStart = parseTime(outcome.start?.rawTime);
  const reviewStart = parseFirstTime(outcome.reviewStart);
  if (expected.start?.status === "accepted") {
    compareTime(errors, "accepted Start", acceptedStart, expected.start.rawTime);
    compareText(errors, "accepted Start source", outcome.start?.source, expected.start.source);
    compareText(errors, "accepted Start confidence", outcome.start?.confidence, expected.start.confidence);
    if (Number.isFinite(expected.start.firstMovementRawTime)) {
      compareTime(errors, "accepted First Movement", parseTime(outcome.firstMovement?.rawTime), expected.start.firstMovementRawTime);
      compareText(errors, "accepted First Movement confidence", outcome.firstMovement?.confidence, expected.start.firstMovementConfidence);
    }
  } else if (expected.start?.status === "review") {
    if (acceptedStart !== null) errors.push(`Start was automatically accepted at ${acceptedStart.toFixed(3)}s but review was expected.`);
    if (isUnverifiedReviewCursor(expected.start, baselineStatus)) {
      // Broadcasts and explicitly unverified private cursors are not exact labels.
      // Keep cursor changes visible, but do not force a camera-cut timestamp
      // to remain the selected suggestion after better evidence filtering.
      observations.push({ kind: "unverified-review-cursor", historicalRawTime: expected.start.rawTime,
        currentRawTime: reviewStart, deltaSeconds: reviewStart === null ? null : reviewStart - expected.start.rawTime,
        isGroundTruthLabel: false });
    } else compareTime(errors, "review Start candidate", reviewStart, expected.start.rawTime);
  }

  // Finish is only reachable in this automatic timing run when Start itself is
  // accepted. Reviewed-start continuation is covered manually in the benchmark.
  if (expected.start?.status === "accepted") {
    const acceptedFinish = parseTime(outcome.finish?.rawTime);
    if (expected.finish?.status === "accepted") {
      compareTime(errors, "accepted Finish", acceptedFinish, expected.finish.rawTime);
      compareText(errors, "accepted Finish source", outcome.finish?.source, expected.finish.source);
      compareText(errors, "accepted Finish confidence", outcome.finish?.confidence, expected.finish.confidence);
    } else if (expected.finish?.status === "review") {
      if (acceptedFinish !== null) errors.push(`Finish was automatically accepted at ${acceptedFinish.toFixed(3)}s but review was expected.`);
      // A disputed historical cursor is not an event to pin the detector to.
      // Keep the refusal assertion, and score exact times only after review.
      if (expected.finish.labelReview?.status !== "disputed") {
        compareTime(errors, "review Finish cursor", parseFirstTime(outcome.finishStatus) ??
          parseFirstTime(outcome.status.match(/finish[^.]*?(\d+\.\d+)s/i)?.[0]), expected.finish.rawTime);
      }
    } else if (expected.finish?.status === "not-found-after-scene-cut-guard") {
      if (acceptedFinish !== null) errors.push(`Finish was automatically accepted at ${acceptedFinish.toFixed(3)}s after a moving-camera finish should have been rejected.`);
      const reviewBoundary = parseFirstTime(outcome.finishStatus) ??
        parseFirstTime(outcome.status.match(/finish[^.]*?(\d+\.\d+)s/i)?.[0]);
      if (reviewBoundary !== null) errors.push(`Finish supplied a ${reviewBoundary.toFixed(3)}s review boundary after the scene-cut guard should have rejected it.`);
    }
  }
  return { fileName: outcome.fileName, baselineStatus, errors, observations };
}

function parseTime(value) {
  if (typeof value !== "string" || value === "Not set") return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseFirstTime(value) {
  if (typeof value !== "string") return null;
  const match = value.match(/(\d+(?:\.\d+)?)s/);
  return match ? Number(match[1]) : null;
}

function compareTime(errors, label, actual, expected, tolerance = 0.04) {
  if (!Number.isFinite(actual)) {
    errors.push(`${label} was missing; expected ${expected.toFixed(3)}s.`);
  } else if (Math.abs(actual - expected) > tolerance) {
    errors.push(`${label} was ${actual.toFixed(3)}s; expected ${expected.toFixed(3)}s ± ${tolerance.toFixed(3)}s.`);
  }
}

function compareText(errors, label, actual, expected) {
  if (expected === undefined) return;
  if (actual !== expected) errors.push(`${label} was ${JSON.stringify(actual)}; expected ${JSON.stringify(expected)}.`);
}

try {
  await main();
} finally {
  try { await browser?.close(); } finally { protocolSocket?.close(); }
}
