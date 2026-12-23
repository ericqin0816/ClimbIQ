import type { PointerEvent, RefObject } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  BiomechanicsFrame,
  BiomechanicsResult,
  BiomechanicsSession,
  Confidence,
  NormalizedPoint,
  NormalizedZone,
  VideoMetadata,
  WallCalibration,
} from "../types";
import { isTrajectoryFrameExcluded } from "../lib/biomechanics";
import { bandLabel, chartMetricChunks, describeRunLead, describeWallPace, formatMeters, holdLevel, type WallPace } from "../lib/biomechanicsPresentation";
import { SpeedTimeChart } from "./insights/SpeedTimeChart";
import { WallPaceChart } from "./insights/WallPaceChart";
import "./insights/insights.css";
import "./BiomechanicsCharts.css";
import { analyzePoseVideo, PoseAnalysisCancelledError, type PoseAnalysisProgress } from "../lib/poseAnalysis";
import { selectBiomechanicsResultCoveringRange } from "../lib/biomechanicsFreshness";
import {
  trimBiomechanicsResultAtFinish,
  type BiomechanicsFinishCutoff,
} from "../lib/biomechanicsFinish";
import { captureFrame, clamp, roundTime } from "../lib/videoFrameSampler";
import {
  buildWallCalibration,
  validateWallCalibration,
  WALL_CORNER_TEMPLATE,
} from "../lib/wallCalibration";
import {
  analyzeRouteSplits,
  type RouteSplitAnalysis,
} from "../lib/routeSplits";
import { projectStandardSpeedRouteToImage } from "../lib/standardSpeedRoute";
import { completeDraftPoint, completedCalibrationPoints, editCalibrationCoordinate, emptyWallCalibrationDraft, markNextCalibrationCorner, nextCalibrationCorner, undoCalibrationCorner } from "../lib/wallCalibrationDraft";
import type { AlignedRouteHold, RouteAlignmentResult } from "../lib/routeAlignment";

interface BiomechanicsPanelProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  metadata: VideoMetadata | null;
  currentTime: number;
  startRawTime: number | null;
  finishRawTime: number | null;
  fallbackFinishRawTime?: number | null;
  identityZone?: NormalizedZone;
  session: BiomechanicsSession;
  displayResult?: BiomechanicsResult;
  finishCutoff?: BiomechanicsFinishCutoff;
  analysisBlocked: boolean;
  onSessionChange: (session: BiomechanicsSession) => void;
  onRunningChange: (running: boolean) => void;
  onJump: (time: number) => void;
  runVideoTask: <T>(taskName: string, work: () => Promise<T>, completeMessage: string) => Promise<T>;
  onLocateRoute?: (
    startRawTime: number,
    endRawTime: number,
    calibration: WallCalibration,
    signal?: AbortSignal,
  ) => Promise<RouteAlignmentResult>;
}

const SKELETON_CONNECTIONS: Array<[number, number]> = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [11, 23], [12, 24], [23, 24], [23, 25], [25, 27],
  [27, 29], [29, 31], [24, 26], [26, 28], [28, 30], [30, 32],
];

export function BiomechanicsPanel({
  videoRef,
  metadata,
  currentTime,
  startRawTime,
  finishRawTime,
  fallbackFinishRawTime,
  identityZone,
  session,
  displayResult,
  finishCutoff,
  analysisBlocked,
  onSessionChange,
  onRunningChange,
  onJump,
  runVideoTask,
  onLocateRoute,
}: BiomechanicsPanelProps) {
  const [calibrationFrame, setCalibrationFrame] = useState<string | null>(null);
  const [calibrationFrameTime, setCalibrationFrameTime] = useState(0);
  const [calibrationDraft, setCalibrationDraft] = useState(emptyWallCalibrationDraft);
  const draftPoints = calibrationDraft.points;
  const [staticCameraConfirmed, setStaticCameraConfirmed] = useState(
    session.calibration?.staticCameraConfirmed ?? false,
  );
  const [rangeStart, setRangeStart] = useState(startRawTime ?? 0);
  const [rangeEnd, setRangeEnd] = useState(
    finishRawTime ?? fallbackFinishRawTime ?? metadata?.duration ?? 0,
  );
  const [progress, setProgress] = useState<PoseAnalysisProgress | null>(null);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [showCalibrationEditor, setShowCalibrationEditor] = useState(!session.calibration);
  const [setupOpen, setSetupOpen] = useState(!session.result);
  const setupRef = useRef<HTMLDetailsElement>(null);
  const resultsRef = useRef<HTMLHeadingElement>(null);
  const revealResults = useRef(false);
  const cancelledRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const identityZoneRef = useRef(identityZone);
  const controlsBlocked = running || analysisBlocked;

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      abortControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (startRawTime !== null) {
      setRangeStart(startRawTime);
    }
  }, [startRawTime]);

  useEffect(() => {
    const inferredEnd = finishRawTime ?? fallbackFinishRawTime;
    if (inferredEnd !== null && inferredEnd !== undefined) {
      setRangeEnd(metadata?.duration ? Math.min(inferredEnd, metadata.duration) : inferredEnd);
    } else if (metadata?.duration) {
      setRangeEnd(metadata.duration);
    }
  }, [finishRawTime, fallbackFinishRawTime, metadata?.duration]);

  useEffect(() => {
    setStaticCameraConfirmed(session.calibration?.staticCameraConfirmed ?? false);
  }, [session.calibration?.staticCameraConfirmed]);

  useEffect(() => {
    identityZoneRef.current = identityZone;
  }, [identityZone]);

  const calibrationValidation = useMemo(
    () => validateWallCalibration(session.calibration),
    [session.calibration],
  );
  const rangeValid = Number.isFinite(rangeStart) && Number.isFinite(rangeEnd) &&
    rangeStart >= 0 && rangeEnd > rangeStart && rangeEnd <= (metadata?.duration ?? 0) + 0.001;
  const resultStale = Boolean(
    session.result &&
    !selectBiomechanicsResultCoveringRange(session.result, {
      startRawTime: rangeStart,
      endRawTime: rangeEnd,
      identityZone,
    }),
  );
  const locallyTrimmedResult = useMemo(
    () => session.result && session.calibration && !resultStale
      ? trimBiomechanicsResultAtFinish(session.result, session.calibration, {
          acceptedFinishRawTime: rangeEnd,
        })
      : null,
    [rangeEnd, resultStale, session.calibration, session.result],
  );
  const visibleResult = displayResult ?? locallyTrimmedResult?.result;
  const visibleFinishCutoff = finishCutoff ?? locallyTrimmedResult?.cutoff;
  const calibrationReady = calibrationValidation.valid;
  const automaticRangeReady = startRawTime !== null &&
    (finishRawTime !== null || (fallbackFinishRawTime !== null && fallbackFinishRawTime !== undefined)) &&
    rangeValid;
  const nextCornerIndex = nextCalibrationCorner(calibrationDraft);
  const nextCorner = WALL_CORNER_TEMPLATE[nextCornerIndex];
  const completePoints = completedCalibrationPoints(calibrationDraft);
  const hasDraftCoordinates = draftPoints.some(point => point.x !== null || point.y !== null);

  useEffect(() => {
    setShowCalibrationEditor(!calibrationReady);
  }, [calibrationReady, session.calibration?.frameRawTime]);

  const showingResult = Boolean(visibleResult && !resultStale);
  useEffect(() => {
    if (!showingResult) { setSetupOpen(true); return; }
    // Automatic results tuck the setup away. Someone working in it keeps it open.
    if (!revealResults.current && !setupRef.current?.contains(document.activeElement)) setSetupOpen(false);
  }, [showingResult]);
  useEffect(() => {
    if (running || !revealResults.current) return;
    revealResults.current = false;
    if (!showingResult) return;
    setSetupOpen(false);
    resultsRef.current?.focus();
  }, [running, showingResult]);

  function captureCalibrationFrame() {
    const video = videoRef.current;
    if (controlsBlocked || abortControllerRef.current) {
      setError("Wait for the active video analysis to finish before capturing a calibration frame.");
      return;
    }
    if (!video || !metadata?.metadataLoaded) {
      setError("Load a video before capturing a wall-calibration frame.");
      return;
    }
    const captured = captureFrame(video);
    setCalibrationFrame(captured.dataUrl);
    setCalibrationFrameTime(roundTime(video.currentTime));
    setCalibrationDraft(emptyWallCalibrationDraft());
    setShowCalibrationEditor(true);
    setError("");
    setStatus("Frame captured. Mark bottom left, bottom right, top right, then top left.");
  }

  function handleCalibrationPointer(event: PointerEvent<HTMLDivElement>) {
    if (controlsBlocked || abortControllerRef.current || nextCornerIndex < 0) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      return;
    }
    setCalibrationDraft((current) => markNextCalibrationCorner(current,
      {
        x: clamp((event.clientX - rect.left) / rect.width, 0, 1),
        y: clamp((event.clientY - rect.top) / rect.height, 0, 1),
      },
    ));
    setError("");
  }

  function updateDraftCoordinate(index: number, axis: "x" | "y", text: string) {
    if (controlsBlocked || abortControllerRef.current) {
      return;
    }
    setCalibrationDraft(current => editCalibrationCoordinate(current, index, axis, text));
  }

  function saveCalibration() {
    if (controlsBlocked || abortControllerRef.current) return;
    try {
      if (!completePoints) throw new Error("Enter both coordinates for all four wall corners before saving.");
      const calibration = buildWallCalibration(completePoints, calibrationFrameTime, staticCameraConfirmed);
      const validation = validateWallCalibration(calibration);
      if (!validation.valid) {
        throw new Error(validation.error);
      }
      onSessionChange({ ...session, calibration, result: undefined });
      setShowCalibrationEditor(false);
      setStatus("New wall calibration saved. Old charts were cleared, so run the analysis again.");
      setError("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Wall calibration could not be saved.");
    }
  }

  function updateSetting<K extends keyof BiomechanicsSession["settings"]>(
    key: K,
    value: BiomechanicsSession["settings"][K],
  ) {
    if (controlsBlocked || abortControllerRef.current) return;
    onSessionChange({
      ...session,
      settings: { ...session.settings, [key]: value },
      result: undefined,
    });
    setStatus("Settings changed. Run the analysis again.");
  }

  async function runAnalysis() {
    // The ref also closes synchronous re-entry before React publishes running.
    if (controlsBlocked || abortControllerRef.current) return;
    const video = videoRef.current;
    if (!video || !metadata?.metadataLoaded || video.error || video.readyState < 2 ||
        !session.calibration || !calibrationValidation.valid || !rangeValid) {
      setError(calibrationValidation.error ?? "Load a video, calibrate the wall, and choose a valid range.");
      return;
    }

    cancelledRef.current = false;
    const abortController = new AbortController();
    const analysisIdentityZone = identityZone ? { ...identityZone } : undefined;
    abortControllerRef.current = abortController;
    setRunning(true);
    onRunningChange(true);
    setProgress({ phase: "loading", processed: 0, total: 0 });
    setStatus("Loading the on-device pose model…");
    setError("");
    try {
      const result = await runVideoTask(
        "biomechanics",
        async () => {
          if (onLocateRoute) {
            setStatus("Locating the 20 visible route holds...");
            await onLocateRoute(rangeStart, rangeEnd, session.calibration!, abortController.signal);
          }
          return analyzePoseVideo({
          video,
          startRawTime: rangeStart,
          endRawTime: rangeEnd,
          settings: session.settings,
          calibration: session.calibration!,
          identityZone: analysisIdentityZone,
          onProgress: (next) => {
            setProgress(next);
            setStatus(next.phase === "analyzing"
              ? `Analyzing pose ${next.processed} of ${next.total}…`
              : next.phase === "finalizing"
                ? "Calculating calibrated COM and velocity…"
                : "Loading the on-device pose model…");
          },
          isCancelled: () => cancelledRef.current,
            signal: abortController.signal,
          });
        },
        "Biomechanics analysis complete. Video restored to its previous position.",
      );
      if (cancelledRef.current || abortController.signal.aborted) {
        throw new PoseAnalysisCancelledError();
      }
      if (!zonesEqual(result.identityZone, identityZoneRef.current)) {
        throw new Error("The Start Body Zone changed during analysis, so the stale pose result was discarded. Run it again with the final zone.");
      }
      onSessionChange({ ...session, result });
      const selectedFrames = result.metrics.selectedFrames ?? result.metrics.detectedFrames;
      if (result.metrics.detectedFrames === 0) {
        setStatus("Pose scan finished, but no athlete was detected.");
        setError("No climber was found. Check that the four corners sit on the real lane and that the climber is visible at the start.");
      } else if (selectedFrames === 0) {
        setStatus("People were found, but the climber could not be selected safely.");
        setError("Draw the Start Body Zone tightly around the climber at the start, then run again.");
      } else if (result.metrics.validFrames === 0) {
        setStatus(`Pose tracking worked on ${selectedFrames}/${result.metrics.requestedFrames} frames, but no COM frame passed the body-segment quality check.`);
        setError("The climber was found, but hips, knees or shoulders were hidden too often. Try the 20% distant-wall setting or a clearer angle.");
      } else {
        setStatus(`Charts ready: ${result.metrics.validFrames} of ${result.metrics.requestedFrames} frames tracked.`);
        revealResults.current = true;
      }
    } catch (caught) {
      if (caught instanceof PoseAnalysisCancelledError) {
        setStatus("Analysis cancelled. Your previous charts were kept.");
      } else {
        setError(caught instanceof Error ? caught.message : "Biomechanics analysis failed.");
      }
    } finally {
      setRunning(false);
      abortControllerRef.current = null;
      onRunningChange(false);
      setProgress(null);
    }
  }

  return (
    <div className="biomechanics-panel insight" aria-busy={running}>
      {showingResult && (
        <BiomechanicsResultView
          result={visibleResult!}
          calibration={session.calibration}
          currentTime={currentTime}
          onJump={time => { if (!controlsBlocked && !abortControllerRef.current) onJump(time); }}
          controlsBlocked={controlsBlocked}
          headingRef={resultsRef}
        />
      )}

      <div aria-live="polite" className="com-messages">
        {status && <p className="status-message">{status}</p>}
        {error && <p className="analysis-error i-error">{error}</p>}
        {visibleFinishCutoff?.source === "top-completion" && (
          <p className="status-message">
            Charts stop at {visibleFinishCutoff.cutoffRawTime.toFixed(3)}s, when you topped out. The way down is left out.
          </p>
        )}
      </div>

      <details ref={setupRef} className="com-setup i-fold" open={setupOpen} onToggle={event => { if (event.target === event.currentTarget) setSetupOpen(event.currentTarget.open); }}>
      <summary>{showingResult ? "Wall scale and tracking settings" : "Set up body tracking"}
        <small>{calibrationReady ? session.calibration?.source === "automatic-approximate" ? "Scale: automatic" : "Scale: marked by you" : "Scale: not set"}</small></summary>
      <div className="i-fold-body">
      {!showingResult && <p className="com-intro">See where on the wall you were fast, slow or stopped. Tracking runs on this device and never changes your start or finish time.</p>}
      <ul className="com-readiness" aria-label="Center of mass readiness">
        <ReadinessItem ready={Boolean(metadata?.metadataLoaded)} label="Video" detail={metadata?.metadataLoaded ? "Loaded" : "Load a clip"} />
        <ReadinessItem ready={automaticRangeReady} label="Timing" detail={automaticRangeReady ? `${rangeStart.toFixed(3)}s to ${rangeEnd.toFixed(3)}s` : "Run Quick Analyze"} />
        <ReadinessItem
          ready={calibrationReady}
          label="Wall scale"
          detail={calibrationReady
            ? session.calibration?.source === "automatic-approximate" ? session.calibration.confidence === "High" ? "Measured from the holds" : "Automatic estimate" : "Marked by you"
            : "Quick Analyze estimates it"}
        />
      </ul>

      <div className="biomechanics-setup-grid">
        {calibrationReady && !showCalibrationEditor ? (
          <div className="calibration-ready-row">
            <div>
              <strong>{session.calibration?.source === "automatic-approximate" && session.calibration.confidence !== "High" ? "Wall scale estimated" : "Wall scale ready"}</strong>
              <span>
                {session.calibration?.source === "automatic-approximate"
                  ? session.calibration.confidence === "High"
                    ? `Measured from the route's holds at ${session.calibration.frameRawTime.toFixed(3)}s. Mark the four corners yourself if it looks off.`
                    : `Worked out from the video at ${session.calibration.frameRawTime.toFixed(3)}s, ${(session.calibration.confidence ?? "Low").toLowerCase()} confidence. Mark the four corners yourself for metres you can trust.`
                  : `Marked at ${session.calibration!.frameRawTime.toFixed(3)}s. It holds as long as the camera stays put.`}
              </span>
            </div>
            <button onClick={() => { if (!controlsBlocked) setShowCalibrationEditor(true); }} disabled={controlsBlocked}>Edit calibration</button>
          </div>
        ) : (
        <section className="biomechanics-step" aria-labelledby="wall-calibration-heading">
          <div className="step-heading-row">
            <div>
              <h3 id="wall-calibration-heading">Mark the four wall corners</h3>
            </div>
            {calibrationReady && <button onClick={() => { if (!controlsBlocked) setShowCalibrationEditor(false); }} disabled={controlsBlocked}>Close</button>}
          </div>
          <p>
            Pause where the whole lane is visible, capture the frame, then mark its corners. Side angles are fine: follow the edges you see, even if they slope.
          </p>
          <div className="button-row">
            <button className="primary" onClick={captureCalibrationFrame} disabled={!metadata?.metadataLoaded || controlsBlocked}>
              {calibrationFrame ? "Capture a different frame" : "Capture current full-wall frame"}
            </button>
            {hasDraftCoordinates && (
              <>
                <button onClick={() => { if (!controlsBlocked) setCalibrationDraft(undoCalibrationCorner); }} disabled={controlsBlocked}>
                  Undo last point
                </button>
                <button
                  onClick={() => {
                    if (controlsBlocked || abortControllerRef.current) return;
                    setCalibrationDraft(emptyWallCalibrationDraft());
                    setStatus("Draft wall corners cleared.");
                  }}
                  disabled={controlsBlocked}
                >
                  Start over
                </button>
              </>
            )}
          </div>

          {calibrationFrame && (
            <p className="calibration-next" aria-live="polite">
              {nextCorner ? `Next: ${nextCorner.label.toLowerCase()}, ${nextCornerIndex + 1} of 4.` : "All four marked. Confirm the camera stayed still, then save."}
            </p>
          )}

          {calibrationFrame && (
            <div
              className="wall-calibration-stage"
              style={{ aspectRatio: `${metadata?.videoWidth || 16} / ${metadata?.videoHeight || 9}` }}
            >
              <img src={calibrationFrame} alt="Captured full-wall frame for calibration" />
              <div
                className="wall-calibration-overlay"
                onPointerDown={handleCalibrationPointer}
                aria-disabled={controlsBlocked}
                aria-label="Wall calibration image. Mark bottom left, bottom right, top right, then top left."
              >
                {draftPoints.map((point, index) => completeDraftPoint(point) ? (
                  <span
                    key={WALL_CORNER_TEMPLATE[index].id}
                    className="wall-corner-marker"
                    style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }}
                  >
                    {index + 1}
                  </span>
                ) : null)}
              </div>
            </div>
          )}

          {calibrationFrame && <details className="i-fold calibration-fine-tune">
          <summary>Type exact corner positions</summary>
          <div className="corner-coordinate-grid">
            {WALL_CORNER_TEMPLATE.map((corner, index) => (
              <fieldset key={corner.id}>
                <legend>{index + 1}. {corner.label}</legend>
                <label>
                  X (% of frame)
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    value={draftPoints[index].x !== null ? (draftPoints[index].x * 100).toFixed(1) : ""}
                    onChange={(event) => updateDraftCoordinate(index, "x", event.target.value)}
                    disabled={controlsBlocked}
                  />
                </label>
                <label>
                  Y (% of frame)
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    value={draftPoints[index].y !== null ? (draftPoints[index].y * 100).toFixed(1) : ""}
                    onChange={(event) => updateDraftCoordinate(index, "y", event.target.value)}
                    disabled={controlsBlocked}
                  />
                </label>
              </fieldset>
            ))}
          </div>
          </details>}

          <label className="confirmation-control i-check">
            <input
              type="checkbox"
              checked={staticCameraConfirmed}
              onChange={(event) => { if (!controlsBlocked) setStaticCameraConfirmed(event.target.checked); }}
              disabled={controlsBlocked}
            />
            <span>The camera stays fixed from start to finish: no pan, tilt, shake or zoom.</span>
          </label>
          <div className="button-row">
            <button className="primary" onClick={saveCalibration} disabled={!completePoints || !staticCameraConfirmed || controlsBlocked}>
              Save wall calibration
            </button>
            {session.calibration && (
              <button
                onClick={() => {
                  if (controlsBlocked || abortControllerRef.current) return;
                  onSessionChange({ ...session, calibration: undefined, result: undefined });
                  setCalibrationDraft(emptyWallCalibrationDraft());
                  setStatus("Wall scale and charts removed.");
                }}
                disabled={controlsBlocked}
              >
                Remove saved calibration
              </button>
            )}
          </div>
          {!calibrationReady && <p className="guidance i-note">{calibrationValidation.error}</p>}
        </section>
        )}

        <section className="biomechanics-step" aria-labelledby="pose-analysis-heading">
          <div className="step-heading-row">
            <div>
              <h3 id="pose-analysis-heading">Track the climber</h3>
            </div>
          </div>
          <p>
            Follows your body from start to finish, then charts your speed up the wall. Your path also shows over the video as it plays.
          </p>
          {!metadata?.metadataLoaded && <p className="com-action-message">Load a video to begin.</p>}
          {metadata?.metadataLoaded && !automaticRangeReady && (
            <p className="com-action-message">Run Quick Analyze first to find your start and finish.</p>
          )}
          {metadata?.metadataLoaded && automaticRangeReady && !calibrationReady && (
            <p className="com-action-message">Mark the four lane corners so distances and speeds are real metres.</p>
          )}
          {!identityZone && metadata?.metadataLoaded && (
            <p className="i-note">The climber is picked automatically. Add a Start Body Zone only if it follows the wrong person.</p>
          )}
          {resultStale && <p className="com-action-message">Your timing or lane changed, so the old charts no longer match. Run the analysis again.</p>}
          <details className="i-fold com-advanced-settings">
          <summary>Range and tracking settings</summary>
          <div className="form-grid biomechanics-controls">
            <label>
              Start in video (s)
              <input
                type="number"
                min="0"
                step="0.001"
                value={rangeStart}
                onChange={(event) => { if (!controlsBlocked) setRangeStart(Number(event.target.value)); }}
                disabled={controlsBlocked}
              />
            </label>
            <label>
              End in video (s)
              <input
                type="number"
                min="0"
                step="0.001"
                value={rangeEnd}
                onChange={(event) => { if (!controlsBlocked) setRangeEnd(Number(event.target.value)); }}
                disabled={controlsBlocked}
              />
            </label>
            <label>
              Sample rate
              <select
                value={session.settings.sampleFps}
                onChange={(event) => updateSetting("sampleFps", Number(event.target.value))}
                disabled={controlsBlocked}
              >
                <option value={5}>5 per second, faster</option>
                <option value={10}>10 per second, recommended</option>
                <option value={15}>15 per second, experimental</option>
              </select>
            </label>
            <label>
              Minimum landmark visibility
              <select
                value={session.settings.minVisibility}
                onChange={(event) => updateSetting("minVisibility", Number(event.target.value))}
                disabled={controlsBlocked}
              >
                <option value={0.2}>20%, distant wall</option>
                <option value={0.25}>25%, recommended</option>
                <option value={0.35}>35%, stricter</option>
                <option value={0.45}>45%</option>
                <option value={0.6}>60%, strict</option>
              </select>
            </label>
            <label>
              Required visible body mass
              <select
                value={session.settings.minMassCoverage}
                onChange={(event) => updateSetting("minMassCoverage", Number(event.target.value))}
                disabled={controlsBlocked}
              >
                <option value={0.7}>70%, distant wall</option>
                <option value={0.75}>75%, recommended</option>
                <option value={0.8}>80%, stricter</option>
                <option value={0.85}>85%</option>
                <option value={0.9}>90%</option>
                <option value={0.95}>95%, strict</option>
              </select>
            </label>
            <label>
              Smoothing window
              <select
                value={session.settings.smoothingWindowSeconds}
                onChange={(event) => updateSetting("smoothingWindowSeconds", Number(event.target.value))}
                disabled={controlsBlocked}
              >
                <option value={0.15}>±0.15s</option>
                <option value={0.2}>±0.20s, recommended</option>
                <option value={0.25}>±0.25s</option>
              </select>
            </label>
          </div>
          <p className="model-note i-note">Speed is your centre of mass projected onto the wall, using published adult male body-segment weights. It is an estimate, not a 3D or clinical measurement.</p>
          </details>
          {!rangeValid && <p className="com-action-message">Choose a range inside the video, with the end after the start.</p>}
          <div className="button-row">
            {(running || (metadata?.metadataLoaded && calibrationReady && rangeValid)) && (
              <button
                className="primary"
                onClick={runAnalysis}
                disabled={controlsBlocked}
              >
                {running ? "Analyzing center of mass…" : automaticRangeReady ? "Analyze center of mass" : "Analyze selected range"}
              </button>
            )}
            {running && <button onClick={() => {
              cancelledRef.current = true;
              abortControllerRef.current?.abort();
              setStatus("Cancelling after the current frame…");
            }}>Cancel</button>}
            {!running && session.result && (
              <button onClick={() => {
                if (controlsBlocked || abortControllerRef.current) return;
                onSessionChange({ ...session, result: undefined });
                setStatus("Charts cleared. The wall scale was kept.");
              }} disabled={controlsBlocked}>
                Clear result
              </button>
            )}
          </div>
          {running && progress && (
            <div className="analysis-progress">
              <progress aria-label="Tracking progress" value={progress.processed} max={Math.max(progress.total, 1)} />
              <span>{progress.total ? `${progress.processed}/${progress.total} frames` : "Loading the tracker"}</span>
            </div>
          )}
        </section>
      </div>

      </div>
      </details>
    </div>
  );
}

export function PoseVideoOverlay({
  result,
  calibration,
  hold10ImageOverride,
  alignedRouteHolds,
  currentTime,
  videoWidth,
  videoHeight,
}: {
  result?: BiomechanicsResult;
  calibration?: WallCalibration;
  hold10ImageOverride?: NormalizedPoint;
  alignedRouteHolds?: AlignedRouteHold[];
  currentTime: number;
  videoWidth: number;
  videoHeight: number;
}) {
  if (!result || !videoWidth || !videoHeight) {
    return null;
  }
  const frame = nearestFrame(result.frames, currentTime, 0.6 / result.settings.sampleFps);
  // Holds nobody saw in the video are drawn with a dashed ring.
  const placedIds = new Set((alignedRouteHolds ?? []).filter(entry => entry.projected && !entry.observedImage).map(entry => entry.holdId));
  let routeHolds: ReturnType<typeof projectStandardSpeedRouteToImage> = [];
  try {
    const visualById = new Map((alignedRouteHolds ?? []).map((entry) => [entry.holdId, entry.image]));
    const projected = calibration ? projectStandardSpeedRouteToImage(calibration) : [];
    routeHolds = alignedRouteHolds?.length
      ? projected.filter((entry) => visualById.has(entry.hold.id) || (entry.hold.id === 10 && hold10ImageOverride)).map((entry) => ({
          ...entry,
          image: entry.hold.id === 10 && hold10ImageOverride
            ? hold10ImageOverride
            : visualById.get(entry.hold.id)!,
        }))
      : hold10ImageOverride
        ? projected.filter((entry) => entry.hold.id === 10).map((entry) => ({ ...entry, image: hold10ImageOverride }))
        : [];
  } catch {
    routeHolds = [];
  }
  if ((!frame || (!frame.landmarks.length && !frame.imageCom)) && !routeHolds.length) {
    return null;
  }
  const byIndex = new Map((frame?.landmarks ?? []).map((landmark) => [landmark.index, landmark]));
  const pathChunks = frame
    ? buildImageComTrailChunks(result.frames, frame.rawTime, videoWidth, videoHeight)
    : [];

  return (
    <svg
      className="pose-video-overlay"
      viewBox={`0 0 ${videoWidth} ${videoHeight}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      {routeHolds.map(({ hold, image }) => (
        image.x >= -0.05 && image.x <= 1.05 && image.y >= -0.05 && image.y <= 1.05 ? (
          <g key={hold.id} className={`video-route-hold${hold.id === 10 ? " hold-10" : ""}${placedIds.has(hold.id) ? " is-placed" : ""}`}>
            <circle
              cx={image.x * videoWidth}
              cy={image.y * videoHeight}
              r={Math.max(5, videoWidth * (hold.id === 10 ? 0.009 : 0.006))}
            />
            <text
              x={image.x * videoWidth}
              y={image.y * videoHeight}
              fontSize={Math.max(12, videoWidth * (hold.id === 10 ? 0.022 : 0.017))}
            >
              {hold.id}
            </text>
          </g>
        ) : null
      ))}
      {pathChunks.map((points, index) => (
        <polyline key={index} className="video-com-trail" points={points} />
      ))}
      {SKELETON_CONNECTIONS.map(([from, to]) => {
        const left = byIndex.get(from);
        const right = byIndex.get(to);
        if (!left || !right) {
          return null;
        }
        return (
          <line
            key={`${from}-${to}`}
            x1={left.x * videoWidth}
            y1={left.y * videoHeight}
            x2={right.x * videoWidth}
            y2={right.y * videoHeight}
            className={Math.min(left.visibility, right.visibility) < result.settings.minVisibility ? "low-confidence" : ""}
          />
        );
      })}
      {(frame?.landmarks ?? [])
        .filter((landmark) => SKELETON_CONNECTIONS.some(([from, to]) => from === landmark.index || to === landmark.index))
        .map((landmark) => (
          <circle
            key={landmark.index}
            cx={landmark.x * videoWidth}
            cy={landmark.y * videoHeight}
            r={Math.max(3, videoWidth * 0.004)}
            className={landmark.visibility < result.settings.minVisibility ? "low-confidence" : ""}
          />
        ))}
      {frame?.imageCom && (
        <circle
          className="video-com-point"
          cx={frame.imageCom.x * videoWidth}
          cy={frame.imageCom.y * videoHeight}
          r={Math.max(6, videoWidth * 0.008)}
        />
      )}
    </svg>
  );
}

function buildImageComTrailChunks(
  frames: BiomechanicsFrame[],
  throughRawTime: number,
  videoWidth: number,
  videoHeight: number,
): string[] {
  const chunks: BiomechanicsFrame[][] = [];
  let current: BiomechanicsFrame[] | undefined;
  for (const sample of frames) {
    const usable = Boolean(
      sample.imageCom && sample.valid && sample.poseSelected !== false &&
      sample.rawTime <= throughRawTime && !isTrajectoryFrameExcluded(sample),
    );
    if (!usable) {
      current = undefined;
      continue;
    }
    const previous = current?.[current.length - 1];
    const discontinuity = previous && (
      sample.rawTime - previous.rawTime > 0.25 ||
      Math.hypot(
        sample.imageCom!.x - previous.imageCom!.x,
        sample.imageCom!.y - previous.imageCom!.y,
      ) > 0.16
    );
    if (!current || discontinuity) {
      current = [sample];
      chunks.push(current);
    } else {
      current.push(sample);
    }
  }
  return chunks
    .filter((chunk) => chunk.length >= 2)
    .map((chunk) => chunk.map((sample) =>
      `${sample.imageCom!.x * videoWidth},${sample.imageCom!.y * videoHeight}`,
    ).join(" "));
}

function ReadinessItem({ ready, label, detail }: { ready: boolean; label: string; detail: string }) {
  return (
    <li className={ready ? "readiness-item ready" : "readiness-item"}>
      <span className="readiness-icon" aria-hidden="true">{ready ? "✓" : ""}</span>
      <span><strong>{label}</strong><small>{ready ? detail : `Needed: ${detail}`}</small></span>
    </li>
  );
}

function BiomechanicsResultView({
  result,
  calibration,
  currentTime,
  onJump,
  controlsBlocked,
  headingRef,
}: {
  result: BiomechanicsResult;
  calibration?: WallCalibration;
  currentTime: number;
  onJump: (time: number) => void;
  controlsBlocked: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const { metrics } = result;
  const calibrationConfidence = calibration?.confidence ?? "High";
  const usable = useMemo(() => chartMetricChunks(result.frames).flat(), [result]);
  const routeSplits = useMemo(() => analyzeRouteSplits(result, 15, calibrationConfidence), [result, calibrationConfidence]);
  const pace = useMemo(() => describeWallPace(result, calibration), [result, calibration]);
  const lead = useMemo(() => describeRunLead(pace, { split: routeSplits.confidence, calibration: calibrationConfidence }), [pace, routeSplits, calibrationConfidence]);
  const [hovered, setHovered] = useState<BiomechanicsFrame | null>(null);
  const cursor = hovered ?? nearestFrame(usable, currentTime, 0.6 / result.settings.sampleFps);
  const rough = lead.tone === "rough";

  if (usable.length < 2) {
    const selectedFrames = metrics.selectedFrames ?? metrics.detectedFrames;
    return (
      <section className="biomechanics-results" aria-labelledby="biomechanics-results-heading">
        <h3 id="biomechanics-results-heading" ref={headingRef} tabIndex={-1} className="i-lead">No path to chart from this clip.</h3>
        <p className="result-summary">{metrics.detectedFrames === 0
          ? "Nobody was found in the selected lane."
          : selectedFrames === 0
            ? "People were visible, but none could be safely matched to the climber."
            : "The climber was found, but too little of the body was visible to place it on the wall."}</p>
        <p className="chart-empty-state">{selectedFrames === 0
          ? "Check the lane and Start Body Zone, then run the analysis again."
          : "Try the 20% distant-wall setting below, or film from a clearer angle."}</p>
        <FrameTable result={result} onJump={onJump} controlsBlocked={controlsBlocked} />
      </section>
    );
  }

  const speed = (value: number | undefined) => Number.isFinite(value) ? `${rough ? "≈" : ""}${value!.toFixed(1)} m/s` : "Not available";
  const height = cursor?.smoothedWallCom?.yMeters;
  return (
    <section className="biomechanics-results" aria-labelledby="biomechanics-results-heading">
      <header className={`run-lead ${lead.tone}`}>
        <div>
          <h3 id="biomechanics-results-heading" ref={headingRef} tabIndex={-1} className="i-lead">{lead.title}</h3>
          <p className="result-summary">{lead.detail}</p>
          {lead.rawTime !== undefined && <button className="primary" disabled={controlsBlocked} onClick={() => onJump(lead.rawTime!)}>Watch that stretch</button>}
        </div>
        <dl className="biomechanics-metrics">
          {Number.isFinite(metrics.peakSpeedMps) ? <ResultMetric label="Top speed" value={speed(metrics.peakSpeedMps)} />
            : pace.fastest && <ResultMetric label={`Fastest ${bandLabel(pace.bandMeters)}`} value={speed(pace.fastest.paceMps)} />}
          <ResultMetric label="Average speed" value={speed(metrics.averageSpeedMps)} />
          <ResultMetric label="Highest point tracked" value={pace.topMeters === undefined ? "Not available" : `${rough ? "≈" : ""}${pace.topMeters.toFixed(1)} m`} />
          <ResultMetric label="Run tracked" value={formatPercent(metrics.validCoverage)} />
        </dl>
      </header>

      <div className="biomechanics-visual-grid">
        <div className="run-wall">
          <WallPaceChart result={result} pace={pace} rough={rough} cursor={cursor} onHover={setHovered} onSeek={onJump} disabled={controlsBlocked} />
          {!rough && pace.stalls.length > 0 && <section className="run-pauses" aria-labelledby="run-pauses-heading">
            <h4 id="run-pauses-heading">Where you stopped gaining height</h4>
            <ul>{[...pace.stalls].sort((a, b) => a.startRawTime - b.startRawTime).map(stall => <li key={stall.startRawTime}>
              <span><strong>About {stall.seconds.toFixed(1)} s</strong> at {stall.heightMeters.toFixed(1)} m, level with hold {holdLevel(stall.heightMeters, pace.holds)}</span>
              <button disabled={controlsBlocked} aria-label={`Watch the pause at ${stall.heightMeters.toFixed(1)} metres`} onClick={() => onJump(stall.startRawTime)}>Watch</button>
            </li>)}</ul>
            <p className="i-note">Check these on the video. Tracking jitter can look like a pause.</p>
          </section>}
        </div>
        <div className="run-side">
          <dl className="run-readout">
            <div><dt>Time</dt><dd>{(cursor ? Math.max(0, cursor.climbTime) : clamp(currentTime - result.startRawTime, 0, result.endRawTime - result.startRawTime)).toFixed(1)} s</dd></div>
            <div><dt>Height</dt><dd>{height === undefined ? "–" : `${rough ? "≈" : ""}${height.toFixed(1)} m`}</dd></div>
            <div><dt>Speed</dt><dd>{cursor?.speedMps === undefined ? "–" : speed(cursor.speedMps)}</dd></div>
            <div><dt>Level with</dt><dd>{height === undefined ? "–" : `Hold ${holdLevel(height, pace.holds)}`}</dd></div>
          </dl>
          <SpeedTimeChart result={result} pace={pace} splits={routeSplits} rough={rough} currentTime={currentTime} cursor={cursor}
            onHover={setHovered} onSeek={onJump} disabled={controlsBlocked} />
          <RouteSplitsPanel analysis={routeSplits} duration={result.endRawTime - result.startRawTime} onJump={onJump} controlsBlocked={controlsBlocked} />
        </div>
      </div>

      <div className="run-folds">
      <details className="i-fold run-data">
        <summary>The numbers behind the charts</summary>
        <div className="i-fold-body">
          <PaceTable pace={pace} rough={rough} />
          <dl className="run-coverage">
            <ResultMetric label="Climber found" value={formatPercent(metrics.detectionCoverage ?? metrics.trackingCoverage)} />
            <ResultMetric label="Climber followed" value={formatPercent(metrics.trackingCoverage)} />
            <ResultMetric label="Body visible" value={formatPercent(metrics.meanMassCoverage)} />
            <ResultMetric label="Path length" value={formatMetric(metrics.pathLengthMeters, "m")} />
            <ResultMetric label="Path efficiency" value={formatPercent(metrics.pathEfficiency)} />
            <ResultMetric label="Tracking quality" value={metrics.quality} />
          </dl>
          {result.warnings.length > 0 && <div className="biomechanics-warnings">
            <h4>Limits of this tracking</h4>
            <ul>{result.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
          </div>}
        </div>
      </details>
      <FrameTable result={result} onJump={onJump} controlsBlocked={controlsBlocked} />
      </div>
    </section>
  );
}

function PaceTable({ pace, rough }: { pace: WallPace; rough: boolean }) {
  const approx = rough ? "≈" : "";
  return <div className="i-scroll" tabIndex={0} role="region" aria-label="Speed by height table">
    <table>
      <caption>Speed by height. The standing start is left out.</caption>
      <thead><tr><th scope="col">Height</th><th scope="col">Speed</th><th scope="col">Time there</th><th scope="col">Tracking</th></tr></thead>
      <tbody>{[...pace.bands].reverse().map(band => <tr key={band.fromMeters}>
        <th scope="row">{formatMeters(band.fromMeters)} to {formatMeters(band.toMeters)} m</th>
        <td>{band.paceMps === undefined ? "–" : `${approx}${band.paceMps.toFixed(1)} m/s`}</td>
        <td>{band.state === "measured" ? `${approx}${band.trackedSeconds.toFixed(1)} s` : "–"}</td>
        <td>{band.state === "below-start" ? "Below your start" : band.state === "above-finish" ? "Above your body at the finish" : band.state === "gap" ? "Not tracked" : band.state === "partial" ? `${Math.round(band.coverage * 100)}% of it` : "Tracked"}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

function FrameTable({ result, onJump, controlsBlocked }: { result: BiomechanicsResult; onJump: (time: number) => void; controlsBlocked: boolean }) {
  return <details className="i-fold">
    <summary>Every tracked frame<small>{result.frames.length}</small></summary>
    <div className="i-scroll biomechanics-table-wrap" tabIndex={0} role="region" aria-label="Frame by frame table">
      <table>
        <thead><tr>
          <th scope="col">Climb time</th><th scope="col">Video time</th><th scope="col">Across</th><th scope="col">Up</th>
          <th scope="col">Speed</th><th scope="col">Body visible</th><th scope="col">Status</th><th scope="col">Video</th>
        </tr></thead>
        <tbody>
          {result.frames.map((frame) => (
            <tr key={frame.rawTime}>
              <td>{frame.climbTime.toFixed(3)}s</td>
              <td>{frame.rawTime.toFixed(3)}s</td>
              <td>{frame.smoothedWallCom ? `${frame.smoothedWallCom.xMeters.toFixed(2)} m` : "–"}</td>
              <td>{frame.smoothedWallCom ? `${frame.smoothedWallCom.yMeters.toFixed(2)} m` : "–"}</td>
              <td>{frame.speedMps === undefined ? "–" : formatMetric(frame.speedMps, "m/s")}</td>
              <td>{formatPercent(frame.massCoverage)}</td>
              <td>{frame.valid ? frame.warning ?? "Tracked" : frame.warning ?? "Needs review"}</td>
              <td><button disabled={controlsBlocked} onClick={() => onJump(frame.rawTime)}>Jump</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </details>;
}

function ResultMetric({ label, value }: { label: string; value: string }) {
  return <div className="biomechanics-metric"><dt>{label}</dt><dd>{value}</dd></div>;
}

function RouteSplitsPanel({
  analysis,
  duration,
  onJump,
  controlsBlocked,
}: {
  analysis: RouteSplitAnalysis;
  duration: number;
  onJump: (time: number) => void;
  controlsBlocked: boolean;
}) {
  const reviewOnly = analysis.confidence === "Low" || analysis.confidence === "None";
  const approx = reviewOnly ? "≈" : "";
  const { halfway } = analysis;
  return (
    <section className="route-splits-panel" aria-labelledby="route-splits-heading">
      <h4 id="route-splits-heading">Where time went</h4>
      <ul className={reviewOnly ? "route-sections rough" : "route-sections"}>
        {[...analysis.sections].reverse().map(section => (
          <li key={section.id} className={section.id === analysis.slowestSectionId ? "slowest" : undefined}>
            <span className="route-section-name"><strong>{section.label}</strong><small>{section.rangeLabel}</small></span>
            {section.available && section.sectionTimeSeconds !== undefined ? <>
              <span className="route-section-bar" aria-hidden="true"><i style={{ width: `${clamp(section.sectionTimeSeconds / duration, 0, 1) * 100}%` }} /></span>
              <span className="route-section-time">{approx}{section.sectionTimeSeconds.toFixed(1)} s{section.id === analysis.slowestSectionId && <small>Longest</small>}</span>
              <button disabled={controlsBlocked} aria-label={`Watch the ${section.label.toLowerCase()}`} onClick={() => onJump(section.startRawTime!)}>Watch</button>
            </> : <span className="route-section-unavailable">{sectionGap(section.reason)}</span>}
          </li>
        ))}
        <li>
          <span className="route-section-name"><strong>Halfway</strong><small>7.5 m, not Hold 10</small></span>
          {halfway.available && halfway.climbTime !== undefined ? <>
            <span className="route-section-bar" aria-hidden="true" />
            <span className="route-section-time">at {approx}{halfway.climbTime.toFixed(1)} s</span>
            <button disabled={controlsBlocked} aria-label="Watch halfway" onClick={() => onJump(halfway.rawTime!)}>Watch</button>
          </> : <span className="route-section-unavailable">{sectionGap(halfway.reason)}</span>}
        </li>
      </ul>
      {reviewOnly && <p className="i-note">Too rough to rank these sections. Watch the video before comparing them.</p>}
      {!reviewOnly && analysis.evenPacing && <p className="i-note">All three thirds took about the same time.</p>}
    </section>
  );
}

function sectionGap(reason: string): string {
  if (reason.includes("untracked gap")) return "No time: you crossed the line in a tracking gap.";
  if (reason.includes("began above")) return "Tracking started above this line.";
  if (reason.includes("did not reach")) return "Tracking stopped before this height.";
  return "Not enough tracking here.";
}

function nearestFrame(frames: BiomechanicsFrame[], time: number, tolerance: number): BiomechanicsFrame | undefined {
  let nearest: BiomechanicsFrame | undefined;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const frame of frames) {
    const distance = Math.abs(frame.rawTime - time);
    if (distance < nearestDistance) {
      nearest = frame;
      nearestDistance = distance;
    }
  }
  return nearestDistance <= tolerance ? nearest : undefined;
}

function formatMetric(value: number | undefined, unit: string): string {
  return value === undefined || !Number.isFinite(value) ? "Not available" : `${value.toFixed(2)} ${unit}`;
}

function formatPercent(value: number | undefined): string {
  return value === undefined || !Number.isFinite(value) ? "Not available" : `${Math.round(value * 100)}%`;
}

function zonesEqual(left?: NormalizedZone, right?: NormalizedZone): boolean {
  if (!left || !right) {
    return left === right;
  }
  return left.id === right.id &&
    Math.abs(left.x1 - right.x1) < 1e-6 &&
    Math.abs(left.y1 - right.y1) < 1e-6 &&
    Math.abs(left.x2 - right.x2) < 1e-6 &&
    Math.abs(left.y2 - right.y2) < 1e-6;
}
