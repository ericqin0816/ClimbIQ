import PracticeWalkthrough from "./components/PracticeWalkthrough";
import { APP_BUILD, formatBuildIdentity, type AppBuildIdentity } from "./lib/buildIdentity";
import { createPracticeSession, practiceIdForLineage, practiceRecordings, type PracticeId } from "./lib/practiceRecordings";
import { resolveAppAssetUrl } from "./lib/appAssets";
import {
  INITIAL_TIMESTAMPS, marker, getTimestamp, isDatasetExport, datasetToSavedSession, mergeTimestampDefaults, videoMetadataMatches, timestampsFitVideo, normalizedZonesEqual, decodeSavedSession, sanitizeSavedSession, isSavedAnalysisSession, createSessionId, todayDateString
} from "./lib/sessionCodec";
import { ChangeEvent, CSSProperties, DragEvent, lazy, PointerEvent, Suspense, SyntheticEvent, useEffect, useMemo, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { useLibraryController } from "./lib/useLibraryController";
import { resolveAttemptLineageId } from "./lib/attemptIdentity";
import { savedBiomechanicsKey, savedSessionEditableKey } from "./lib/sessionSavedState";
import { hasComparableTiming } from "./lib/attemptComparison";
import { exportTextFile, exportResultMessage } from "./lib/exportFile";
import { MobileWorkflow, NextStepCard } from "./components/MobileWorkflow";
import { StartBodyRegionEditor } from "./components/StartBodyRegionEditor";
import RecordingGuide from "./components/RecordingGuide";
import HeroWall from "./components/replay/HeroWall";
import SavedAttemptsPanel from "./components/SavedAttemptsPanel";
import AnalysisActivity, { AnalysisWall, TrackingProgress } from "./components/AnalysisActivity";
import LanePicker from "./components/LanePicker";
import TimerDigits from "./components/TimerDigits";
import WallClockPicker from "./components/WallClockPicker";
import WallReadout from "./components/WallReadout";
import VideoAttachmentChoice from "./components/VideoAttachmentChoice";
import type { PreparedVideo } from "./lib/preparedVideo";
import { VideoSessionController } from "./lib/videoSessionController";
import { AnalysisRunController } from "./lib/analysisRunController";
import "./components/SessionWorkflow.css";
import TimestampReviewPanel from "./components/TimestampReviewPanel";
import { focusReviewOpener } from "./lib/reviewFocus";
import type { FinishReviewScan } from "./lib/finishReview";
import type { FinishPadRecovery } from "./lib/finishPadRecoveryScan";
import { readDecodedVideoFrameTime, sourceFrameStepTarget } from "./lib/decodedVideoFrame";
import { buildSplitMap, createSessionDataset } from "./lib/sessionExport";
import { createSessionReport } from "./lib/sessionReport";
import { useVideoFramePresentation } from "./lib/useVideoFramePresentation";
import { resolvePresentedFrameTime } from "./lib/videoFramePresentation";
import {
  resolveAutomaticPoseFinishBoundary,
  trimBiomechanicsResultAtFinish,
} from "./lib/biomechanicsFinish";
import { selectBiomechanicsResultCoveringRange } from "./lib/biomechanicsFreshness";
import {
  compactBiomechanicsSession,
  createDefaultBiomechanicsSession,
  sanitizeBiomechanicsSession,
} from "./lib/biomechanicsSession";
import { assessCameraStability, assessSceneContinuity } from "./lib/cameraStability";
import { assessStartLightArtifacts } from "./lib/startArtifactAudit";
import { detectFirstMovement } from "./lib/detectFirstMovement";
import { detectFinishSignal } from "./lib/detectFinishSignal";
import { calculateHold10PhaseSplits } from "./lib/hold10Splits";
import { detectAutomaticStartLight, type GreenBlueLaneCandidate } from "./lib/detectAutomaticStartLight";
import { detectAudioStartSignal, type AudioStartResult } from "./lib/detectAudioStartSignal";
import { detectMotionBasedStartEstimate } from "./lib/detectMotionBasedStartEstimate";
import { detectStartSignal } from "./lib/detectStartSignal";
import { detectHoldContact } from "./lib/holdContact";
import { resolveOfficialFinishRawTime } from "./lib/officialTime";
import { canAutomaticallyAcceptMovement } from "./lib/movementAcceptance";
import { sanitizeStartLightCalibration, sanitizeVideoMetadata, sanitizeZoneMap } from "./lib/sessionEvidenceIntegrity";
import { estimateHold10HeightPassage } from "./lib/hold10HeightEstimate";
import type { Hold10SecondPassResult } from "./lib/hold10SecondPass";
import type { Hold10TargetResolution } from "./lib/holdTarget";
import { resolveHold10Target } from "./lib/holdTarget";
import { analyzePoseVideo, PoseAnalysisCancelledError } from "./lib/poseAnalysis";
import type { SeenClock } from "./lib/wallClock/analyzeWallClock";
import { chooseLaneClock, laneClockDetection, OWN_TIMES_DISAGREE, type LaneChoice, type LaneClockDecision } from "./lib/laneClock/chooseLaneClock";
import type { LaneClock } from "./lib/laneClock/types";
import { analyzeRouteSplits } from "./lib/routeSplits";
import { DEFAULT_ANALYSIS_SESSION_SETTINGS, resolveStartSearchWindow, sanitizeAnalysisSessionSettings } from "./lib/analysisSettings";
import {
  alignStandardSpeedRouteWithFallback,
  describeProjectedHolds,
  type RouteAlignmentResult,
} from "./lib/routeAlignment";
import { fuseStartEvidence, requireContinuousStartScene, type FusedStartDecision, type StartEvidence } from "./lib/startSignalFusion";
import { associateStartLanes, startLaneId, type AnalysisLaneCandidate, type StartLaneEvidence } from "./lib/startLaneEvidence";
import { assessFinishLaneIdentity, clearAutomaticLaneBiomechanics, clearAutomaticLaneDependentMarkers, finishLaneEvidenceAfterScan, FINISH_LANE_SELECTION_REQUIRED } from "./lib/finishLaneIdentity";
import { canContinueSuggestedLaneRun, clearAthleteDependentMarkers, hasFreshLaneRunContext, laneRunContextKey } from "./lib/athleteLaneContext";
import { assessAutomaticStartBodyAudit } from "./lib/startBodyAudit";
import { AUTOMATIC_BODY_ZONE_LABEL, deriveAutomaticStartBodyZone, resolveAnalysisBodyZone } from "./lib/startRegion";
import { applyTimestampAcceptance, clearMarkerTimestamp, isUserMarker, restoreUserMarkers, sanitizeTimestampSequence } from "./lib/timestampIntegrity";
import { finishPrecisionNote, timingConfidence } from "./lib/timingEvidence";
import { captureFrame, captureVideoPixels, clamp, hasUsableVideoMetadata, roundTime, sampleFrameAt, sampleZoneOpponentColor, seekTo, seekToFrameObservation } from "./lib/videoFrameSampler";
import { getVideoUiState } from "./lib/videoUiState";
import {
  createSessionLibraryBackup,
  isSessionLibraryBackup,
  mergeSessionLibraries,
  preserveKnownAttemptLineage,
} from "./lib/sessionLibrary";
import { resolveNewVideoSessionName, validateVideoFile } from "./lib/videoFileSelection";
import { inferAutomaticWallCalibration, validateWallCalibration } from "./lib/wallCalibration";
import type {
  Confidence,
  BiomechanicsSession,
  BiomechanicsResult,
  WallCalibration,
  DetectionCandidate,
  DetectionDebugReport,
  FirstMovementDetectionResult,
  FrameSamplingDebug,
  FirstMovementDefinition,
  NormalizedZone,
  RGB,
  SavedAnalysisSession,
  Sensitivity,
  StartDetectionProfile,
  StartLightCalibration,
  StartSignalDetectionResult,
  TimestampMarker,
  TimestampSource,
  VideoMetadata,
  ZoneId,
} from "./types";

const ZONES: Array<{ id: ZoneId; label: string; tone: string }> = [
  { id: "startLight", label: "Start Light Zone", tone: "#7dd3fc" },
  { id: "startBody", label: "Start Body Zone", tone: "#f0abfc" },
  { id: "hold10", label: "Hold 10 Zone", tone: "#facc15" },
];


const APP_VERSION = APP_BUILD.appVersion;
const NATIVE_APP = Capacitor.isNativePlatform();
const ClimbReplay = lazy(() => import("./components/replay/ClimbReplay"));
const AttemptComparisonPanel = lazy(() => import("./components/AttemptComparisonPanel"));
const CoachingReviewPanel = lazy(() => import("./components/CoachingReviewPanel"));
const FinishReviewPanel = lazy(() => import("./components/FinishReviewPanel"));
const AudioStartReviewPanel = lazy(() => import("./components/AudioStartReviewPanel"));
const Hold10SecondPassPanel = lazy(() => import("./components/Hold10SecondPassPanel"));
const BiomechanicsPanel = lazy(async () => {
  const module = await import("./components/BiomechanicsPanel");
  return { default: module.BiomechanicsPanel };
});
const PoseVideoOverlay = lazy(async () => {
  const module = await import("./components/BiomechanicsPanel");
  return { default: module.PoseVideoOverlay };
});
const DETECTOR_DERIVED_START_SOURCES = new Set<TimestampSource>([
  "Start light detection",
  "Fused start detection",
  "Motion-based estimate",
]);
const MOVEMENT_MARKER_IDS: TimestampMarker["id"][] = ["firstMovement", "committedLaunch"];

type ZoneDisplayMode = "fit" | "scroll";
type AnalysisScope = "full" | "timing-only";

interface PointerDebugInfo {
  rawX: number;
  rawY: number;
  normalizedX: number | null;
  normalizedY: number | null;
  insideImage: boolean;
  scrollTop: number;
  scrollLeft: number;
}

interface CandidatePreviewFrames {
  before?: string;
  exact?: string;
  after?: string;
  error?: string;
}

interface DiscoveredStartLane {
  zone: NormalizedZone;
  calibration: StartLightCalibration;
  label: string;
}

interface FusedStartEvidenceOutcome {
  decision: FusedStartDecision;
  automaticStart: StartSignalDetectionResult | null;
  audioReason: string;
  analysisBodyZone?: NormalizedZone;
  analysisLightZone?: NormalizedZone;
  analysisLightCalibration?: StartLightCalibration;
  analysisLaneCandidates?: AnalysisLaneCandidate[];
  discoveredStartLane?: DiscoveredStartLane;
  laneEvidenceRunKey: string | null;
}

interface EstimatedClimbStart { detection: StartSignalDetectionResult; climber?: NormalizedZone }

interface PendingAutomaticAnalysisContext {
  analysisScope?: AnalysisScope;
  analysisBodyZone?: NormalizedZone;
  analysisLightZone?: NormalizedZone;
  analysisLightCalibration?: StartLightCalibration;
  analysisLaneCandidates?: AnalysisLaneCandidate[];
  discoveredStartLane?: DiscoveredStartLane;
  laneEvidenceRunKey?: string | null;
}

interface AutomaticFinishOutcome {
  rawTime: number;
  zone?: NormalizedZone;
  calibration: StartLightCalibration;
  confidence: Confidence;
  accepted: boolean;
}

interface AutomaticFinishIdentityBlocked {
  identityBlocked: true;
  reason: string;
}

interface PendingVideoAttachment {
  prepared: PreparedVideo;
  lineageId: string;
  sessionName: string;
  knownLineages: string[];
}

interface TimestampReviewTarget {
  kind?: "start" | "finish";
  label: string;
  instruction?: string;
  navigationOnly?: boolean;
  suggestedRawTime: number;
  confidence?: Confidence;
  acceptLabel: string;
  onAccept: (rawTime: number, frameTimeNote?: string, observationIntervalSeconds?: number) => void | boolean;
  secondPassBasis?: Hold10SecondPassResult;
}

function App() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const zoneFrameWrapRef = useRef<HTMLDivElement | null>(null);
  const zoneStageRef = useRef<HTMLDivElement | null>(null);
  const previousObjectUrl = useRef<string | null>(null);
  const videoFileRef = useRef<File | null>(null);
  const [videoSession] = useState(() => new VideoSessionController());
  const pendingVideoAttachmentRef = useRef<PendingVideoAttachment | null>(null);
  const recordingLineagesRef = useRef(new Set<string>());
  const obsidianDirectoryHandle = useRef<any>(null);
  const [analysisRuns] = useState(() => new AnalysisRunController());
  const pendingSessionVideoMetadataRef = useRef<VideoMetadata | null>(null);
  const pendingVideoFileNameRef = useRef<string | null>(null);

  const pendingAutomaticContextRef = useRef<PendingAutomaticAnalysisContext | null>(null);
  const automaticLaneCandidatesRef = useRef<AnalysisLaneCandidate[]>([]);
  const automaticLaneRunContextRef = useRef<string | null>(null);
  const videoDragDepthRef = useRef(0);
  const analysisContextRef = useRef(0);
  const importPendingRef = useRef(false);
  const [importPending, setImportPending] = useState(false);
  const reviewSeekRequestRef = useRef<number | null>(null);

  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [metadata, setMetadata] = useState<VideoMetadata | null>(null);
  const [videoLoadError, setVideoLoadError] = useState("");
  const [videoPreparationPending, setVideoPreparationPending] = useState(false);
  const [pendingVideoAttachment, setPendingVideoAttachment] = useState<PendingVideoAttachment | null>(null);
  const [videoDropActive, setVideoDropActive] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [reviewFrameReady, setReviewFrameReady] = useState(true);
  const [jumpInput, setJumpInput] = useState("");
  const [capturedFrame, setCapturedFrame] = useState<string | null>(null);
  const [capturedFrameRawTime, setCapturedFrameRawTime] = useState<number | null>(null);
  const [climberSetupRunning, setClimberSetupRunning] = useState(false);
  const [climberSetupStatus, setClimberSetupStatus] = useState("");
  const climberSetupAbortRef = useRef<AbortController | null>(null);
  const [selectedZoneId, setSelectedZoneId] = useState<ZoneId>("startLight");
  const [zoneDisplayMode, setZoneDisplayMode] = useState<ZoneDisplayMode>("fit");
  const [showImageBounds, setShowImageBounds] = useState(false);
  const [pointerDebug, setPointerDebug] = useState<PointerDebugInfo | null>(null);
  const [zones, setZones] = useState<Partial<Record<ZoneId, NormalizedZone>>>({});
  const [draftZone, setDraftZone] = useState<NormalizedZone | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);

  const [frameDebug, setFrameDebug] = useState<FrameSamplingDebug | null>(null);
  const [frameTestRunning, setFrameTestRunning] = useState(false);
  const [calibrationSampling, setCalibrationSampling] = useState(false);
  const [videoRestoreStatus, setVideoRestoreStatus] = useState("");

  const [startSearchStart, setStartSearchStart] = useState(0);
  const [startSearchEnd, setStartSearchEnd] = useState(12);
  // The default window only limits the older search. One the user set applies everywhere.
  const startWindowChosenRef = useRef(false);
  const [laneChoice, setLaneChoice] = useState<(LaneChoice & { frames: number }) | null>(null);
  const [wallClocks, setWallClocks] = useState<{ clocks: SeenClock[]; estimate?: EstimatedClimbStart } | null>(null);
  const [laneConcern, setLaneConcern] = useState<string | null>(null);
  const [startSensitivity, setStartSensitivity] = useState<Sensitivity>("medium");
  const [startLightVisibility, setStartLightVisibility] = useState<"clear" | "blocked">("clear");
  const [startDetectionProfile, setStartDetectionProfile] = useState<StartDetectionProfile>("auto");
  const [startLightCalibration, setStartLightCalibration] = useState<StartLightCalibration>({});
  const [calibrationStatus, setCalibrationStatus] = useState("");
  const [reactionTimeOffset, setReactionTimeOffset] = useState(0.2);
  const [startSignalOffset, setStartSignalOffset] = useState(0);
  const [startResult, setStartResult] = useState<StartSignalDetectionResult | null>(null);
  const [suggestedStartRawTime, setSuggestedStartRawTime] = useState<number | null>(null);
  const [startReviewNeeded, setStartReviewNeeded] = useState(false);
  const [startRunning, setStartRunning] = useState(false);

  const [movementSensitivity, setMovementSensitivity] = useState<Sensitivity>("medium");
  const [firstMovementDefinition, setFirstMovementDefinition] = useState<FirstMovementDefinition>("earliest");
  const [committedLaunchMinDelay, setCommittedLaunchMinDelay] = useState(0.1);
  const [firstMovementOffset, setFirstMovementOffset] = useState(0);
  const [movementResult, setMovementResult] = useState<FirstMovementDetectionResult | null>(null);
  const [movementRunning, setMovementRunning] = useState(false);
  const [movementPreviewFrames, setMovementPreviewFrames] = useState<Record<string, CandidatePreviewFrames>>({});
  const [movementPreviewRunning, setMovementPreviewRunning] = useState(false);
  const [reviewToolsOpen, setReviewToolsOpen] = useState(false);
  const previewedMovementRef = useRef<FirstMovementDetectionResult | null>(null);

  const [officialTotalTime, setOfficialTotalTime] = useState("");
  const [finishResult, setFinishResult] = useState<StartSignalDetectionResult | null>(null);
  const [finishRunning, setFinishRunning] = useState(false);
  const [finishStatus, setFinishStatus] = useState("");
  const [timestamps, setTimestamps] = useState<TimestampMarker[]>(INITIAL_TIMESTAMPS);
  const [timestampStatus, setTimestampStatus] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [sessionName, setSessionName] = useState("Untitled climb analysis");
  const [climberName, setClimberName] = useState("");
  const [attemptDate, setAttemptDate] = useState(todayDateString());
  const [attemptLocation, setAttemptLocation] = useState("");
  const [attemptType, setAttemptType] = useState("Training");
  const [sessionNotes, setSessionNotes] = useState("");
  const { sessions: savedSessions, ready: libraryReady, busy: librarySaving, error: libraryError,
    conflicted: libraryConflict, notice: libraryNotice, updateSessions, reload: reloadLibrary } = useLibraryController(decodeSavedSession);
  const [exportBusy, setExportBusy] = useState(false);
  const exportingRef = useRef(false);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [draftSessionId, setDraftSessionId] = useState(createSessionId);
  // The attempt stays the same when a saved annotation is copied or detached
  // after a storage conflict. Its next saved record can have a different id.
  const [attemptLineageId, setAttemptLineageId] = useState<string | null>(null);
  const [practiceRevealContext, setPracticeRevealContext] = useState<number | null>(null);
  const [analysisBuild, setAnalysisBuild] = useState<AppBuildIdentity | undefined>();
  const [sessionStatus, setSessionStatus] = useState("");
  const [libraryStatus, setLibraryStatus] = useState("");
  const [recentlyDeletedSession, setRecentlyDeletedSession] = useState<SavedAnalysisSession | null>(null);
  const [exportStatus, setExportStatus] = useState("");
  const [obsidianFolderName, setObsidianFolderName] = useState("");
  const [biomechanics, setBiomechanics] = useState<BiomechanicsSession>(createDefaultBiomechanicsSession());
  // Pose state is replaced, never mutated after publication. Editing a name or
  // notes must not re-sanitize/recompute this unchanged persistence snapshot.
  const compactedBiomechanics = useMemo(() => compactBiomechanicsSession(biomechanics), [biomechanics]);
  const [biomechanicsRunning, setBiomechanicsRunning] = useState(false);
  const [autoAnalysisRunning, setAutoAnalysisRunning] = useState(false);
  const [analysisScope, setAnalysisScope] = useState<AnalysisScope>("full");
  const [activeAnalysisScope, setActiveAnalysisScope] = useState<AnalysisScope>("full");
  const [autoAnalysisStatus, setAutoAnalysisStatus] = useState("");
  const [startEvidenceStatus, setStartEvidenceStatus] = useState("");
  const [timestampReview, setTimestampReview] = useState<TimestampReviewTarget | null>(null);
  const [reviewAcceptanceRejected, setReviewAcceptanceRejected] = useState(false);
  const [routeAlignment, setRouteAlignment] = useState<RouteAlignmentResult | null>(null);
  const [hold10SecondPass, setHold10SecondPass] = useState<{
    sourceResult: BiomechanicsResult; calibration: WallCalibration; targetKey: string; result: Hold10SecondPassResult;
  } | null>(null);
  const [secondPassRunning, setSecondPassRunning] = useState(false);
  const [secondPassStatus, setSecondPassStatus] = useState("");
  const secondPassAbortRef = useRef<AbortController | null>(null);
  const [finishReviewRunning, setFinishReviewRunning] = useState(false);
  const [finishReviewProgress, setFinishReviewProgress] = useState("");
  const finishReviewAbortRef = useRef<AbortController | null>(null);
  const [automaticFinishReview, setAutomaticFinishReview] = useState<{
    source: string; start: number; recovery: FinishPadRecovery;
  } | null>(null);

  useEffect(() => {
    if (!NATIVE_APP) return;
    let disposed = false;
    let removeListener: (() => Promise<void>) | undefined;
    void import("@capacitor/app").then(async ({ App: NativeApp }) => {
      if (disposed) return;
      const listener = await NativeApp.addListener("appStateChange", ({ isActive }) => {
        if (isActive) return;
        analysisRuns.automatic?.abort();
        secondPassAbortRef.current?.abort();
        finishReviewAbortRef.current?.abort();
        cancelClimberSetup();
        videoSession.cancelPreparation();
        setVideoPreparationPending(false);
      });
      if (disposed) await listener.remove();
      else removeListener = () => listener.remove();
    }).catch(() => { /* Foreground-only analysis remains available if the bridge is unavailable. */ });
    return () => { disposed = true; void removeListener?.(); };
  }, []);

  useEffect(() => {
    return () => {
      analysisRuns.automatic?.abort();
      secondPassAbortRef.current?.abort();
      finishReviewAbortRef.current?.abort();
      climberSetupAbortRef.current?.abort();
      climberSetupAbortRef.current = null;
      videoSession.cancelPreparation();
        pendingVideoAttachmentRef.current?.prepared.dispose();
      pendingVideoAttachmentRef.current = null;
      if (reviewSeekRequestRef.current !== null) window.cancelAnimationFrame(reviewSeekRequestRef.current);
      if (previousObjectUrl.current) {
        URL.revokeObjectURL(previousObjectUrl.current);
        previousObjectUrl.current = null;
      }
    };
  }, []);

  useEffect(() => {
    setBiomechanics((current) => {
      if (!current.result || normalizedZonesEqual(current.result.identityZone, zones.startBody)) {
        return current;
      }
      return { ...current, result: undefined };
    });
  }, [zones.startBody]);

  useEffect(() => {
    const video = videoRef.current;
    const candidates = movementResult?.candidates ?? [];
    if (!video || !metadata?.metadataLoaded || candidates.length === 0) {
      setMovementPreviewFrames({});
      setMovementPreviewRunning(false);
      return;
    }

    // Eighteen seeks can hold a large video for many seconds, so they wait until
    // the review tools that show them are open and nothing else needs the player.
    if (!reviewToolsOpen || autoAnalysisRunning || previewedMovementRef.current === movementResult) return;

    let cancelled = false;
    setMovementPreviewFrames({});
    setMovementPreviewRunning(true);

    runWithVideoRestore(
      video,
      async () => {
        const previews: Record<string, CandidatePreviewFrames> = {};
        for (const candidate of candidates.slice(0, 6)) {
          if (cancelled) {
            return;
          }
          previews[movementCandidateKey(candidate)] = await captureCandidatePreviewFrames(video, candidate.rawTime);
          if (!cancelled) {
            setMovementPreviewFrames({ ...previews });
          }
        }
        if (!cancelled) previewedMovementRef.current = movementResult;
      },
      "Movement candidate previews ready. Video restored to previous position.",
    )
      .catch((error) => {
        if (!cancelled) {
          setVideoRestoreStatus(error instanceof Error ? `Preview frames failed: ${error.message}` : "Preview frames failed.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setMovementPreviewRunning(false);
        }
      });

    return () => {
      cancelled = true;
      setMovementPreviewRunning(false);
    };
  }, [autoAnalysisRunning, metadata?.metadataLoaded, movementResult, reviewToolsOpen]);

  const startSignalRaw = useMemo(() => {
    return getTimestamp(timestamps, "startSignal").rawTime;
  }, [timestamps]);

  const finishSuggestion = useMemo(() => {
    const official = Number(officialTotalTime);
    if (startSignalRaw === null || !Number.isFinite(official) || official <= 0) {
      return null;
    }
    const rawTime = metadata?.duration === undefined ? undefined : resolveOfficialFinishRawTime({
      startRawTime: startSignalRaw,
      videoDuration: metadata.duration,
      officialTotalSeconds: official,
    });
    if (rawTime === undefined) {
      return null;
    }
    return {
      rawTime: roundTime(rawTime),
      climbTime: roundTime(official),
    };
  }, [metadata?.duration, officialTotalTime, startSignalRaw]);
  const officialTimeError = useMemo(() => {
    if (!officialTotalTime.trim()) return "";
    const official = Number(officialTotalTime);
    if (!Number.isFinite(official) || official <= 0) {
      return "Official total time must be a positive number.";
    }
    if (startSignalRaw !== null && metadata?.duration && startSignalRaw + official > metadata.duration + 0.001) {
      return `Official total extends past the ${metadata.duration.toFixed(3)}s video. Check the value or load the complete attempt.`;
    }
    return "";
  }, [metadata?.duration, officialTotalTime, startSignalRaw]);

  const acceptedFinishRawTime = useMemo(
    () => getTimestamp(timestamps, "finishPad").rawTime,
    [timestamps],
  );
  useEffect(() => {
    setAutomaticFinishReview(null);
  }, [videoUrl, startSignalRaw]);
  const detectedFinishRawTime = finishResult?.detected && finishResult.rawTime !== undefined &&
      startSignalRaw !== null && finishResult.rawTime > startSignalRaw
    ? finishResult.rawTime
    : null;
  // Official timing is authoritative when supplied. Otherwise a verified but
  // still-unaccepted light result can safely bound pose analysis and prevent
  // a full-video descent trace while the user reviews the exact frame.
  const analysisFinishFallbackRawTime = finishSuggestion?.rawTime ?? detectedFinishRawTime;
  const freshBiomechanicsResult = useMemo(
    () => selectBiomechanicsResultCoveringRange(biomechanics.result, {
      startRawTime: startSignalRaw,
      endRawTime: acceptedFinishRawTime ?? analysisFinishFallbackRawTime,
      identityZone: zones.startBody,
    }),
    [acceptedFinishRawTime, analysisFinishFallbackRawTime, biomechanics.result, startSignalRaw, zones.startBody],
  );
  const finishTrimmedBiomechanics = useMemo(
    () => freshBiomechanicsResult && biomechanics.calibration
      ? trimBiomechanicsResultAtFinish(freshBiomechanicsResult, biomechanics.calibration, {
          acceptedFinishRawTime: acceptedFinishRawTime ?? analysisFinishFallbackRawTime,
        })
      : null,
    [acceptedFinishRawTime, analysisFinishFallbackRawTime, biomechanics.calibration, freshBiomechanicsResult],
  );
  const effectiveBiomechanicsResult = finishTrimmedBiomechanics?.result ?? freshBiomechanicsResult;

  const splitRows = useMemo(() => {
    const start = getTimestamp(timestamps, "startSignal").rawTime;
    const firstMovement = getTimestamp(timestamps, "firstMovement").rawTime;
    const committedLaunch = getTimestamp(timestamps, "committedLaunch").rawTime;
    const firstHold = getTimestamp(timestamps, "firstHold").rawTime;
    const hold10 = getTimestamp(timestamps, "hold10").rawTime;
    const finish = getTimestamp(timestamps, "finishPad").rawTime;

    return [
      { label: "Reaction Time", value: diff(firstMovement, start) },
      { label: "Launch Delay", value: diff(committedLaunch, start) },
      { label: "Preload Gap", value: diff(committedLaunch, firstMovement) },
      { label: "Start to First Hold", value: diff(firstHold, start) },
      { label: "Movement to First Hold", value: diff(firstHold, firstMovement) },
      { label: "Start to Hold 10", value: diff(hold10, start) },
      { label: "First Hold to Hold 10", value: diff(hold10, firstHold) },
      { label: "Hold 10 to Finish", value: diff(finish, hold10) },
      { label: "Movement Time", value: diff(finish, firstMovement) },
      { label: "Launch-to-Finish Time", value: diff(finish, committedLaunch) },
      { label: "Calculated Total Time", value: diff(finish, start) },
    ];
  }, [timestamps]);
  const displayedStartSearchWindow = metadata?.metadataLoaded
    ? resolveStartSearchWindow({ startSearchStart, startSearchEnd }, metadata.duration)
    : null;

  const routeSplitAnalysis = useMemo(
    () => effectiveBiomechanicsResult
      ? analyzeRouteSplits(effectiveBiomechanicsResult, 15, biomechanics.calibration?.confidence ?? "High")
      : null,
    [biomechanics.calibration?.confidence, effectiveBiomechanicsResult],
  );

  const hold10Target = useMemo(
    () => resolveHold10Target({
      manualZone: zones.hold10,
      calibration: biomechanics.calibration,
      visualAlignment: routeAlignment,
    }),
    [biomechanics.calibration, routeAlignment, zones.hold10],
  );
  const hold10ImageOverride = hold10Target.source === "manual-zone"
    ? hold10Target.imagePoint
    : undefined;
  // The digitized template is only a registration prior. It is too compressed
  // to time a real hand contact without visual alignment or a manual zone.
  const hold10WallTarget = hold10Target.source === "standard-template"
    ? null
    : hold10Target.wallTarget;

  const hold10Contact = useMemo(
    () => effectiveBiomechanicsResult && hold10WallTarget
      ? detectHoldContact(effectiveBiomechanicsResult, biomechanics.calibration, hold10WallTarget, { holdLabel: "Hold 10", observedRouteHolds: hold10Target.observedRouteHolds,
        allowApproximateEdgeProjection: hold10Target.allowApproximateEdgeProjection })
      : null,
    [biomechanics.calibration, effectiveBiomechanicsResult, hold10WallTarget, hold10Target.observedRouteHolds, hold10Target.allowApproximateEdgeProjection],
  );
  const hold10HeightEstimate = useMemo(
    () => effectiveBiomechanicsResult && !hold10Contact?.detected
      ? estimateHold10HeightPassage(effectiveBiomechanicsResult, biomechanics.calibration)
      : null,
    [biomechanics.calibration, effectiveBiomechanicsResult, hold10Contact?.detected],
  );

  const activeHold10SecondPass = hold10SecondPass && hold10SecondPass.sourceResult === effectiveBiomechanicsResult &&
    hold10SecondPass.calibration === biomechanics.calibration && hold10SecondPass.targetKey === JSON.stringify(hold10Target)
    ? hold10SecondPass.result : undefined;

  const startFinalRaw = startResult?.rawTime !== undefined ? Math.max(0, roundTime(startResult.rawTime + startSignalOffset)) : undefined;
  const movementFinalRaw = movementResult?.rawTime !== undefined ? Math.max(0, roundTime(movementResult.rawTime + firstMovementOffset)) : undefined;
  const movementFinalClimb =
    movementFinalRaw !== undefined && startSignalRaw !== null ? roundTime(movementFinalRaw - startSignalRaw) : movementResult?.climbTime;
  const calibrationReady = Boolean(
    startLightCalibration.beforeStartRGB &&
    startLightCalibration.afterStartRGB &&
    startLightCalibration.colorDelta !== undefined,
  );
  const hasCalibrationSamples = Boolean(
    startLightCalibration.beforeStartRGB ||
    startLightCalibration.afterStartRGB ||
    startLightCalibration.calibrationFrameBeforeTime !== undefined ||
    startLightCalibration.calibrationFrameAfterTime !== undefined,
  );
  const resolvedStartProfile: StartDetectionProfile =
    startDetectionProfile === "auto" && calibrationReady ? "calibrated" : startDetectionProfile;
  const isCalibrationWeak =
    startLightCalibration.colorDelta !== undefined && startLightCalibration.colorDelta < 18;
  const startDetectionMethodLabel =
    resolvedStartProfile === "motion"
      ? "Motion-based start estimate"
      : calibrationReady && ["calibrated", "blocked", "manual"].includes(resolvedStartProfile)
      ? "Calibrated light transition"
      : "Generic color-distance detection";
  const videoTaskRunning = calibrationSampling || frameTestRunning || startRunning || movementRunning || movementPreviewRunning || finishRunning || biomechanicsRunning || autoAnalysisRunning || secondPassRunning || finishReviewRunning || climberSetupRunning;
  const opposingFinishLanes = acceptedFinishRawTime === null && finishResult?.reason === FINISH_LANE_SELECTION_REQUIRED;
  const nextStepStatus = acceptedFinishRawTime !== null && finishResult?.reason === FINISH_LANE_SELECTION_REQUIRED
    ? "Your Finish time is set. Check the timing, then save this attempt."
    : climberSetupRunning || opposingFinishLanes ? climberSetupStatus || autoAnalysisStatus : autoAnalysisStatus;
  const videoReplacementBlocked = videoTaskRunning || librarySaving || importPending;
  const videoAnalysisRunning = videoReplacementBlocked || videoPreparationPending || pendingVideoAttachment !== null;
  const visibleTimestampReview = timestampReview && (!timestampReview.secondPassBasis || timestampReview.secondPassBasis === activeHold10SecondPass) ? timestampReview : null;
  const framePresentation = useVideoFramePresentation(videoRef, videoUrl,
    !videoAnalysisRunning && (Boolean(visibleTimestampReview) || typeof globalThis.VideoFrame === "function"));
  const decodedReviewTime = resolvePresentedFrameTime({ src: videoUrl ?? "", currentTime, seeking: !reviewFrameReady }, framePresentation);
  const nativeFrameStepsAvailable = decodedReviewTime !== undefined && framePresentation.status === "available" && framePresentation.durationSeconds !== undefined;

  const zoneStageStyle = useMemo((): CSSProperties => {
    const width = metadata?.videoWidth || 16;
    const height = metadata?.videoHeight || 9;
    const aspectRatio = `${width} / ${height}`;

    if (zoneDisplayMode === "scroll") {
      return {
        aspectRatio,
        width: `${width}px`,
        height: `${height}px`,
      };
    }

    return {
      aspectRatio,
      width: `min(100%, ${(width / height) * 68}vh)`,
    };
  }, [metadata?.videoHeight, metadata?.videoWidth, zoneDisplayMode]);

  function resetAnalysisForNewVideo(fileName: string) {
    analysisContextRef.current += 1;
    cancelPendingReviewSeek();
    pendingAutomaticContextRef.current = null;
    automaticLaneCandidatesRef.current = [];
    automaticLaneRunContextRef.current = null;
    setFrameDebug(null);
    setStartResult(null);
    setSuggestedStartRawTime(null);
    setStartReviewNeeded(false);
    setMovementResult(null);
    setFinishResult(null);
    setFinishStatus("");
    setTimestampStatus("");
    setMovementPreviewFrames({});
    setMovementPreviewRunning(false);
    setStartSearchStart(0);
    setStartSearchEnd(12);
    startWindowChosenRef.current = false;
    setLaneChoice(null);
    setWallClocks(null);
    setLaneConcern(null);
    setStartSignalOffset(0);
    setFirstMovementOffset(0);
    setStartLightVisibility("clear");
    setStartDetectionProfile("auto");
    setStartLightCalibration({});
    setCalibrationStatus("");
    setReactionTimeOffset(0.2);
    setMovementSensitivity("medium");
    setFirstMovementDefinition("earliest");
    setCommittedLaunchMinDelay(0.1);
    setOfficialTotalTime("");
    setCapturedFrame(null);
    setCapturedFrameRawTime(null);
    setClimberSetupStatus("");
    pendingAutomaticContextRef.current = null;
    setZones({});
    setBiomechanics(createDefaultBiomechanicsSession());
    setRouteAlignment(null);
    setBiomechanicsRunning(false);
    setStartEvidenceStatus("");
    setTimestampReview(null);
    setTimestamps(INITIAL_TIMESTAMPS);
    setAnalysisBuild(undefined);
    setActiveSessionId(null);
    const nextDraftId = createSessionId();
    setDraftSessionId(nextDraftId);
    setAttemptLineageId(nextDraftId);
    setSessionName(current => resolveNewVideoSessionName(current, metadata?.fileName, fileName));
    return nextDraftId;
  }

  function handleVideoUpload(event: ChangeEvent<HTMLInputElement>) {
    if (videoReplacementBlocked) {
      setSessionStatus("Wait for the active analysis to finish before replacing the video.");
      event.target.value = "";
      return;
    }
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    // Retain the File in app state/refs, then clear the native control so the
    // same clip can be selected again after a decode or metadata error.
    event.target.value = "";
    void selectVideoFile(file);
  }

  function handleVideoDragEnter(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    if (videoReplacementBlocked) return;
    videoDragDepthRef.current += 1;
    setVideoDropActive(true);
  }

  function handleVideoDragOver(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = videoReplacementBlocked ? "none" : "copy";
    }
  }

  function handleVideoDragLeave(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    videoDragDepthRef.current = Math.max(0, videoDragDepthRef.current - 1);
    if (videoDragDepthRef.current === 0) {
      setVideoDropActive(false);
    }
  }

  function handleVideoDrop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    videoDragDepthRef.current = 0;
    setVideoDropActive(false);
    if (videoReplacementBlocked) {
      setSessionStatus("Wait for the active analysis to finish before replacing the video.");
      return;
    }

    const files = [...event.dataTransfer.files];
    if (files.length !== 1) {
      setVideoLoadError(files.length > 1
        ? "Drop one video at a time so each analysis stays tied to the correct recording."
        : "No video file was found in that drop.");
      return;
    }
    void selectVideoFile(files[0]);
  }

  function clearVideoAttachment(dispose: boolean) {
    if (dispose) pendingVideoAttachmentRef.current?.prepared.dispose();
    pendingVideoAttachmentRef.current = null;
    setPendingVideoAttachment(null);
  }

  function cancelVideoPreparation() {
    videoSession.cancelPreparation();
    setVideoPreparationPending(false);
    setSessionStatus(`Opening cancelled.${metadata ? " Your current analysis is unchanged." : ""}`);
  }

  async function selectVideoFile(file: File) {
    videoSession.cancelPreparation();
    clearVideoAttachment(true);
    setVideoPreparationPending(false);
    const validationError = validateVideoFile(file);
    if (validationError) {
      setVideoLoadError(validationError);
      setSessionStatus(validationError);
      return;
    }

    setVideoLoadError("");
    const controller = videoSession.beginPreparation();
    setVideoPreparationPending(true);
    const context = analysisContextRef.current;
    // Neither the current decoder nor the accepted analysis changes until the
    // candidate has supplied a real decoded frame. A failed replacement is inert.
    try {
      const prepared = await videoSession.prepare(file, controller, () => context === analysisContextRef.current);
      const lineage = attemptLineageId ?? activeSessionId;
      const hasExistingAnalysis = activeSessionId !== null || timestamps.some(marker => marker.rawTime !== null) ||
        Boolean(biomechanics.result) || Object.keys(zones).length > 0;
      const compatibleSavedAttempt = lineage && hasExistingAnalysis && metadata &&
        videoMetadataMatches(prepared.metadata, metadata) && timestampsFitVideo(timestamps, prepared.metadata.duration);
      if (compatibleSavedAttempt && lineage) {
        const candidate = { prepared, lineageId: lineage, sessionName, knownLineages: [] };
        pendingVideoAttachmentRef.current = candidate;
        setPendingVideoAttachment(candidate);
      } else {
        adoptPreparedVideo(prepared, false);
      }
    } catch (error) {
      if (!videoSession.isCurrent(controller)) return;
      const message = error instanceof Error ? error.message : "This recording could not be opened.";
      setVideoLoadError(message);
      setSessionStatus(`${message}${metadata ? " Your current analysis is unchanged." : ""}`);
    } finally {
      if (videoSession.finishPreparation(controller)) {
        setVideoPreparationPending(false);
      }
    }
  }

  function adoptPreparedVideo(prepared: PreparedVideo, preserveAnalysis: boolean, knownLineages: string[] = []) {
    // Even a matching filename/lineage cannot rebind transient evidence to a
    // newly adopted native source. Failed/cancelled preparation never gets here.
    pendingAutomaticContextRef.current = null;
    automaticLaneCandidatesRef.current = [];
    automaticLaneRunContextRef.current = null;
    cancelPendingReviewSeek();
    closeTimestampReview();
    setAutomaticFinishReview(null);
    setHold10SecondPass(null);
    setSecondPassStatus("");
    if (previousObjectUrl.current && previousObjectUrl.current !== prepared.objectUrl) {
      URL.revokeObjectURL(previousObjectUrl.current);
    }
    pendingSessionVideoMetadataRef.current = { ...prepared.metadata };
    pendingVideoFileNameRef.current = prepared.file.name;
    videoFileRef.current = prepared.file;
    previousObjectUrl.current = prepared.objectUrl;
    recordingLineagesRef.current = new Set(knownLineages);
    setCurrentTime(0);
    setJumpInput("");
    setVideoUrl(prepared.objectUrl);
    // The on-screen player must become ready independently of the probe.
    setMetadata({ ...prepared.metadata, metadataLoaded: false });
    setVideoLoadError("");
    setCapturedFrame(null);
    setCapturedFrameRawTime(null);
    setClimberSetupStatus("");
    setFrameDebug(null);
    setStartResult(null);
    setSuggestedStartRawTime(null);
    setStartReviewNeeded(false);
    setMovementResult(null);
    setFinishResult(null);
    setFinishStatus("");
    setMovementPreviewFrames({});
    setMovementPreviewRunning(false);
    if (preserveAnalysis) {
      if (attemptLineageId) recordingLineagesRef.current.add(attemptLineageId);
      setSessionStatus(`Recording attached to "${sessionName}". Check the video against the saved timestamps before relying on them.`);
    } else {
      const lineage = resetAnalysisForNewVideo(prepared.file.name);
      recordingLineagesRef.current.add(lineage);
      setStartSearchEnd(Math.min(12, prepared.metadata.duration));
      setSessionStatus("");
    }
  }

  function resolveVideoAttachment(attach: boolean) {
    const candidate = pendingVideoAttachmentRef.current;
    if (!candidate || videoReplacementBlocked) return;
    if (attach && candidate.lineageId !== attemptLineageId) {
      clearVideoAttachment(true);
      setVideoLoadError("The open attempt changed. Choose its recording again.");
      return;
    }
    clearVideoAttachment(false);
    adoptPreparedVideo(candidate.prepared, attach, candidate.knownLineages);
  }

  async function openPractice(id: PracticeId) {
    if (videoAnalysisRunning) return;
    clearVideoAttachment(true);
    const ticket = videoSession.beginPreparation();
    const context = analysisContextRef.current;
    setVideoPreparationPending(true);
    setVideoLoadError("");
    try {
      const reference = practiceRecordings.find(item => item.id === id)!;
      const url = resolveAppAssetUrl("samples/" + reference.file, import.meta.env.BASE_URL, location.href);
      const response = await fetch(url, { signal: ticket.signal });
      if (!response.ok) throw new Error("The practice recording could not be loaded. Try again.");
      const file = new File([await response.blob()], reference.file, { type: "video/mp4" });
      const prepared = await videoSession.prepare(file, ticket, () => analysisContextRef.current === context);
      const session = createPracticeSession(id);
      adoptPreparedVideo(prepared, false);
      setDraftSessionId(session.id);
      setAttemptLineageId(session.attemptLineageId!);
      recordingLineagesRef.current = new Set([session.attemptLineageId!]);
      setSessionName(session.name);
      setClimberName(session.climberName);
      setAttemptLocation(session.location);
      setAttemptType(session.attemptType);
      setAttemptDate(session.date);
      setSessionNotes(session.notes);
      setTimestamps(session.timestamps);
      setPracticeRevealContext(analysisContextRef.current);
      setSessionStatus("Synthetic practice opened. Inspect the reference timing, review Hold 10, then save this attempt.");
    } catch (error) {
      if (videoSession.isCurrent(ticket)) setVideoLoadError(error instanceof Error ? error.message : "Could not open the practice recording.");
    } finally {
      if (videoSession.finishPreparation(ticket)) setVideoPreparationPending(false);
    }
  }

  function handleMetadataLoaded(event: SyntheticEvent<HTMLVideoElement>) {
    const video = event.currentTarget;
    if (video !== videoRef.current || video.src !== previousObjectUrl.current || video.currentSrc !== previousObjectUrl.current) {
      return;
    }
    if (video.error) return;
    if (!pendingSessionVideoMetadataRef.current && metadata?.metadataLoaded) return;
    if (!hasUsableVideoMetadata(video)) {
      const reason = "This file does not contain usable finite video metadata. Try converting it to an H.264 MP4.";
      setVideoLoadError(reason);
      setMetadata((current) => current ? { ...current, metadataLoaded: false } : null);
      setSessionStatus(reason);
      return;
    }

    const actualMetadata: VideoMetadata = {
      fileName: pendingVideoFileNameRef.current ?? metadata?.fileName ?? "Local video",
      duration: video.duration,
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
      metadataLoaded: true,
    };
    const expected = pendingSessionVideoMetadataRef.current;
    pendingSessionVideoMetadataRef.current = null;
    pendingVideoFileNameRef.current = null;
    if (expected && !videoMetadataMatches(actualMetadata, expected)) {
      setVideoLoadError("The player opened different recording details than expected. Choose the recording again.");
      return;
    }
    // Finite metadata does not mean the visible player has decoded a frame yet.
    // loadeddata/canplay will finish adoption without enabling early review.
    if (video.readyState < 2) return;
    setMetadata(actualMetadata);
  }

  function isCurrentVideoReady(video: HTMLVideoElement | null): video is HTMLVideoElement {
    return Boolean(video && video === videoRef.current && metadata?.metadataLoaded && !video.error &&
      video.currentSrc === previousObjectUrl.current && video.readyState >= 2 && hasUsableVideoMetadata(video));
  }

  async function stepVideo(delta: number) {
    const video = videoRef.current;
    if (!isCurrentVideoReady(video)) {
      return;
    }
    video.pause();
    video.currentTime = clamp(video.currentTime + delta, 0, Math.max(0, video.duration - 0.001));
    setCurrentTime(video.currentTime);
  }

  function jumpTo(time: number | null | undefined) {
    const video = videoRef.current;
    if (!isCurrentVideoReady(video) || time === null || time === undefined || !Number.isFinite(time)) {
      return;
    }
    video.currentTime = clamp(time, 0, Math.max(0, video.duration - 0.001));
    setCurrentTime(video.currentTime);
  }

  function reviewTimestamp(target: TimestampReviewTarget) {
    const video = videoRef.current;
    if (!isCurrentVideoReady(video)) {
      return;
    }
    video.pause();
    setReviewAcceptanceRejected(false);
    finishReviewAbortRef.current?.abort();
    cancelPendingReviewSeek();
    const source = video.src;
    setTimestampReview(target);
    setReviewFrameReady(false);
    reviewSeekRequestRef.current = window.requestAnimationFrame(() => {
      reviewSeekRequestRef.current = null;
      if (videoRef.current !== video || video.src !== source) return;
      document.getElementById("video-review")?.scrollIntoView({ behavior: "instant", block: "start" });
      video.currentTime = clamp(target.suggestedRawTime, 0, Math.max(0, video.duration - 0.001));
      setCurrentTime(video.currentTime);
      setReviewFrameReady(!video.seeking);
    });
  }

  function acceptReviewedTimestamp() {
    const video = videoRef.current;
    if (!visibleTimestampReview || !video || !video.paused || video.seeking || videoAnalysisRunning) return;
    const decodedTime = resolvePresentedFrameTime(video, framePresentation);
    const padNote = visibleTimestampReview.kind === "finish" && zones.finishPad
      ? ` Reviewed with user-marked finish-pad area ${JSON.stringify(zones.finishPad)}. Local appearance changes are navigation aids, not verified contact.` : "";
    const frameDurationNote = (decodedTime !== undefined && framePresentation.status === "available" && framePresentation.durationSeconds !== undefined
      ? ` Source frame duration ${framePresentation.durationSeconds.toFixed(6)}s; not an event-error bound.` : "") + padNote;
    const accepted = visibleTimestampReview.onAccept(decodedTime ?? video.currentTime, decodedTime !== undefined
      ? `Used browser presented-frame timestamp ${decodedTime.toFixed(6)}s (cursor ${video.currentTime.toFixed(6)}s).${frameDurationNote}`
      : `Frame timestamp unavailable; used paused cursor ${video.currentTime.toFixed(6)}s.${padNote}`,
      decodedTime !== undefined && framePresentation.status === "available" ? framePresentation.durationSeconds : undefined);
    if (accepted === false) {
      setReviewAcceptanceRejected(true);
      return;
    }
    closeTimestampReview();
  }

  function cancelPendingReviewSeek() {
    if (reviewSeekRequestRef.current !== null) window.cancelAnimationFrame(reviewSeekRequestRef.current);
    reviewSeekRequestRef.current = null;
  }

  function stepSourceFrame(direction: -1 | 1) {
    const video = videoRef.current;
    if (!video || videoAnalysisRunning) return;
    video.pause();
    const frame = readDecodedVideoFrameTime(video);
    const target = frame ? sourceFrameStepTarget(frame, video.duration, direction) : undefined;
    if (target === undefined) {
      stepVideo(direction * 0.03);
      setVideoRestoreStatus("Native frame duration unavailable; moved the approximate cursor by 0.03s.");
    } else {
      jumpTo(target);
      setVideoRestoreStatus("");
    }
  }

  function closeTimestampReview() {
    cancelPendingReviewSeek();
    finishReviewAbortRef.current?.abort();
    setTimestampReview(null);
  }

  function openManualStartReview() {
    openManualStartReviewAt(startSignalRaw ?? currentTime);
  }

  function openManualStartReviewAt(rawTime: number, fromAudio = false) {
    if (videoAnalysisRunning || !isCurrentVideoReady(videoRef.current)) return;
    reviewTimestamp({ kind: "start", label: "Manual start signal", navigationOnly: true, suggestedRawTime: rawTime,
      instruction: `${fromAudio ? "The recorded-cue suggestion is unverified and has not changed any timing. " : ""}Locate the visible or audible start signal, then accept its frame. Athlete movement alone does not establish the signal. Leave Start unset if the signal is missing.`,
      acceptLabel: "Accept start",
      onAccept: (time, note, observationIntervalSeconds) => acceptManualTimestamp("startSignal", time, { frameReviewed: true, observationIntervalSeconds,
        note: `${fromAudio ? `Review began from an unverified recorded-cue suggestion at ${rawTime.toFixed(3)}s; it did not establish automatic timing. ` : ""}${note ?? ""}` }),
    });
  }

  function openManualHold10Review() {
    const finish = getTimestamp(timestamps, "finishPad").rawTime;
    if (videoAnalysisRunning || !isCurrentVideoReady(videoRef.current) || startSignalRaw === null || finish === null) return;
    const cursor = currentTime > startSignalRaw && currentTime < finish ? currentTime : (startSignalRaw + finish) / 2;
    reviewTimestamp({ label: "Manual Hold 10 contact", navigationOnly: true, suggestedRawTime: cursor,
      instruction: "Find the first hand contact with the actual Hold 10. This starting cursor is only a navigation aid. If the hold or contact is obscured, close review and compare totals instead.",
      acceptLabel: "Accept Hold 10",
      onAccept: (time, note, observationIntervalSeconds) => acceptManualTimestamp("hold10", time, { frameReviewed: true, observationIntervalSeconds, note }),
    });
  }

  function openGuidedFinishReview() {
    if (videoAnalysisRunning || !isCurrentVideoReady(videoRef.current) || startSignalRaw === null) return;
    // A seek cursor can sit after the accepted Start while still displaying
    // that same native frame. Compare frame clocks before reusing this position.
    const displayedTime = readDecodedVideoFrameTime(videoRef.current)?.mediaTime ?? currentTime;
    const cursor = getTimestamp(timestamps, "finishPad")?.rawTime ??
      (activeFinishRecovery?.review ? activeFinishRecovery.review.start + .75 : undefined) ?? finishResult?.rawTime ??
      finishResult?.candidates?.[0]?.rawTime ?? finishSuggestion?.rawTime ??
      (displayedTime > startSignalRaw + .001 ? currentTime : Math.min(videoRef.current.duration - 0.1, startSignalRaw + 8));
    reviewTimestamp({ kind: "finish", label: "Manual finish contact", navigationOnly: true, suggestedRawTime: cursor,
      instruction: "Find the actual finish pad contact or finish signal in this recording. This starting cursor is only a navigation aid. If the finish is not visible, close review and leave Finish unset.",
      acceptLabel: "Accept finish",
      onAccept: (rawTime, frameTimeNote, observationIntervalSeconds) => acceptManualTimestamp("finishPad", rawTime, {
        frameReviewed: true, observationIntervalSeconds,
        note: `Finish manually reviewed in the video. The initial review cursor is not a verified event. ${finishResult?.debug.partialSourceObservation?.reason ?? ""} ${frameTimeNote ?? ""}`,
      }),
    });
  }

  async function rescanMarkedFinishPad(zone: NormalizedZone, center: number): Promise<FinishReviewScan> {
    const video = videoRef.current;
    if (!video || videoAnalysisRunning || finishReviewAbortRef.current) throw new Error("Wait for the current video task to finish.");
    const controller = new AbortController();
    finishReviewAbortRef.current = controller;
    setFinishReviewRunning(true);
    setFinishReviewProgress("Preparing a focused finish review…");
    try {
      const { scanFinishPadReview } = await import("./lib/finishReview");
      return await runWithVideoRestore(video, () => scanFinishPadReview({ video, zone, center,
        startSignal: startSignalRaw, signal: controller.signal, onProgress: setFinishReviewProgress }),
        "Finish area inspected. Video position restored; accepted timing was not changed.", "finish review");
    } finally {
      finishReviewAbortRef.current = null;
      setFinishReviewRunning(false);
    }
  }

  async function calculateHold10SecondPass(video: HTMLVideoElement, broad: BiomechanicsResult,
    calibration: WallCalibration, target: Hold10TargetResolution, signal?: AbortSignal,
    onProgress?: (message: string) => void) {
    try {
      const { runHold10SecondPass } = await import("./lib/hold10SecondPass");
      if (signal?.aborted) throw new PoseAnalysisCancelledError();
      const result = await runHold10SecondPass({ video, broad, calibration, target, signal, onProgress });
      if (signal?.aborted) throw new PoseAnalysisCancelledError();
      if (result) {
        setHold10SecondPass({ sourceResult: broad, calibration, targetKey: JSON.stringify(target), result });
        setSecondPassStatus("");
      } else {
        setSecondPassStatus("A continuous Hold 10 candidate and nearby athlete track are needed for a closer scan.");
      }
    } catch (error) {
      if (signal?.aborted || error instanceof PoseAnalysisCancelledError) throw error;
      setSecondPassStatus(`The closer scan could not finish. Broad-pass timing was kept. ${error instanceof Error ? error.message : "Try again."}`);
    }
  }

  async function refineCurrentHold10() {
    if (videoAnalysisRunning || secondPassAbortRef.current || !videoRef.current || !effectiveBiomechanicsResult || !biomechanics.calibration) return;
    const controller = new AbortController();
    secondPassAbortRef.current = controller;
    setSecondPassRunning(true);
    setSecondPassStatus("Preparing a closer Hold 10 scan…");
    try {
      await runNamedVideoTask("Hold 10 second pass", async () => {
        let target = hold10Target;
        // Registered silhouettes are transient video evidence. Rebuild them
        // after reattaching a saved recording instead of silently reverting a
        // previously identified hold to a generic height estimate.
        if (target.source === "standard-template" && !routeAlignment) {
          setSecondPassStatus("Rechecking the visible route for this saved analysis…");
          const alignment = await locateVisibleRouteHolds(effectiveBiomechanicsResult.startRawTime,
            effectiveBiomechanicsResult.endRawTime, biomechanics.calibration!, controller.signal);
          if (controller.signal.aborted) throw new PoseAnalysisCancelledError();
          target = resolveHold10Target({ manualZone: zones.hold10, calibration: biomechanics.calibration, visualAlignment: alignment });
        }
        await calculateHold10SecondPass(videoRef.current!, effectiveBiomechanicsResult,
          biomechanics.calibration!, target, controller.signal, setSecondPassStatus);
      },
        "Hold 10 inspection finished. Video position restored.");
    } catch {
      setSecondPassStatus(controller.signal.aborted ? "Closer scan cancelled. Existing timing was kept." : "Closer scan stopped.");
    } finally {
      secondPassAbortRef.current = null;
      setSecondPassRunning(false);
    }
  }

  function reviewRefinedHold10(rawTime: number) {
    const evidence = activeHold10SecondPass?.evidence;
    if (!evidence || videoAnalysisRunning) return;
    reviewTimestamp({ label: evidence.kind === "contact-candidate" ? "Hold 10 contact candidate — second pass" : "Possible Hold 10 — second pass",
      secondPassBasis: activeHold10SecondPass,
      suggestedRawTime: rawTime, confidence: "Low", acceptLabel: "Set Hold 10",
      onAccept: (time, frameTimeNote, observationIntervalSeconds) => acceptTimestamp("hold10", time, "Manual", "Medium", {
        frameReviewed: true, observationIntervalSeconds,
        detectedRawTime: evidence.candidateRawTime,
        offsetApplied: roundTime(time - evidence.candidateRawTime),
        note: `${evidence.reason} Broad cursor ${evidence.coarseRawTime.toFixed(3)}s; second-pass cursor ${evidence.candidateRawTime.toFixed(3)}s. Accepted after reviewing the full video. ${frameTimeNote ?? ""}`,
      }),
    });
  }

  async function runWithVideoRestore<T>(
    video: HTMLVideoElement,
    work: () => Promise<T>,
    completeMessage: string,
    taskName = "video analysis",
  ): Promise<T> {
    cancelPendingReviewSeek();
    return analysisRuns.run({ video, work, completeMessage, taskName,
      isCurrent: () => video === videoRef.current && video.src === previousObjectUrl.current,
      onStatus: setVideoRestoreStatus, onTime: time => {
        setCurrentTime(time);
        setReviewFrameReady(video.paused && !video.seeking);
      },
    });
  }

  function runNamedVideoTask<T>(taskName: string, work: () => Promise<T>, completeMessage: string): Promise<T> {
    const video = videoRef.current;
    if (!video) {
      return Promise.reject(new Error("Load a video before running analysis."));
    }
    return runWithVideoRestore(video, work, completeMessage, taskName);
  }

  async function runFrameSamplingTest() {
    const video = videoRef.current;
    const duration = video?.duration ?? null;
    const debug: FrameSamplingDebug = {
      videoElementFound: Boolean(video),
      metadataLoaded: Boolean(video && metadata?.metadataLoaded),
      duration,
      videoWidth: video?.videoWidth ?? null,
      videoHeight: video?.videoHeight ?? null,
      framesRequested: 0,
      framesSampled: 0,
      canvasDrawSucceeded: false,
      pixelDataReadSucceeded: false,
      samples: [],
      errors: [],
    };

    if (!video || !metadata?.metadataLoaded || !duration) {
      debug.errors.push("Video and metadata must be loaded before frame sampling.");
      setFrameDebug(debug);
      return;
    }

    setFrameTestRunning(true);
    const times = [0, duration * 0.25, duration * 0.5, duration * 0.75, Math.max(0, duration - 0.08)].map(roundTime);
    debug.framesRequested = times.length;

    try {
      await runWithVideoRestore(
        video,
        async () => {
          for (const time of times) {
            const sample = await sampleFrameAt(video, time);
            debug.samples.push(sample);
            if (sample.success) {
              debug.framesSampled += 1;
            } else if (sample.error) {
              debug.errors.push(sample.error);
            }
          }
          debug.canvasDrawSucceeded = debug.samples.some((sample) => sample.success);
          debug.pixelDataReadSucceeded = debug.samples.some((sample) => sample.success);
        },
        "Frame test complete. Video restored to previous position.",
      );
    } catch (error) {
      debug.errors.push(error instanceof Error ? error.message : "Unknown frame sampling error.");
    } finally {
      setFrameDebug(debug);
      setFrameTestRunning(false);
    }
  }

  function getPointerPosition(event: PointerEvent<HTMLElement>): PointerDebugInfo {
    const stage = zoneStageRef.current;
    const wrapper = zoneFrameWrapRef.current;
    const scrollTop = wrapper?.scrollTop ?? 0;
    const scrollLeft = wrapper?.scrollLeft ?? 0;

    if (!stage) {
      return {
        rawX: event.clientX,
        rawY: event.clientY,
        normalizedX: null,
        normalizedY: null,
        insideImage: false,
        scrollTop,
        scrollLeft,
      };
    }

    const imageRect = stage.getBoundingClientRect();
    const relativeX = event.clientX - imageRect.left;
    const relativeY = event.clientY - imageRect.top;
    const insideImage =
      relativeX >= 0 && relativeY >= 0 && relativeX <= imageRect.width && relativeY <= imageRect.height;

    return {
      rawX: event.clientX,
      rawY: event.clientY,
      normalizedX: insideImage ? clamp(relativeX / imageRect.width, 0, 1) : null,
      normalizedY: insideImage ? clamp(relativeY / imageRect.height, 0, 1) : null,
      insideImage,
      scrollTop,
      scrollLeft,
    };
  }

  function updatePointerDebug(event: PointerEvent<HTMLElement>) {
    setPointerDebug(getPointerPosition(event));
  }

  function pointerToNormalized(event: PointerEvent<HTMLElement>) {
    const pointer = getPointerPosition(event);
    setPointerDebug(pointer);
    if (!pointer.insideImage || pointer.normalizedX === null || pointer.normalizedY === null) {
      return null;
    }

    return {
      x: pointer.normalizedX,
      y: pointer.normalizedY,
    };
  }

  function captureCurrentFrameForZones() {
    const video = videoRef.current;
    if (videoAnalysisRunning || !video || !metadata?.metadataLoaded) {
      return;
    }

    const captured = captureFrame(video);
    setCapturedFrame(captured.dataUrl);
    setCapturedFrameRawTime(readDecodedVideoFrameTime(video)?.mediaTime ?? video.currentTime);
    setClimberSetupStatus("");
  }

  function cancelClimberSetup() {
    if (!climberSetupAbortRef.current) return;
    climberSetupAbortRef.current.abort();
    // Keep other decoder work disabled until the pending seek settles.
    setClimberSetupStatus("Stopping frame setup…");
  }

  async function openClimberSelection() {
    const video = videoRef.current;
    if (videoAnalysisRunning || !isCurrentVideoReady(video) || startSignalRaw === null || climberSetupAbortRef.current) return;
    const controller = new AbortController(), source = video.src, context = analysisContextRef.current;
    const current = () => !controller.signal.aborted && analysisContextRef.current === context && videoRef.current === video && video.src === source;
    climberSetupAbortRef.current = controller;
    setClimberSetupRunning(true);
    setClimberSetupStatus("Opening the accepted Start frame…");
    closeTimestampReview();
    video.pause();
    try {
      const observation = await seekToFrameObservation(video, startSignalRaw, { exact: true, signal: controller.signal });
      if (!current()) return;
      const captured = captureFrame(video);
      setCapturedFrame(captured.dataUrl);
      setCapturedFrameRawTime(observation.decoded?.mediaTime ?? observation.cursorTime);
      setSelectedZoneId("startBody");
      setCurrentTime(video.currentTime);
      setClimberSetupStatus("Start frame ready. Draw around your climber or enter the region edges below, then run analysis again. You can also review Finish manually.");
      window.requestAnimationFrame(() => {
        if (!current()) return;
        const tools = document.getElementById("review-tools"), setup = document.querySelector<HTMLDetailsElement>("#zones details");
        if (tools instanceof HTMLDetailsElement) tools.open = true;
        if (setup) setup.open = true;
        document.getElementById("manual-zone-target")?.focus();
        document.getElementById("zones")?.scrollIntoView({ block: "start", behavior: "instant" });
      });
    } catch (error) {
      if (current()) setClimberSetupStatus(error instanceof Error ? `Could not open the Start frame: ${error.message}` : "Could not open the Start frame. Try frame review again.");
    } finally {
      if (climberSetupAbortRef.current === controller) {
        climberSetupAbortRef.current = null;
        if (analysisContextRef.current === context && videoRef.current === video && video.src === source) {
          setClimberSetupRunning(false);
          if (controller.signal.aborted) setClimberSetupStatus("Frame setup cancelled. Your annotations were kept.");
        }
      }
    }
  }

  function commitZone(zone: NormalizedZone): boolean {
    if (videoAnalysisRunning || !capturedFrame) return false;
    const nextZone = normalizeZone(zone);
    if (nextZone.x2 - nextZone.x1 <= 0.005 || nextZone.y2 - nextZone.y1 <= 0.005) return false;
    pendingAutomaticContextRef.current = null;
    if (zone.id === "startLight") {
      invalidateStartLightDependents("Start-light region changed. Its colors will be learned again on the next analysis.");
    } else if (zone.id === "startBody" && (!normalizedZonesEqual(zones.startBody, nextZone) || zones.startBody?.label.startsWith("Automatic lane"))) {
      invalidateAthleteSelection("Climber selection changed. Start was kept; movement, Hold 10, Finish, and tracking need a new review or analysis.");
    }
    setZones(current => ({ ...current, [zone.id]: nextZone }));
    return true;
  }

  function beginZoneDrag(event: PointerEvent<HTMLDivElement>) {
    if (videoAnalysisRunning || !capturedFrame) {
      return;
    }
    const point = pointerToNormalized(event);
    if (!point) {
      return;
    }
    setDragStart(point);
    setDraftZone({
      id: selectedZoneId,
      label: zoneLabel(selectedZoneId),
      x1: point.x,
      y1: point.y,
      x2: point.x,
      y2: point.y,
    });
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function updateZoneDrag(event: PointerEvent<HTMLDivElement>) {
    if (videoAnalysisRunning || !dragStart) {
      return;
    }
    const point = pointerToNormalized(event);
    if (!point) {
      return;
    }
    setDraftZone({
      id: selectedZoneId,
      label: zoneLabel(selectedZoneId),
      x1: dragStart.x,
      y1: dragStart.y,
      x2: point.x,
      y2: point.y,
    });
  }

  function finishZoneDrag(event: PointerEvent<HTMLDivElement>) {
    if (videoAnalysisRunning) {
      setDraftZone(null);
      setDragStart(null);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      return;
    }
    if (!draftZone) {
      setDragStart(null);
      return;
    }

    commitZone(draftZone);
    setDraftZone(null);
    setDragStart(null);
    event.currentTarget.releasePointerCapture(event.pointerId);
  }

  async function runStartSignalDetection() {
    const video = videoRef.current;
    if (!video) {
      return;
    }

    // A zone auto-located by a previous run routes through the shared fused pipeline;
    // only a zone the user drew themselves (with a non-auto profile) uses the manual path.
    const userDrawnLightZone = zones.startLight && !zones.startLight.label.startsWith("Auto-detected")
      ? zones.startLight
      : undefined;
    const searchWindow = resolveStartSearchWindow({ startSearchStart, startSearchEnd }, video.duration);
    pendingAutomaticContextRef.current = null;
    setStartRunning(true);
    let reviewSeekTarget: number | null = null;
    try {
      await runWithVideoRestore(
        video,
        async () => {
          if (resolvedStartProfile === "motion") {
            setStartResult(await detectMotionBasedStartEstimate({
              video,
              zone: zones.startBody,
              searchStart: searchWindow.start,
              searchEnd: searchWindow.end,
              reactionOffset: reactionTimeOffset,
              sensitivity: startSensitivity,
            }));
            return;
          }
          if (userDrawnLightZone && startDetectionProfile !== "auto") {
            setStartResult(await detectStartSignal({
              video,
              zone: userDrawnLightZone,
              searchStart: searchWindow.start,
              searchEnd: searchWindow.end,
              sensitivity: startSensitivity,
              lightVisibility: startLightVisibility,
              profile: resolvedStartProfile,
              calibration: startLightCalibration,
              colorSamplingMode: calibrationReady ? "opponent" : "average",
            }));
            return;
          }

          // Same fused light/beep/motion pipeline as Quick Analyze, so both buttons
          // always produce the same start time.
          const {
            decision,
            automaticStart,
            audioReason,
            analysisBodyZone,
            analysisLightZone,
            analysisLightCalibration,
            analysisLaneCandidates,
            discoveredStartLane,
            laneEvidenceRunKey,
          } = await gatherFusedStartEvidence(
            video,
            undefined,
            setVideoRestoreStatus,
          );
          setStartEvidenceStatus(`${decision.reason} Audio: ${audioReason}`);
          if (!decision.found || decision.rawTime === undefined || !automaticStart) {
            pendingAutomaticContextRef.current = null;
            setStartResult(null);
            setStartReviewNeeded(true);
            setAutoAnalysisStatus("Start could not be confirmed. Review the video, then open the marker editor to set the exact frame.");
            return;
          }
          setStartResult(automaticStart);
          if (decision.autoAccept) {
            const acceptedStart = Math.max(0, roundTime(decision.rawTime + startSignalOffset));
            const startAudit = await auditAutomaticStartCandidate(
              video,
              acceptedStart,
              analysisBodyZone,
            );
            setStartResult({
              ...automaticStart,
              debug: { ...automaticStart.debug, sceneContinuity: startAudit.scene, startBodyAudit: startAudit.bodyAudit },
            });
            if (analysisScope === "full") setMovementResult(startAudit.movement);
            setStartEvidenceStatus(`${decision.reason} ${startAudit.reason} Audio: ${audioReason}`);
            if (!startAudit.safeToAutoAccept) {
              pendingAutomaticContextRef.current = {
                analysisScope,
                analysisBodyZone,
                analysisLightZone,
                analysisLightCalibration,
                analysisLaneCandidates,
                discoveredStartLane,
                laneEvidenceRunKey,
              };
              setSuggestedStartRawTime(decision.rawTime);
              reviewSeekTarget = decision.rawTime;
              setAutoAnalysisStatus(`Start cues need review. ${startAudit.reason}`);
              return;
            }
            pendingAutomaticContextRef.current = null;
            acceptTimestamp(
              "startSignal",
              acceptedStart,
              startSourceForResult(automaticStart),
              automaticStart.confidence,
              {
                detectedRawTime: decision.rawTime,
                offsetApplied: startSignalOffset,
                note: `Automatically accepted by start detection. ${automaticStart.reason}`,
                observationIntervalSeconds: automaticStart.observationIntervalSeconds,
              },
            );
            commitAcceptedStartContext({ analysisLaneCandidates, discoveredStartLane }, acceptedStart);
            setSuggestedStartRawTime(null);
    setStartReviewNeeded(false);
            setAutoAnalysisStatus(`Start Signal accepted at ${acceptedStart.toFixed(3)}s. ${decision.reason}`);
          } else {
            pendingAutomaticContextRef.current = {
              analysisScope,
              analysisBodyZone,
              analysisLightZone,
              analysisLightCalibration,
              analysisLaneCandidates,
              discoveredStartLane,
              laneEvidenceRunKey,
            };
            setSuggestedStartRawTime(decision.rawTime);
            reviewSeekTarget = decision.rawTime;
            setAutoAnalysisStatus(
              `Start evidence needs review at ${decision.rawTime.toFixed(3)}s. Open “Review suggested start,” step to the exact frame, then accept the frame on screen.`,
            );
          }
        },
        "Start detection complete. Video restored to previous position.",
      );
      if (reviewSeekTarget !== null) {
        jumpTo(reviewSeekTarget);
      }
    } catch (error) {
      setVideoRestoreStatus(error instanceof Error ? `Start detection failed: ${error.message}` : "Start detection failed.");
    } finally {
      setStartRunning(false);
    }
  }

  async function runMotionBasedStartEstimate() {
    const video = videoRef.current;
    if (!video) {
      return;
    }

    setStartDetectionProfile("motion");
    setStartRunning(true);
    const searchWindow = resolveStartSearchWindow({ startSearchStart, startSearchEnd }, video.duration);
    try {
      await runWithVideoRestore(
        video,
        async () => {
          const result = await detectMotionBasedStartEstimate({
            video,
            zone: zones.startBody,
            searchStart: searchWindow.start,
            searchEnd: searchWindow.end,
            reactionOffset: reactionTimeOffset,
            sensitivity: startSensitivity,
          });
          setStartResult(result);
        },
        "Motion-based start estimate complete. Video restored to previous position.",
      );
    } catch (error) {
      setVideoRestoreStatus(error instanceof Error ? `Motion-based start failed: ${error.message}` : "Motion-based start failed.");
    } finally {
      setStartRunning(false);
    }
  }

  async function setCalibrationSample(kind: "before" | "after") {
    const video = videoRef.current;
    const zone = zones.startLight;
    if (!video || !zone) {
      setCalibrationStatus("Draw Start Light Zone before setting calibration samples.");
      return;
    }

    if (videoAnalysisRunning) {
      setCalibrationStatus("Wait for the active video analysis to finish before sampling the light.");
      return;
    }

    const context = analysisContextRef.current;
    const source = video.src;
    const current = () => context === analysisContextRef.current && videoRef.current === video && video.src === source;
    setCalibrationSampling(true);
    let sample;
    try {
      sample = await runWithVideoRestore(video, () => sampleZoneOpponentColor(video, video.currentTime, zone), "Calibration frame sampled.", "light calibration");
    } catch (error) {
      if (current()) setCalibrationStatus(error instanceof Error ? `Calibration sample failed: ${error.message}` : "Calibration sample failed.");
      return;
    } finally {
      setCalibrationSampling(false);
    }
    if (!current()) return;
    pendingAutomaticContextRef.current = null;
    automaticLaneCandidatesRef.current = [];
    automaticLaneRunContextRef.current = null;
    setStartLightCalibration((current) => {
      const next: StartLightCalibration = {
        ...current,
        beforeStartRGB: kind === "before" ? sample.averageRgb : current.beforeStartRGB,
        afterStartRGB: kind === "after" ? sample.averageRgb : current.afterStartRGB,
        calibrationFrameBeforeTime: kind === "before" ? roundTime(sample.time) : current.calibrationFrameBeforeTime,
        calibrationFrameAfterTime: kind === "after" ? roundTime(sample.time) : current.calibrationFrameAfterTime,
      };
      if (next.beforeStartRGB && next.afterStartRGB) {
        next.colorDelta = rgbDistance(next.beforeStartRGB, next.afterStartRGB);
      }
      return next;
    });
    const acceptedStart = getTimestamp(timestamps, "startSignal");
    const lightDerivedStart = acceptedStart.source === "Start light detection" || acceptedStart.source === "Fused start detection";
    if (lightDerivedStart) {
      clearTimestamp("startSignal");
      setAutoAnalysisStatus("The accepted Start used the old light calibration, so Start and all dependent timing were cleared.");
    } else {
      invalidateStartDetectorSuggestion("Start-light calibration changed. Run the analysis again to generate a matching suggestion.");
      clearFinishDependents();
    }
    setCalibrationStatus(`${kind === "before" ? "Before-start" : "After-start"} sample set at ${sample.time.toFixed(3)}s.`);
  }

  async function runFirstMovementDetection() {
    const video = videoRef.current;
    if (!video) {
      return;
    }

    setMovementRunning(true);
    setMovementPreviewFrames({});
    try {
      const result = await runWithVideoRestore(
        video,
        async () => {
          return detectFirstMovement({
            video,
            zone: zones.startBody,
            startSignalRawTime: startSignalRaw ?? undefined,
            sensitivity: movementSensitivity,
            movementDefinition: firstMovementDefinition,
            committedLaunchMinDelay,
          });
        },
        "First movement detection complete. Video restored to previous position.",
      );
      setMovementResult(result);
    } catch (error) {
      setVideoRestoreStatus(error instanceof Error ? `First movement detection failed: ${error.message}` : "First movement detection failed.");
    } finally {
      setMovementRunning(false);
    }
  }

  async function runAutomaticFinishDetection() {
    const video = videoRef.current;
    if (!video || !metadata?.metadataLoaded || startSignalRaw === null) {
      setFinishStatus("Accept a Start Signal before finding the finish automatically.");
      return;
    }
    setFinishRunning(true);
    setFinishResult(null);
    setFinishStatus("Watching the selected lane light for its finish reversal…");
    try {
      await runWithVideoRestore(
        video,
        async () => {
          const measured = await measureLaneClock(video, { start: startSignalRaw }, undefined, setFinishStatus);
          const lane = measured?.decision;
          if (measured && lane?.kind === "accept") {
            const finish = laneClockDetection(lane.clock, "finish", measured.frames);
            setFinishResult(finish);
            acceptTimestamp("finishPad", finish.rawTime!, "Finish light detection", finish.confidence, {
              detectedRawTime: finish.rawTime, note: finish.reason, observationIntervalSeconds: finish.observationIntervalSeconds,
            });
            setFinishStatus(`Finish light at ${finish.rawTime!.toFixed(3)}s.`);
            return;
          }
          if (lane?.kind === "choose" || lane?.kind === "disagrees") {
            if (lane.kind === "choose") setLaneChoice({ ...lane, frames: measured!.frames });
            setFinishStatus(lane.reason);
            return;
          }
          await detectAndMaybeAcceptFinish(
            video,
            startSignalRaw,
            zones.startLight,
            startLightCalibration,
            "Accepted by automatic finish detection.",
            undefined,
            setFinishStatus,
            automaticLaneCandidatesRef.current,
          );
        },
        "Automatic finish detection complete. Video restored to previous position.",
        "finish detection",
      );
    } catch (error) {
      setFinishStatus(error instanceof Error ? `Finish detection stopped: ${error.message}` : "Finish detection stopped.");
    } finally {
      setFinishRunning(false);
    }
  }

  /**
   * Shared start-evidence pipeline used by both Quick Analyze and the Start Timing
   * card's "Find start automatically" button so they always agree: lane-light
   * discovery, saved-zone fallback, audio beep detection, motion estimate, and fusion.
   */
  async function gatherFusedStartEvidence(
    video: HTMLVideoElement,
    signal: AbortSignal | undefined,
    onStatus: (message: string) => void,
  ): Promise<FusedStartEvidenceOutcome> {
    const laneEvidenceSource = video.src;
    const searchWindow = resolveStartSearchWindow({ startSearchStart, startSearchEnd }, video.duration);
    const searchStart = searchWindow.start;
    // Honor an absolute search end so timing resets and later races cannot
    // become Start candidates. A full-event video can still target one attempt
    // by entering that attempt's source-time range in the advanced controls.
    const searchEnd = searchWindow.end;
    onStatus("Listening for two matching beeps and the different-pitch start beep…");
    const audioStart: AudioStartResult = videoFileRef.current
      ? await detectAudioStartSignal({
          file: videoFileRef.current,
          searchStart,
          searchEnd,
          signal,
        })
      : {
          found: false,
          confidence: "None" as Confidence,
          reason: "The original local video file is unavailable for audio analysis.",
          segments: [],
        };
    onStatus(audioStart.found && audioStart.rawTime !== undefined
      ? `Start-beep pattern found near ${audioStart.rawTime.toFixed(3)}s. Scanning both lanes for faint lights…`
      : "Audio pattern was inconclusive. Scanning both lanes for faint lights…");
    const trustedBodyZone = zones.startBody && !zones.startBody.label.startsWith("Automatic lane")
      ? zones.startBody
      : undefined;
    const automaticLight = await detectAutomaticStartLight({
      video,
      searchStart,
      searchEnd,
      startBodyZone: trustedBodyZone,
      expectedStartTime: audioStart.searchHintTime,
      allowDetailRetry: true,
      signal,
      onProgress: (processed, total, detailPass) => {
        onStatus(`${detailPass ? "Inspecting faint lane lights at higher detail" : "Scanning lane lights"}: ${processed}/${total} frames…`);
      },
    });
    const automaticLaneCandidates = automaticLight.laneCandidates ?? [];
    const colorRecords: Array<{
      result: StartSignalDetectionResult;
      lane?: GreenBlueLaneCandidate;
      label: string;
      automaticVoteAllowed?: boolean;
      artifactReason?: string;
    }> = (automaticLight.laneResults ?? (automaticLight.result ? [automaticLight.result] : []))
      .map((result, index) => ({
        result,
        lane: automaticLaneCandidates[index],
        label: `automatic lane light ${index + 1}`,
      }))
      .filter((record) => record.result.detected && record.result.rawTime !== undefined);

    if (!colorRecords.some((record) => record.result.confidence !== "Low") && zones.startLight) {
      onStatus("Automatic light search was inconclusive. Checking the saved Start Light Zone…");
      const savedZoneResult = await detectStartSignal({
          video,
          zone: zones.startLight,
          searchStart,
          searchEnd,
          sensitivity: startSensitivity,
          lightVisibility: startLightVisibility,
          profile: calibrationReady ? "calibrated" : "auto",
          calibration: startLightCalibration,
          colorSamplingMode: calibrationReady ? "opponent" : "average",
          signal,
        });
      if (savedZoneResult.detected && savedZoneResult.rawTime !== undefined) {
        colorRecords.push({ result: savedZoneResult, lane: undefined, label: "saved start-light zone" });
      }
    }

    if (signal?.aborted) {
      throw new PoseAnalysisCancelledError();
    }
    onStatus("Checking start-light candidates for camera cuts and screen graphics…");
    for (const record of colorRecords) {
      if (record.result.confidence === "Low" || record.result.rawTime === undefined) continue;
      if (signal?.aborted) throw new PoseAnalysisCancelledError();
      await seekTo(video, Math.max(searchStart, record.result.rawTime - 0.18));
      const before = captureVideoPixels(video);
      before.canvas.width = 1;
      await seekTo(video, Math.min(searchEnd, video.duration - 0.001, record.result.rawTime + 0.18));
      const after = captureVideoPixels(video);
      after.canvas.width = 1;
      const audit = assessStartLightArtifacts(before.imageData, after.imageData,
        record.result.debug.normalizedZone ?? record.lane?.zone, Boolean(record.lane));
      if (!audit.usableForAutomaticVote) {
        record.automaticVoteAllowed = false;
        record.artifactReason = audit.reason;
        record.result = { ...record.result,
          reason: `${record.result.reason} ${audit.reason}`,
          debug: { ...record.result.debug, sceneContinuity: audit.scene },
        };
      }
    }
    onStatus("Comparing lane lights, final beep, and body motion…");
    const motionProbeZone = trustedBodyZone ??
      (automaticLight.zone ? deriveAutomaticStartBodyZone(automaticLight.zone) : undefined);
    const motionSearchHintTime = audioStart.searchHintTime;
    const motionStart = motionProbeZone
      ? await detectMotionBasedStartEstimate({
          video,
          zone: motionProbeZone,
          signal,
          searchStart: motionSearchHintTime === undefined ? searchStart : Math.max(searchStart, motionSearchHintTime - 0.25),
          searchEnd: motionSearchHintTime === undefined ? searchEnd : Math.min(searchEnd, motionSearchHintTime + 0.9),
          reactionOffset: reactionTimeOffset,
          sensitivity: startSensitivity,
        })
      : null;

    if (signal?.aborted) {
      throw new PoseAnalysisCancelledError();
    }

    const evidence: StartEvidence[] = colorRecords.map(({ result, label, automaticVoteAllowed, artifactReason }) => ({
      kind: "color",
      rawTime: result.rawTime!,
      confidence: result.confidence,
      reason: result.reason,
      label,
      automaticVoteAllowed, artifactReason,
      observationIntervalSeconds: result.observationIntervalSeconds,
      blueConfirmationRawTime: result.debug.blueConfirmationRawTime,
    }));
    if (audioStart.found && audioStart.rawTime !== undefined) {
      evidence.push({
        kind: "audio",
        rawTime: audioStart.rawTime,
        confidence: audioStart.confidence,
        reason: audioStart.reason,
        label: "changed-pitch final start beep",
      });
    }
    if (motionStart?.detected && motionStart.rawTime !== undefined) {
      evidence.push({
        kind: "motion",
        rawTime: motionStart.rawTime,
        confidence: trustedBodyZone ? motionStart.confidence : "Low",
        reason: motionStart.reason,
        label: trustedBodyZone ? "body motion estimate" : "lane-localized body motion estimate",
      });
    }
    const sceneCutTimes = colorRecords.filter(record=>record.result.debug.sceneContinuity?.continuous===false)
      .map(record=>record.result.rawTime!);
    const decision = requireContinuousStartScene(fuseStartEvidence(evidence), sceneCutTimes);
    if (automaticLight.detailRecovery?.selected) {
      decision.reason += ` ${automaticLight.detailRecovery.reason}`;
    }
    if (!decision.found || decision.rawTime === undefined) {
      return {
        decision,
        automaticStart: null,
        audioReason: audioStart.reason,
        analysisBodyZone: trustedBodyZone,
        laneEvidenceRunKey: null,
      };
    }

    const supportingColorLabels = new Set(
      decision.supportingEvidence
        .filter((item) => item.kind === "color")
        .map((item) => item.label),
    );
    const reviewColorRecords = colorRecords
      .filter((record) =>
        supportingColorLabels.has(record.label) ||
        (record.result.confidence !== "Low" && Math.abs(record.result.rawTime! - decision.rawTime!) <= 0.35),
      )
      .sort((left, right) =>
        Math.abs(left.result.rawTime! - decision.rawTime!) - Math.abs(right.result.rawTime! - decision.rawTime!) ||
        (right.lane?.score ?? 0) - (left.lane?.score ?? 0),
      );
    const laneEvidence = colorRecords.flatMap((record): StartLaneEvidence[] => {
        const zone = record.lane?.zone ??
          (record.label === "saved start-light zone" ? zones.startLight : undefined);
        const candidateCalibration = record.result.debug.calibration ?? record.lane?.calibration ??
          (record.label === "saved start-light zone" && calibrationReady ? startLightCalibration : undefined);
        if (!zone || !candidateCalibration?.beforeStartRGB || !candidateCalibration.afterStartRGB) {
          return [];
        }
        const timingOutlier = decision.visualTimingOutlierLabels?.includes(record.label) ?? false;
        return [{
          zone,
          calibration: candidateCalibration,
          label: record.label,
          startRawTime: record.result.rawTime!,
          score: record.lane?.score ?? 0,
          confidence: record.result.confidence,
          automaticVoteAllowed: timingOutlier ? false : record.automaticVoteAllowed,
          artifactReason: timingOutlier ? "This patch's blue confirmation disagreed with the native visual majority; it cannot steer timing or Finish." : record.artifactReason,
        }];
      });
    const laneAssociation = associateStartLanes(laneEvidence, decision, audioStart.searchHintTime, trustedBodyZone, automaticLight.detailRecovery?.selected);
    const closestColorRecord = colorRecords.find(record => record.label === laneAssociation.selected?.label);
    const analysisLaneCandidates = laneAssociation.candidates;
    // A discovered lane is safe to use for athlete tracking only when that
    // color cue actually supports the fused start decision. The detector may
    // still expose rejected candidates for diagnostics, but those candidates
    // must never steer first-movement or pose analysis.
    const analysisBodyZone = resolveAnalysisBodyZone(trustedBodyZone, closestColorRecord?.lane?.zone);
    const analysisLightZone = closestColorRecord?.lane?.zone ??
      (closestColorRecord?.label === "saved start-light zone" ? zones.startLight : undefined);
    const analysisLightCalibration = closestColorRecord?.result.debug.calibration ??
      closestColorRecord?.lane?.calibration ??
      (closestColorRecord?.label === "saved start-light zone" && calibrationReady ? startLightCalibration : undefined);
    const discoveredStartLane = closestColorRecord?.lane ? {
      zone: closestColorRecord.lane.zone,
      calibration: analysisLightCalibration ?? closestColorRecord.lane.calibration,
      label: closestColorRecord.label,
    } : undefined;
    const supportsMotion = decision.supportingEvidence.some((item) => item.kind === "motion");
    const baseResult = closestColorRecord?.result ?? reviewColorRecords[0]?.result ??
      (supportsMotion && motionStart?.detected ? motionStart : buildAudioStartResult(audioStart));
    const automaticStart: StartSignalDetectionResult = {
      ...baseResult,
      observationIntervalSeconds: decision.observationIntervalSeconds,
      detected: true,
      rawTime: decision.rawTime,
      confidence: decision.confidence,
      reason: decision.reason,
      candidates: evidence.map((item) => ({
        rawTime: item.rawTime,
        confidence: item.automaticVoteAllowed === false ? "Low" : item.confidence,
        reason: item.reason,
        score: item.kind === "motion" ? 1 : 2,
        kind: item.label ?? item.kind,
        method: `Start fusion: ${item.kind}`,
      })),
      debug: {
        ...baseResult.debug,
        detectionMethod: "Fused lane-light, final-beep, and motion evidence",
        laneEvidence: laneAssociation.audit,
        laneAssociationTime: laneAssociation.associationTime,
        audioSearchHintTime: audioStart.searchHintTime,
        audioConfidence: audioStart.confidence,
        audioTimingWindow: audioStart.timingWindow,
        audioChannelRecovery: audioStart.channelRecovery,
        detailRecovery: automaticLight.detailRecovery,
        selectedCandidateTime: decision.rawTime,
        selectedCandidateReason: decision.reason,
        detectedRawTime: decision.rawTime,
      },
    };
    return {
      decision,
      automaticStart,
      audioReason: audioStart.reason,
      analysisBodyZone,
      analysisLightZone,
      analysisLightCalibration,
      analysisLaneCandidates,
      discoveredStartLane,
      laneEvidenceRunKey: decision.rawTime === undefined ? null : laneRunContextKey({
        source: laneEvidenceSource,
        acceptedStart: Math.max(0, roundTime(decision.rawTime + startSignalOffset)),
        trustedBodyZone,
      }),
    };
  }

  function commitAcceptedStartContext(context: PendingAutomaticAnalysisContext, acceptedStart: number) {
    setAnalysisBuild(APP_BUILD);
    automaticLaneCandidatesRef.current = context.analysisLaneCandidates ?? [];
    const trustedBodyZone = zones.startBody && !zones.startBody.label.startsWith("Automatic lane") ? zones.startBody : undefined;
    automaticLaneRunContextRef.current = automaticLaneCandidatesRef.current.length
      ? laneRunContextKey({ source: videoRef.current?.src ?? "", acceptedStart, trustedBodyZone }) : null;
    const lane = context.discoveredStartLane;
    if (!lane) return;
    setZones(current => ({ ...current, startLight: lane.zone }));
    setStartLightCalibration(lane.calibration);
    setStartDetectionProfile("calibrated");
    setCalibrationStatus(`Verified ${lane.label} near ${Math.round(((lane.zone.x1 + lane.zone.x2) / 2) * 100)}% across and ${Math.round(((lane.zone.y1 + lane.zone.y2) / 2) * 100)}% down the frame.`);
  }

  async function locateVisibleRouteHolds(
    startRawTime: number,
    endRawTime: number,
    calibration: NonNullable<BiomechanicsSession["calibration"]>,
    signal?: AbortSignal,
    identityZoneOverride?: NormalizedZone,
  ): Promise<RouteAlignmentResult> {
    const video = videoRef.current;
    if (!video) {
      throw new Error("Load the video before locating route holds.");
    }
    const duration = Math.max(0.001, endRawTime - startRawTime);
    const fractions = [0.04, 0.19, 0.36, 0.53, 0.7, 0.86, 0.96];
    const frames: ImageData[] = [];
    for (const fraction of fractions) {
      if (signal?.aborted) {
        throw new PoseAnalysisCancelledError();
      }
      const time = clamp(startRawTime + duration * fraction, 0, Math.max(0, video.duration - 0.001));
      await seekTo(video, time);
      frames.push(captureVideoPixels(video).imageData);
    }
    const { result } = alignStandardSpeedRouteWithFallback(frames, calibration, {
      startBodyZone: identityZoneOverride ?? zones.startBody,
    });
    setRouteAlignment(result);
    return result;
  }

  async function auditAutomaticStartCandidate(
    video: HTMLVideoElement,
    acceptedStart: number,
    analysisBodyZone?: NormalizedZone,
    signal?: AbortSignal,
  ) {
    const movement = await detectFirstMovement({
      video,
      zone: analysisBodyZone,
      startSignalRawTime: acceptedStart,
      signal,
      sensitivity: movementSensitivity,
      movementDefinition: firstMovementDefinition,
      committedLaunchMinDelay,
    });
    if (signal?.aborted) {
      throw new PoseAnalysisCancelledError();
    }
    const bodyAudit = assessAutomaticStartBodyAudit(movement, acceptedStart);
    const beforeTime = Math.max(0, acceptedStart - 0.18);
    const afterTime = Math.min(Math.max(0, video.duration - 0.001), acceptedStart + 0.18);
    await seekTo(video, beforeTime);
    const before = captureVideoPixels(video).imageData;
    await seekTo(video, afterTime);
    const after = captureVideoPixels(video).imageData;
    if (signal?.aborted) {
      throw new PoseAnalysisCancelledError();
    }
    const scene = assessSceneContinuity(before, after);
    const sceneSafe = !scene.assessable || scene.continuous;
    return {
      movement,
      safeToAutoAccept: bodyAudit.safeToAutoAccept && sceneSafe,
      reason: !sceneSafe ? scene.reason : bodyAudit.reason,
      bodyAudit,
      scene,
    };
  }

  /**
   * Read the whole climb from the lane's own light. Returns null when frames
   * could not be read, so the older cue-by-cue search can still try.
   */
  async function measureLaneClock(video: HTMLVideoElement, own: { start?: number; finish?: number }, signal?: AbortSignal, onStatus = setAutoAnalysisStatus as (message: string) => void):
    Promise<{ decision: LaneClockDecision; frames: number } | null> {
    const file = videoFileRef.current;
    // ?timing=cues forces the older search, to test or compare it on a wall that has lights.
    if (!file || new URLSearchParams(location.search).get("timing") === "cues") return null;
    const body = zones.startBody && !zones.startBody.label.startsWith("Automatic lane") ? zones.startBody : undefined;
    const climber = body && { x: body.x1, y: body.y1, width: body.x2 - body.x1, height: body.y2 - body.y1 };
    const startWindow = startWindowChosenRef.current
      ? { start: startSearchStart, end: startSearchEnd > startSearchStart ? startSearchEnd : video.duration } : undefined;
    try {
      const { analyzeLaneClock } = await import("./lib/laneClock/analyzeLaneClock");
      const result = await analyzeLaneClock(file, {
        signal, startWindow, climber,
        onProgress: (stage, fraction) => onStatus(stage === "fit"
          ? "Matching the lane lights to your climb…"
          : `Reading every frame for the lane lights: ${Math.round(fraction * 100)}/100…`),
      });
      return {
        decision: chooseLaneClock(result, { climber, officialTotalSeconds: Number(officialTotalTime) || undefined,
          ownStart: own.start === undefined ? undefined : own.start - startSignalOffset, ownFinish: own.finish }),
        frames: result.frameCount,
      };
    } catch (error) {
      if (signal?.aborted) throw new PoseAnalysisCancelledError();
      console.warn("Lane clock unavailable; using the cue search instead", error);
      return null;
    }
  }

  /** Start beeps or horn plus a visible launch, for walls without a lane light. Null when it declines. */
  async function estimateStart(video: HTMLVideoElement, signal: AbortSignal): Promise<EstimatedClimbStart | null> {
    const file = videoFileRef.current;
    if (!file || new URLSearchParams(location.search).get("timing") === "cues") return null;
    const startWindow = startWindowChosenRef.current
      ? { start: startSearchStart, end: startSearchEnd > startSearchStart ? startSearchEnd : video.duration } : undefined;
    try {
      const [{ analyzeClimbEstimate }, { climbStartDetection }] = await Promise.all([
        import("./lib/climbEstimate/analyzeClimbEstimate"), import("./lib/climbEstimate/climbStartDetection")]);
      const estimate = await analyzeClimbEstimate(file, { signal, startWindow,
        onProgress: stage => setAutoAnalysisStatus(stage === "listen" ? "Listening for the start beeps…" : "Checking that a climber leaves the ground after the start sound…") });
      const detection = climbStartDetection(estimate, estimate.frameCount), climber = estimate.start?.climber;
      return detection && { detection, climber: climber && { ...climber, id: "startBody", label: AUTOMATIC_BODY_ZONE_LABEL } };
    } catch (error) {
      if (signal.aborted) throw new PoseAnalysisCancelledError();
      console.warn("Climb estimate unavailable; using the cue search instead", error);
      return null;
    }
  }

  /** Official times on wall clocks that stopped after this start. Never worth failing an analysis for. */
  async function readWallClocks(start: number, signal: AbortSignal): Promise<SeenClock[]> {
    const file = videoFileRef.current;
    if (!file || Number(officialTotalTime) > 0 || new URLSearchParams(location.search).get("timing") === "cues") return [];
    try {
      const { analyzeWallClock } = await import("./lib/wallClock/analyzeWallClock");
      return await analyzeWallClock(file, { start, signal, onProgress: fraction => setAutoAnalysisStatus(`Looking for a wall clock with your time: ${Math.round(fraction * 100)}/100…`) });
    } catch (error) {
      if (signal.aborted) throw new PoseAnalysisCancelledError();
      console.warn("Wall clock could not be read", error);
      return [];
    }
  }

  /** The start and the official time are both known now, so the finish follows. With null, no clock was the user's. */
  function takeWallClock(clock: SeenClock | null) {
    if (!wallClocks || videoAnalysisRunning) return;
    if (clock) setOfficialTotalTime(clock.seconds.toFixed(clock.decimals));
    void runAutomaticAnalysis({ wallClock: clock, estimate: wallClocks.estimate });
  }

  /** The user said which climb is theirs, so this one replaces whatever was there. */
  function takeLaneChoice(clock: LaneClock) {
    if (laneChoice && !videoAnalysisRunning) void runAutomaticAnalysis({ clock, frames: laneChoice.frames });
  }

  async function runAutomaticAnalysis(choice?: { clock: LaneClock; frames: number } | { wallClock: SeenClock | null; estimate?: EstimatedClimbStart }) {
    const picked = choice && "clock" in choice ? choice : undefined, onWall = choice && "wallClock" in choice ? choice : undefined;
    const video = videoRef.current;
    if (!video || !metadata?.metadataLoaded) {
      setAutoAnalysisStatus("Load a video and wait for its metadata first.");
      return;
    }
    const requestedScope = analysisScope;
    setActiveAnalysisScope(requestedScope);

    // Preflight may replace lane calibration and clear its old Finish/COM.
    // Until a replacement Start commits, cancellation must restore the whole
    // prior evidence context rather than leave half of the old analysis gone.
    const previousContext = pendingAutomaticContextRef.current;
    const previousLaneCandidates = automaticLaneCandidatesRef.current;
    const previousLaneRunContext = automaticLaneRunContextRef.current;
    const hadPreviousAnalysis = timestamps.some(marker => marker.rawTime !== null) || Boolean(startResult || finishResult || biomechanics.result);
    const restorePreviousAnalysis = () => {
      setAnalysisBuild(analysisBuild);
      setTimestamps(timestamps);
      setZones(zones);
      setStartLightCalibration(startLightCalibration);
      setStartDetectionProfile(startDetectionProfile);
      setCalibrationStatus(calibrationStatus);
      setBiomechanics(biomechanics);
      setRouteAlignment(routeAlignment);
      setStartResult(startResult);
      setSuggestedStartRawTime(suggestedStartRawTime);
      setStartReviewNeeded(startReviewNeeded);
      setMovementResult(movementResult);
      setMovementPreviewFrames(movementPreviewFrames);
      setFinishResult(finishResult);
      setFinishStatus(finishStatus);
      setStartEvidenceStatus(startEvidenceStatus);
      setLaneConcern(laneConcern);
      setWallClocks(wallClocks);
      if (onWall) setOfficialTotalTime(officialTotalTime);
      setHold10SecondPass(hold10SecondPass);
      setSecondPassStatus(secondPassStatus);
      setTimestampReview(timestampReview);
      pendingAutomaticContextRef.current = previousContext;
      automaticLaneCandidatesRef.current = previousLaneCandidates;
      automaticLaneRunContextRef.current = previousLaneRunContext;
    };
    // Times the user set or checked survive a rerun, unless they just picked another climb.
    const ownTime = (id: TimestampMarker["id"]) => {
      const marker = getTimestamp(timestamps, id);
      return !picked && isUserMarker(marker) ? marker.rawTime : undefined;
    };
    const ownStart = ownTime("startSignal"), ownFinish = ownTime("finishPad");
    let startReplacementCommitted = false;
    closeTimestampReview();
    setLaneChoice(null);
    setWallClocks(null);
    setLaneConcern(null);
    const abortController = new AbortController();
    analysisRuns.automatic = abortController;
    setAutoAnalysisRunning(true);
    setAutoAnalysisStatus("Finding the start signal…");
    setStartEvidenceStatus("");
    setStartResult(null);
    setSuggestedStartRawTime(null);
    setStartReviewNeeded(false);
    setMovementResult(null);
    setFinishResult(null);
    setFinishStatus("");
    setMovementPreviewFrames({});
    setRouteAlignment(null);
    pendingAutomaticContextRef.current = null;
    let reviewSeekTarget: number | null = null;

    try {
      await runWithVideoRestore(
        video,
        async () => {
          const measured = onWall ? null : picked ? { decision: { kind: "accept" as const, clock: picked.clock }, frames: picked.frames }
            : await measureLaneClock(video, { start: ownStart, finish: ownFinish }, abortController.signal);
          if (abortController.signal.aborted) throw new PoseAnalysisCancelledError();
          const trustedBodyZone = zones.startBody && !zones.startBody.label.startsWith("Automatic lane") ? zones.startBody : undefined;
          const lane = measured?.decision;
          if (lane?.kind === "choose" || lane?.kind === "disagrees") {
            // Only the user can settle this, so nothing is replaced until they do.
            restorePreviousAnalysis();
            if (lane.kind === "choose") setLaneChoice({ ...lane, frames: measured!.frames });
            setAutoAnalysisStatus(`${lane.reason}${hadPreviousAnalysis ? " Your previous analysis was kept." : ""}`);
            return;
          }
          if (measured && lane?.kind === "accept") {
            const { clock } = lane, { frames } = measured;
            const start = laneClockDetection(clock, "start", frames), finish = laneClockDetection(clock, "finish", frames);
            const acceptedStart = ownStart ?? Math.max(0, roundTime(start.rawTime! + startSignalOffset));
            const finishRawTime = ownFinish ?? finish.rawTime!;
            const lightZone: NormalizedZone = { ...start.debug.normalizedZone!, id: "startLight" };
            startReplacementCommitted = true;
            setAnalysisBuild(APP_BUILD);
            if (picked) setTimestamps(current => clearMarkerTimestamp(current, "startSignal"));
            if (ownStart === undefined) acceptTimestamp("startSignal", acceptedStart, "Start light detection", start.confidence, {
              detectedRawTime: start.rawTime, offsetApplied: startSignalOffset, note: start.reason,
              observationIntervalSeconds: start.observationIntervalSeconds,
            });
            setStartResult(start);
            setStartEvidenceStatus(start.reason);
            if (clock.confidence !== "High") setLaneConcern(clock.concerns[0] ?? null);
            // A calibration belongs to the light it was sampled from.
            setZones(current => ({ ...current, startLight: lightZone }));
            setStartLightCalibration({});
            setStartDetectionProfile("auto");
            setFinishResult(finish);
            if (ownFinish === undefined) acceptTimestamp("finishPad", finishRawTime, "Finish light detection", finish.confidence, {
              detectedRawTime: finish.rawTime, note: finish.reason, observationIntervalSeconds: finish.observationIntervalSeconds,
            });
            setFinishStatus(ownFinish === undefined ? `Finish light at ${finishRawTime.toFixed(3)}s.`
              : `Kept your finish at ${ownFinish.toFixed(3)}s. The lane light changed at ${finish.rawTime!.toFixed(3)}s.`);
            await continueAutomaticAnalysisAfterStart(video, acceptedStart,
              { analysisScope: requestedScope, analysisBodyZone: resolveAnalysisBodyZone(trustedBodyZone, lightZone), analysisLightZone: lightZone },
              "Automatically accepted.", abortController.signal, undefined,
              { rawTime: finishRawTime, zone: lightZone, calibration: {}, confidence: finish.confidence, accepted: true });
            return;
          }
          const keptFinish = (start: number): AutomaticFinishOutcome | undefined => ownFinish !== undefined && ownFinish > start + 0.001
            ? { rawTime: ownFinish, zone: zones.finishLight ?? zones.startLight, calibration: startLightCalibration, confidence: "Medium", accepted: true }
            : undefined;
          if (lane?.kind === "none" && lane.reason === OWN_TIMES_DISAGREE) setLaneConcern(OWN_TIMES_DISAGREE);
          /** The finish on the wall clock the user picked, or a question about the clocks found. */
          const wallFinish = async (start: number, estimate?: EstimatedClimbStart): Promise<AutomaticFinishOutcome | "ask" | undefined> => {
            if (!onWall) {
              const clocks = await readWallClocks(start, abortController.signal);
              if (!clocks.length) return undefined;
              setWallClocks({ clocks, estimate });
              setAutoAnalysisStatus("The start is set. Choose your time from the wall clock to finish.");
              return "ask";
            }
            if (!onWall.wallClock) return undefined;
            const { seconds, decimals, seen } = onWall.wallClock, shown = seconds.toFixed(decimals), rawTime = roundTime(start + seconds);
            acceptTimestamp("finishPad", rawTime, "Official total time", "Medium", { note: `The wall clock shows ${shown} s. It was read from the frame at ${seen.time.toFixed(2)} s and confirmed by you.` });
            setFinishStatus(`Finish from the wall clock: ${shown} s after the start.`);
            return { rawTime, zone: zones.finishLight ?? zones.startLight, calibration: startLightCalibration, confidence: "Medium", accepted: true };
          };
          if (ownStart !== undefined) {
            // No lane light agrees, but the user already knows when the climb started.
            startReplacementCommitted = true;
            setAnalysisBuild(APP_BUILD);
            const finish = keptFinish(ownStart) ?? await wallFinish(ownStart);
            if (finish === "ask") return;
            await continueAutomaticAnalysisAfterStart(video, ownStart,
              { analysisScope: requestedScope, analysisBodyZone: resolveAnalysisBodyZone(trustedBodyZone, zones.startLight),
                analysisLightZone: zones.startLight, analysisLightCalibration: startLightCalibration },
              "Automatically detected from your own start.", abortController.signal, undefined, finish);
            return;
          }
          const estimate = onWall?.estimate ?? await estimateStart(video, abortController.signal);
          if (estimate) {
            const { detection: estimated, climber } = estimate;
            const acceptedStart = Math.max(0, roundTime(estimated.rawTime! + startSignalOffset));
            startReplacementCommitted = true;
            setAnalysisBuild(APP_BUILD);
            acceptTimestamp("startSignal", acceptedStart, "Fused start detection", estimated.confidence,
              { detectedRawTime: estimated.rawTime, offsetApplied: startSignalOffset, note: estimated.reason });
            setStartResult(estimated);
            setStartEvidenceStatus(estimated.reason);
            const finish = keptFinish(acceptedStart) ?? await wallFinish(acceptedStart, estimate);
            if (finish === "ask") return;
            await continueAutomaticAnalysisAfterStart(video, acceptedStart,
              { analysisScope: requestedScope, analysisBodyZone: resolveAnalysisBodyZone(trustedBodyZone, zones.startLight) ?? climber,
                analysisLightZone: zones.startLight, analysisLightCalibration: startLightCalibration },
              "Start estimated from the start sound.", abortController.signal, undefined, finish);
            return;
          }
          const laneNote = lane?.kind === "none" ? ` Lane light: ${lane.reason}` : "";
          if (lane) setAutoAnalysisStatus("No clear lane light. Looking for the start another way…");
          const {
            decision,
            automaticStart,
            audioReason,
            analysisBodyZone,
            analysisLightZone,
            analysisLightCalibration,
            analysisLaneCandidates,
            discoveredStartLane,
            laneEvidenceRunKey,
          } = await gatherFusedStartEvidence(
            video,
            abortController.signal,
            setAutoAnalysisStatus,
          );
          setStartEvidenceStatus(`${decision.reason} Audio: ${audioReason}${laneNote}`);
          if (!decision.found || decision.rawTime === undefined || !automaticStart) {
            restorePreviousAnalysis();
            setStartEvidenceStatus(`${decision.reason} Audio: ${audioReason}${laneNote}`);
            setStartReviewNeeded(true);
            setAutoAnalysisStatus(`Start could not be confirmed. Review the video, then open the marker editor to set the exact frame.${hadPreviousAnalysis ? " Your previous analysis was kept." : ""}`);
            return;
          }
          setStartResult(automaticStart);
          if (!decision.autoAccept) {
            restorePreviousAnalysis();
            closeTimestampReview();
            setStartResult(automaticStart);
            setStartEvidenceStatus(`${decision.reason} Audio: ${audioReason}${laneNote}`);
            pendingAutomaticContextRef.current = {
              analysisScope: requestedScope,
              analysisBodyZone,
              analysisLightZone,
              analysisLightCalibration,
              analysisLaneCandidates,
              discoveredStartLane,
              laneEvidenceRunKey,
            };
            setSuggestedStartRawTime(decision.rawTime);
            reviewSeekTarget = decision.rawTime;
            setAutoAnalysisStatus(
              `Start evidence needs review at ${decision.rawTime.toFixed(3)}s. Open “Review suggested start,” step to the exact frame, then accept the frame on screen.${hadPreviousAnalysis ? " Your previous analysis is kept until a replacement Start is accepted." : ""}`,
            );
            return;
          }

          const acceptedStart = Math.max(0, roundTime(decision.rawTime + startSignalOffset));
          setAutoAnalysisStatus("Start cues found. Verifying that the selected athlete launches after them…");
          const startAudit = await auditAutomaticStartCandidate(
            video,
            acceptedStart,
            analysisBodyZone,
            abortController.signal,
          );
          const preflightMovement = startAudit.movement;
          setStartResult({
            ...automaticStart,
            debug: { ...automaticStart.debug, sceneContinuity: startAudit.scene, startBodyAudit: startAudit.bodyAudit },
          });
          // Motion still validates Start in both scopes. Publishing this result
          // also schedules preview seeks, so only the full workflow publishes it.
          if (requestedScope === "full") setMovementResult(preflightMovement);
          setStartEvidenceStatus(`${decision.reason} ${startAudit.reason} Audio: ${audioReason}${laneNote}`);
          if (!startAudit.safeToAutoAccept) {
            restorePreviousAnalysis();
            closeTimestampReview();
            setStartResult({ ...automaticStart, debug: { ...automaticStart.debug, sceneContinuity: startAudit.scene, startBodyAudit: startAudit.bodyAudit } });
            if (!hadPreviousAnalysis && requestedScope === "full") setMovementResult(preflightMovement);
            setStartEvidenceStatus(`${decision.reason} ${startAudit.reason} Audio: ${audioReason}${laneNote}`);
            pendingAutomaticContextRef.current = {
              analysisScope: requestedScope,
              analysisBodyZone,
              analysisLightZone,
              analysisLightCalibration,
              analysisLaneCandidates,
              discoveredStartLane,
              laneEvidenceRunKey,
            };
            setSuggestedStartRawTime(decision.rawTime);
            reviewSeekTarget = decision.rawTime;
            setAutoAnalysisStatus(
              `Start cues need review before the timestamp can be accepted. ${startAudit.reason}${hadPreviousAnalysis ? " Your previous analysis is kept until a replacement Start is accepted." : ""}`,
            );
            return;
          }
          startReplacementCommitted = true;
          acceptTimestamp(
            "startSignal",
            acceptedStart,
            startSourceForResult(automaticStart),
            automaticStart.confidence,
            {
              detectedRawTime: decision.rawTime,
              offsetApplied: startSignalOffset,
              note: `Automatically accepted by Quick Analyze. ${automaticStart.reason}`,
              observationIntervalSeconds: automaticStart.observationIntervalSeconds,
            },
          );

          commitAcceptedStartContext({ analysisLaneCandidates, discoveredStartLane }, acceptedStart);
          pendingAutomaticContextRef.current = null;
          await continueAutomaticAnalysisAfterStart(
            video,
            acceptedStart,
            { analysisScope: requestedScope, analysisBodyZone, analysisLightZone, analysisLightCalibration, analysisLaneCandidates, discoveredStartLane },
            "Automatically accepted by Quick Analyze.",
            abortController.signal,
            preflightMovement,
            keptFinish(acceptedStart),
          );
        },
        "Quick Analyze finished. Video restored to its previous position.",
        "Quick Analyze",
      );
      if (reviewSeekTarget !== null) {
        jumpTo(reviewSeekTarget);
      }
    } catch (error) {
      if (!startReplacementCommitted) restorePreviousAnalysis();
      if (error instanceof PoseAnalysisCancelledError || abortController.signal.aborted) {
        setAutoAnalysisStatus(startReplacementCommitted
          ? "Analysis cancelled. Completed stages remain on screen; unfinished stages may need another run."
          : hadPreviousAnalysis ? "Analysis cancelled. The previous analysis was restored because no replacement Start was committed."
            : "Analysis cancelled.");
      } else {
        setAutoAnalysisStatus(`${error instanceof Error ? `Quick Analyze stopped: ${error.message}` : "Quick Analyze stopped."}${!startReplacementCommitted && hadPreviousAnalysis ? " The previous analysis was restored." : ""}`);
      }
    } finally {
      analysisRuns.automatic = null;
      setAutoAnalysisRunning(false);
      setBiomechanicsRunning(false);
    }
  }

  async function detectAndMaybeAcceptFirstMovement(
    video: HTMLVideoElement,
    acceptedStart: number,
    notePrefix: string,
    signal?: AbortSignal,
    zoneOverride?: NormalizedZone,
    precomputed?: FirstMovementDetectionResult,
    finishRawTime?: number,
  ): Promise<boolean> {
    const automaticMovement = precomputed ?? await detectFirstMovement({
      video,
      zone: zoneOverride ?? zones.startBody,
      startSignalRawTime: acceptedStart,
      signal,
      sensitivity: movementSensitivity,
      movementDefinition: firstMovementDefinition,
      committedLaunchMinDelay,
    });
    if (signal?.aborted) {
      throw new PoseAnalysisCancelledError();
    }
    const finalRawTime = automaticMovement.rawTime === undefined
      ? Number.NaN
      : roundTime(automaticMovement.rawTime + firstMovementOffset);
    const correctedTimeOutOfRange = automaticMovement.rawTime !== undefined && (
      finalRawTime < acceptedStart + 0.1 - 1e-6 ||
      finalRawTime > video.duration + 0.001 ||
      (Number.isFinite(finishRawTime) && finalRawTime >= finishRawTime! - 0.001)
    );
    setMovementResult(correctedTimeOutOfRange ? {
      ...automaticMovement,
      reason: `${automaticMovement.reason} The configured offset moves the final marker outside the valid post-Start reaction/video range, so it requires review.`,
    } : automaticMovement);
    const accepted = canAutomaticallyAcceptMovement(
      automaticMovement,
      finalRawTime,
      acceptedStart,
      video.duration,
      finishRawTime,
    );
    if (accepted && automaticMovement.rawTime !== undefined) {
      const markerId = firstMovementDefinition === "committed" ? "committedLaunch" : "firstMovement";
      acceptTimestamp(
        markerId,
        finalRawTime,
        "Body motion detection",
        automaticMovement.confidence,
        {
          detectedRawTime: automaticMovement.rawTime,
          offsetApplied: firstMovementOffset,
          note: `${notePrefix} ${automaticMovement.reason}`,
        },
      );
    }
    return accepted;
  }

  async function continueAutomaticAnalysisAfterStart(
    video: HTMLVideoElement,
    acceptedStart: number,
    context: PendingAutomaticAnalysisContext,
    notePrefix: string,
    signal?: AbortSignal,
    preflightMovement?: FirstMovementDetectionResult,
    measuredFinish?: AutomaticFinishOutcome,
  ): Promise<void> {
    if (!measuredFinish) setAutoAnalysisStatus("Start found. Checking the verified lane light for the finish…");
    const finishAttempt = measuredFinish ?? await detectAndMaybeAcceptFinish(
      video,
      acceptedStart,
      context.analysisLightZone,
      context.analysisLightCalibration,
      notePrefix,
      signal,
      setAutoAnalysisStatus,
      context.analysisLaneCandidates,
    );
    if (finishAttempt && "identityBlocked" in finishAttempt) {
      // An entered official duration cannot choose between competing athletes.
      // Keep the shared Start, but do not publish the preflight movement result
      // or continue into official-time-bounded pose/route analysis.
      setMovementResult(null);
      setMovementPreviewFrames({});
      setAutoAnalysisStatus(finishAttempt.reason);
      return;
    }
    const automaticFinish = finishAttempt;
    // Only compatible lane hypotheses reach this point. A user-drawn body
    // zone remains authoritative over an automatic compatible-patch fallback.
    const trustedBodyZone = zones.startBody && !zones.startBody.label.startsWith("Automatic lane")
      ? zones.startBody
      : undefined;
    const analysisBodyZone = trustedBodyZone ??
      (automaticFinish?.zone ? deriveAutomaticStartBodyZone(automaticFinish.zone) : context.analysisBodyZone);
    // Persist the winning automatic lane so the result overlay and COM panel
    // use the same identity region. Automatic zones remain replaceable on the
    // next run; a genuinely user-drawn Start Body Zone stays authoritative.
    if (!trustedBodyZone && analysisBodyZone) {
      setZones((current) => ({ ...current, startBody: analysisBodyZone }));
    }

    if (context.analysisScope === "timing-only") {
      if (signal?.aborted) throw new PoseAnalysisCancelledError();
      setAutoAnalysisStatus(automaticFinish?.accepted
        ? "Start & finish analysis complete. Check the accepted times against the video. Movement, tracking, and hold splits were not run."
        : "Start found. The finish still needs you: find the frame where the climber hits the pad.");
      return;
    }

    setAutoAnalysisStatus("Start and lane identified. Detecting the first visible movement…");
    const automaticMovementAccepted = await detectAndMaybeAcceptFirstMovement(
      video,
      acceptedStart,
      notePrefix,
      signal,
      analysisBodyZone,
      preflightMovement,
      automaticFinish?.rawTime,
    );

    const officialDuration = Number(officialTotalTime);
    const poseFinishBoundary = resolveAutomaticPoseFinishBoundary({
      startRawTime: acceptedStart,
      videoDuration: video.duration,
      lightFinishRawTime: automaticFinish?.rawTime,
      lightFinishAccepted: automaticFinish?.accepted,
      officialTotalSeconds: officialDuration,
    });
    if (!poseFinishBoundary.ready || poseFinishBoundary.endRawTime === undefined) {
      setAutoAnalysisStatus(
        "Start found. Set the finish, then run the full analysis again for body tracking, splits and the replay.",
      );
      return;
    }
    const boundaryStatusNote = poseFinishBoundary.source === "official-time"
      ? ` Official time bounded analysis at ${poseFinishBoundary.endRawTime.toFixed(3)}s raw; Finish remains unaccepted until it is reviewed.`
      : "";

    let analysisWallCalibration = biomechanics.calibration;
    const savedCalibrationValidation = validateWallCalibration(analysisWallCalibration);
    if (!savedCalibrationValidation.valid || analysisWallCalibration?.source === "automatic-approximate") {
      setAutoAnalysisStatus("Timing finished. Checking that the camera stayed fixed…");
      await seekTo(video, Math.min(video.duration - 0.001, Math.max(0, acceptedStart + 0.05)));
      if (signal?.aborted) {
        throw new PoseAnalysisCancelledError();
      }
      const calibrationFrameTime = video.currentTime;
      const calibrationFrame = captureVideoPixels(video).imageData;
      await seekTo(video, Math.min(video.duration - 0.001, Math.max(0, poseFinishBoundary.endRawTime - 0.08)));
      if (signal?.aborted) {
        throw new PoseAnalysisCancelledError();
      }
      const cameraStability = assessCameraStability(calibrationFrame, captureVideoPixels(video).imageData);
      if (cameraStability.assessable && !cameraStability.stable) {
        setBiomechanics((current) => current.calibration?.source === "automatic-approximate"
          ? { ...current, calibration: undefined, result: undefined }
          : current);
        setRouteAlignment(null);
        setAutoAnalysisStatus(
          `Timing finished${automaticMovementAccepted ? ", first movement was accepted" : "; first movement needs review"}, but there is no body tracking because the camera moved.${boundaryStatusNote} ${cameraStability.reason} Prop the phone up so it stays still and tracking will work.`,
        );
        return;
      }
      setAutoAnalysisStatus("Camera looks stable. Estimating the selected 3 m wall lane for center of mass…");
      const automaticCalibration = inferAutomaticWallCalibration({
        imageData: calibrationFrame,
        frameRawTime: calibrationFrameTime,
        identityZone: analysisBodyZone,
        laneLightZone: automaticFinish?.zone ?? context.analysisLightZone,
      });
      // Without a lane light only the holds can measure the wall. The rough fallback assumes this app's usual two lanes.
      if (automaticCalibration.calibration && !automaticCalibration.calibration.holdFit && !automaticFinish?.zone && !context.analysisLightZone) {
        delete automaticCalibration.calibration;
        automaticCalibration.reason = "The 20 holds could not be matched well enough to measure this wall.";
      }
      if (automaticCalibration.calibration) {
        analysisWallCalibration = automaticCalibration.calibration;
        setBiomechanics((current) => ({
          ...current,
          calibration: automaticCalibration.calibration,
          result: undefined,
        }));
      } else if (!savedCalibrationValidation.valid || analysisWallCalibration?.source === "automatic-approximate") {
        setBiomechanics((current) => current.calibration?.source === "automatic-approximate"
          ? { ...current, calibration: undefined, result: undefined }
          : current);
        setRouteAlignment(null);
        setAutoAnalysisStatus(
          `Timing finished${automaticMovementAccepted ? ", first movement was accepted" : "; first movement needs review"}${automaticFinish && !automaticFinish.accepted ? `; finish is bounded at ${automaticFinish.rawTime.toFixed(3)}s and still needs frame review` : ""}, but body tracking needs to know where the wall is.${boundaryStatusNote} ${automaticCalibration.reason} You can mark the four corners of your lane below instead.`,
        );
        return;
      }
    }
    if (!analysisWallCalibration || !validateWallCalibration(analysisWallCalibration).valid) {
      setAutoAnalysisStatus("Timing finished, but no stable wall calibration was available for center-of-mass analysis.");
      return;
    }

    const poseEnd = poseFinishBoundary.endRawTime;
    if (poseEnd <= acceptedStart + 0.2) {
      throw new Error("The automatic pose range is too short. Check the accepted start and finish markers.");
    }

    setAutoAnalysisStatus("Timing finished. Registering the 20 visible route holds...");
    const locatedRoute = await locateVisibleRouteHolds(
      acceptedStart,
      poseEnd,
      analysisWallCalibration,
      signal,
      analysisBodyZone,
    );
    const routeSummary = locatedRoute.aligned
      ? ` Matched ${locatedRoute.diagnostics.matchedHoldIds.length} of 20 holds.${describeProjectedHolds(locatedRoute)}`
      : " Hold markers are hidden because the holds could not be matched reliably.";

    const maxSafeFps = (poseEnd - acceptedStart) * biomechanics.settings.sampleFps > 450
      ? 5
      : biomechanics.settings.sampleFps;
    const automaticSettings = {
      ...biomechanics.settings,
      sampleFps: maxSafeFps,
      // Distant top-wall joints are often real but receive lower MediaPipe
      // visibility. These remain conservative enough to require the torso and
      // three quarters of modeled body mass.
      // Upper-wall athletes can occupy only a few dozen source pixels. Keep a
      // conservative torso/70%-mass floor while allowing lower-confidence
      // distant joints to maintain the climb path.
      minVisibility: Math.min(biomechanics.settings.minVisibility, 0.2),
      minMassCoverage: Math.min(biomechanics.settings.minMassCoverage, 0.7),
    };
    setBiomechanicsRunning(true);
    setAutoAnalysisStatus("Timing finished. Following the climber and calculating center of mass…");
    try {
      const poseResult = await analyzePoseVideo({
        video,
        startRawTime: acceptedStart,
        endRawTime: poseEnd,
        settings: automaticSettings,
        calibration: analysisWallCalibration,
        identityZone: analysisBodyZone,
        signal,
        onProgress: (progress) => {
          if (progress.phase === "analyzing") {
            setAutoAnalysisStatus(`Following the climber: ${progress.processed}/${progress.total} frames…`);
          }
        },
      });
      setBiomechanics((current) => ({
        ...current,
        settings: automaticSettings,
        result: poseResult,
      }));
      await calculateHold10SecondPass(video, poseResult, analysisWallCalibration,
        resolveHold10Target({ manualZone: zones.hold10, calibration: analysisWallCalibration, visualAlignment: locatedRoute }),
        signal, setAutoAnalysisStatus);
      const selectedFrames = poseResult.metrics.selectedFrames ?? poseResult.metrics.detectedFrames;
      if (poseResult.metrics.validFrames > 0) {
        const finishReviewNote = automaticFinish && !automaticFinish.accepted
          ? ` Finish was bounded at ${automaticFinish.rawTime.toFixed(3)}s from verified light evidence and still needs frame review before it becomes an accepted time.`
          : "";
        setAutoAnalysisStatus(
          `Done. Tracked your body on ${poseResult.metrics.validFrames} of ${poseResult.metrics.requestedFrames} frames.${automaticMovementAccepted ? "" : " First movement still needs a look."}${routeSummary}${finishReviewNote}${boundaryStatusNote}`,
        );
      } else if (poseResult.metrics.detectedFrames === 0) {
        setAutoAnalysisStatus("Timing finished, but the pose scan still found no athlete. Recheck the wall corners and make the Start Body Zone surround the climber at the start.");
      } else {
        setAutoAnalysisStatus(`The athlete was tracked on ${selectedFrames} frames, but no frame had enough visible hips, knees, and shoulders for a reliable COM estimate.`);
      }
    } finally {
      setBiomechanicsRunning(false);
    }
  }

  function handleVideoLoadError(event: SyntheticEvent<HTMLVideoElement>) {
    const video = event.currentTarget;
    if (video !== videoRef.current || video.src !== previousObjectUrl.current ||
        video.currentSrc && video.currentSrc !== previousObjectUrl.current) return;
    const errorCode = video.error?.code;
    const reason = errorCode === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
      ? "This browser cannot decode the selected video format. Try an H.264 MP4 or choose another clip."
      : "The selected video could not be opened. Try choosing the file again.";
    setVideoLoadError(reason);
    setSessionStatus(reason);
    setMetadata(current => current ? { ...current, metadataLoaded: false } : null);
    setReviewFrameReady(false);
    analysisRuns.automatic?.abort();
    cancelClimberSetup();
    secondPassAbortRef.current?.abort();
    finishReviewAbortRef.current?.abort();
  }

  async function detectAndMaybeAcceptFinish(
    video: HTMLVideoElement,
    acceptedStart: number,
    lightZone: NormalizedZone | undefined,
    lightCalibration: StartLightCalibration | undefined,
    notePrefix: string,
    signal?: AbortSignal,
    onStatus?: (message: string) => void,
    laneCandidates: AnalysisLaneCandidate[] = [],
  ): Promise<AutomaticFinishOutcome | AutomaticFinishIdentityBlocked | null> {
    setAutomaticFinishReview(null);
    const trustedBodyZone = zones.startBody && !zones.startBody.label.startsWith("Automatic lane")
      ? zones.startBody : undefined;
    const hasFreshLaneEvidence = hasFreshLaneRunContext(automaticLaneRunContextRef.current,
      { source: video.src, acceptedStart, trustedBodyZone }, laneCandidates.length);
    const laneIdentity = assessFinishLaneIdentity({ lightZone, lightCalibration, acceptedStart, laneCandidates, trustedBodyZone, hasFreshLaneEvidence });
    if (laneIdentity.requiresAthleteSelection) {
      // This shared branch also handles the standalone Find Finish action.
      // Functional updates preserve a Start just committed by Quick Analyze.
      setTimestamps(clearAutomaticLaneDependentMarkers);
      setMovementResult(null);
      setMovementPreviewFrames({});
      setBiomechanics(clearAutomaticLaneBiomechanics);
      setRouteAlignment(null);
      setHold10SecondPass(null);
      setSecondPassStatus("");
      pendingAutomaticContextRef.current = null;
      setSuggestedStartRawTime(null);
      setStartReviewNeeded(false);
      // Retain the unchanged lane evidence ledger: dropping its competing
      // patches would let a second Find Finish silently bypass this guard.
      const reason = laneIdentity.reason;
      setFinishResult({ detected: false, confidence: "None", reason, threshold: 0, candidates: [],
        debug: { zoneExists: Boolean(lightZone), detectionMethod: "Finish athlete-lane identity review", framesSampled: 0,
          maxColorDistance: 0, threshold: 0, detectedCrossings: [], samples: [], failureReason: reason } });
      setFinishStatus(reason);
      onStatus?.(reason);
      return { identityBlocked: true, reason };
    }
    const officialDuration = Number(officialTotalTime);
    const expectedFinishTime = resolveOfficialFinishRawTime({
      startRawTime: acceptedStart,
      videoDuration: video.duration,
      officialTotalSeconds: officialDuration,
    });
    const candidates = laneIdentity.candidates;
    if (!candidates.length) {
      const missing = await detectFinishSignal({
        video,
        zone: undefined,
        startSignalRawTime: acceptedStart,
        calibration: {},
        expectedFinishTime,
        signal,
      });
      setFinishResult(missing);
      setFinishStatus(missing.reason);
      return null;
    }

    let bestReview: { result: StartSignalDetectionResult; candidate: AnalysisLaneCandidate; rank: number } | null = null;
    for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex += 1) {
      const candidate = candidates[candidateIndex];
      if (candidateIndex > 0) {
        onStatus?.(`The first start-verified lane had no accepted finish. Checking lane ${candidateIndex + 1} of ${candidates.length}…`);
      }
      const result = await detectFinishSignal({
        video,
        zone: candidate.zone,
        startSignalRawTime: acceptedStart,
        calibration: candidate.calibration,
        expectedFinishTime,
        signal,
        onProgress: (phase, processed, total) => {
          onStatus?.(
            `${phase === "coarse" ? "Scanning" : "Refining"} finish lane ${candidateIndex + 1}/${candidates.length}: ${processed}/${total} frames…`,
          );
        },
      });
      if (signal?.aborted) {
        throw new PoseAnalysisCancelledError();
      }
      const agreesWithOfficial = expectedFinishTime === undefined ||
        (result.rawTime !== undefined && Math.abs(result.rawTime - expectedFinishTime) <= 0.45);
      const confidenceRank = result.confidence === "High" ? 3 : result.confidence === "Medium" ? 2 :
        result.confidence === "Low" ? 1 : 0;
      const reviewRank = (result.detected ? 10 : 0) + confidenceRank + (agreesWithOfficial ? 4 : 0) -
        (expectedFinishTime !== undefined && result.rawTime !== undefined
          ? Math.min(3, Math.abs(result.rawTime - expectedFinishTime))
          : 0);
      if (!bestReview || reviewRank > bestReview.rank) {
        bestReview = { result, candidate, rank: reviewRank };
      }

      if (result.detected && result.rawTime !== undefined && result.confidence === "High" && agreesWithOfficial) {
        setFinishResult(result);
        setZones((current) => ({ ...current, startLight: candidate.zone }));
        setStartLightCalibration(candidate.calibration);
        setStartDetectionProfile("calibrated");
        automaticLaneCandidatesRef.current = finishLaneEvidenceAfterScan(laneIdentity.pool, candidate, hasFreshLaneEvidence);
        acceptTimestamp("finishPad", result.rawTime, "Finish light detection", result.confidence, {
          observationIntervalSeconds: result.observationIntervalSeconds,
          detectedRawTime: result.rawTime,
          note: `${notePrefix} ${result.reason}`,
        });
        const fallbackNote = candidateIndex > 0
          ? ` The initially selected lane had no valid finish, so ClimbIQ matched the other start-verified lane.`
          : "";
        setFinishStatus(
          `Finish accepted automatically at ${result.rawTime.toFixed(3)}s from the first verified return-color flash.${fallbackNote} ${result.reason}`,
        );
        return {
          rawTime: result.rawTime,
          zone: candidate.zone,
          calibration: candidate.calibration,
          confidence: result.confidence,
          accepted: true,
        };
      }
    }

    const review = bestReview!;

    // Angled phone recordings make the lower start sensor tiny and unreliable
    // after the athlete climbs away from it. When no lower-lane reversal is
    // strong enough to accept, independently search the broad upper band of
    // that same lane for the finish timing indicator. The upper search discovers
    // its own fixed patch, so perspective does not require the top and bottom
    // lights to share one x coordinate.
    // Keep this fallback anchored to the preferred start lane. A weak lower
    // review candidate in another lane is not strong enough evidence to switch
    // athlete identity before searching the angled upper wall.
    const upperLaneCandidate = candidates[0];
    onStatus?.("The lower lane light did not verify a finish. Searching the angled upper timing indicators…");
    const { detectTopFinishSignal } = await import("./lib/detectTopFinishSignal");
    const upperFinish = await detectTopFinishSignal({
      video,
      startSignalRawTime: acceptedStart,
      laneHintZone: upperLaneCandidate.zone,
      expectedFinishTime,
      signal,
      onProgress: (phase, processed, total) => {
        onStatus?.(
          `${phase === "coarse" ? "Scanning upper timing indicators" : "Refining upper finish"}: ${processed}/${total} frames…`,
        );
      },
    });
    if (signal?.aborted) {
      throw new PoseAnalysisCancelledError();
    }
    const upperAgreesWithOfficial = expectedFinishTime === undefined ||
      (upperFinish.result.rawTime !== undefined && Math.abs(upperFinish.result.rawTime - expectedFinishTime) <= 0.45);
    if (!(upperFinish.result.detected && upperFinish.result.rawTime !== undefined && upperFinish.zone &&
        upperFinish.result.confidence === "High" && upperAgreesWithOfficial)) {
      // Review-only fallback. It cannot accept timing, override a verified
      // Finish, or create a user-marked pad. Frames remain transient in memory.
      const source = video.src;
      try {
        const { scanAutomaticFinishPad } = await import("./lib/finishPadRecoveryScan");
        const recovery = await scanAutomaticFinishPad({video, startRawTime:acceptedStart,
          laneHintZone:upperLaneCandidate.zone, signal, onProgress:onStatus});
        if (signal?.aborted || video.src !== source) throw new PoseAnalysisCancelledError();
        setAutomaticFinishReview({source, start:acceptedStart, recovery});
      } catch (error) {
        if (signal?.aborted || video.src !== source) throw new PoseAnalysisCancelledError();
        // Optional close-up failure must not discard the ordinary review result.
        console.warn("Automatic finish close-up unavailable", error);
      }
    }
    if (upperFinish.result.detected && upperFinish.result.rawTime !== undefined && upperFinish.zone) {
      setFinishResult(upperFinish.result);
      setZones((current) => ({ ...current, finishLight: upperFinish.zone }));
      automaticLaneCandidatesRef.current = finishLaneEvidenceAfterScan(laneIdentity.pool, upperLaneCandidate, hasFreshLaneEvidence);
      if (upperFinish.result.confidence === "High" && upperAgreesWithOfficial) {
        acceptTimestamp("finishPad", upperFinish.result.rawTime, "Finish light detection", upperFinish.result.confidence, {
          detectedRawTime: upperFinish.result.rawTime,
          note: `${notePrefix} ${upperFinish.result.reason}`,
        });
        setFinishStatus(
          `Finish accepted automatically at ${upperFinish.result.rawTime.toFixed(3)}s from the perspective-aware upper timing indicator. ${upperFinish.result.reason}`,
        );
        return {
          rawTime: upperFinish.result.rawTime,
          // Keep the lower start-verified lane for athlete identity and wall
          // calibration; the separately saved finishLight zone is only timing.
          zone: upperLaneCandidate.zone,
          calibration: upperLaneCandidate.calibration,
          confidence: upperFinish.result.confidence,
          accepted: true,
        };
      }
      const reviewEvidenceLabel = upperFinish.result.debug.finishEvidenceKind === "physical-top-reach" ||
        upperFinish.result.debug.finishEvidenceKind === "upper-wall-presence" ? "Upper-wall motion" : "Upper timing indicator";
      setFinishStatus(
        upperAgreesWithOfficial
          ? `${reviewEvidenceLabel} suggests ${upperFinish.result.rawTime.toFixed(3)}s and needs frame review. ${upperFinish.result.reason}`
          : `${reviewEvidenceLabel} suggests ${upperFinish.result.rawTime.toFixed(3)}s, but the official-time cross-check suggests ${expectedFinishTime!.toFixed(3)}s. Review before accepting.`,
      );
      return {
        rawTime: upperFinish.result.rawTime,
        zone: upperLaneCandidate.zone,
        calibration: upperLaneCandidate.calibration,
        confidence: upperFinish.result.confidence,
        accepted: false,
      };
    }

    if (!review.result.detected && upperFinish.result.candidates?.length) {
      setFinishResult(upperFinish.result);
      setFinishStatus(upperFinish.result.reason);
      return null;
    }
    setFinishResult(review.result);
    setFinishStatus(review.result.reason);
    if (
      review.result.detected && review.result.rawTime !== undefined && expectedFinishTime !== undefined &&
      Math.abs(review.result.rawTime - expectedFinishTime) > 0.45
    ) {
      setFinishStatus(
        `Finish light suggests ${review.result.rawTime.toFixed(3)}s, but the official-time cross-check suggests ${expectedFinishTime.toFixed(3)}s. Review before accepting.`,
      );
    }
    if (review.result.detected && review.result.rawTime !== undefined) {
      automaticLaneCandidatesRef.current = finishLaneEvidenceAfterScan(laneIdentity.pool, review.candidate, hasFreshLaneEvidence);
      return {
        rawTime: review.result.rawTime,
        zone: review.candidate.zone,
        calibration: review.candidate.calibration,
        confidence: review.result.confidence,
        accepted: false,
      };
    }
    return null;
  }

  async function acceptSuggestedStart(reviewedRawTime?: number, frameTimeNote?: string, observationIntervalSeconds?: number) {
    const video = videoRef.current;
    if (suggestedStartRawTime === null) {
      return;
    }
    const source = startResult ? startSourceForResult(startResult) : "Fused start detection";
    const confidence: Confidence = startResult && startResult.confidence !== "None" ? startResult.confidence : "Medium";
    const originalSuggestedStart = Math.max(0, roundTime(suggestedStartRawTime + startSignalOffset));
    const acceptedStart = reviewedRawTime === undefined
      ? originalSuggestedStart
      : Math.max(0, roundTime(reviewedRawTime));
    const pendingContext = pendingAutomaticContextRef.current;
    const trustedBodyZone = zones.startBody && !zones.startBody.label.startsWith("Automatic lane") ? zones.startBody : undefined;
    // The suggestion usually falls partway through a frame. Accepting the frame that
    // was on screen at that moment is agreeing with it, not choosing another start.
    const agreedWithSuggestion = reviewedRawTime !== undefined && reviewedRawTime <= originalSuggestedStart &&
      originalSuggestedStart - reviewedRawTime < Math.min(0.05, observationIntervalSeconds ?? 0);
    const canContinue = canContinueSuggestedLaneRun(pendingContext?.laneEvidenceRunKey ?? null,
      originalSuggestedStart, agreedWithSuggestion ? originalSuggestedStart : reviewedRawTime, { source: video?.src ?? "", trustedBodyZone });
    acceptTimestamp("startSignal", acceptedStart, source, confidence, {
      detectedRawTime: suggestedStartRawTime,
      offsetApplied: roundTime(acceptedStart - suggestedStartRawTime),
      note: `Suggested by Quick Analyze and accepted after review. ${frameTimeNote ?? ""}`,
      frameReviewed: reviewedRawTime !== undefined, observationIntervalSeconds,
    });
    setAnalysisBuild(APP_BUILD);
    setSuggestedStartRawTime(null);
    setStartReviewNeeded(false);
    if (!canContinue || !pendingContext || !video) {
      const reason = reviewedRawTime !== undefined && reviewedRawTime !== originalSuggestedStart
        ? "The Start frame changed."
        : "The recording or climber context needs a new lane check.";
      setAutoAnalysisStatus(`Start accepted at ${acceptedStart.toFixed(3)}s. ${reason} Run the analysis again to look for a wall clock with your time, or review the finish yourself.`);
      return;
    }
    commitAcceptedStartContext(pendingContext, acceptedStart);
    setActiveAnalysisScope(pendingContext.analysisScope ?? "full");
    const abortController = new AbortController();
    analysisRuns.automatic = abortController;
    setAutoAnalysisRunning(true);
    setAutoAnalysisStatus(`Start accepted at ${acceptedStart.toFixed(3)}s. Continuing lane-specific analysis…`);
    try {
      await runWithVideoRestore(
        video,
        () => continueAutomaticAnalysisAfterStart(
          video,
          acceptedStart,
          pendingContext,
          "Automatically detected after the reviewed start was accepted.",
          abortController.signal,
        ),
        "Reviewed-start analysis finished. Video restored to its previous position.",
        "reviewed-start analysis",
      );
    } catch (error) {
      if (abortController.signal.aborted) {
        setAutoAnalysisStatus("Reviewed-start analysis cancelled. Accepted timing results were kept.");
      } else {
        setAutoAnalysisStatus(error instanceof Error ? `Reviewed-start analysis stopped: ${error.message}` : "Reviewed-start analysis stopped.");
      }
    } finally {
      pendingAutomaticContextRef.current = null;
      analysisRuns.automatic = null;
      setAutoAnalysisRunning(false);
      setBiomechanicsRunning(false);
    }
  }

  function acceptTimestamp(
    id: TimestampMarker["id"],
    rawTime: number,
    source: TimestampSource,
    confidence: Confidence,
    acceptanceMetadata?: { detectedRawTime?: number; offsetApplied?: number; note?: string; frameReviewed?: boolean; observationIntervalSeconds?: number },
  ) {
    if (id === "startSignal") {
      pendingAutomaticContextRef.current = null;
      automaticLaneCandidatesRef.current = [];
      automaticLaneRunContextRef.current = null;
      clearFinishDependents(false);
      setSuggestedStartRawTime(null);
    setStartReviewNeeded(false);
      setMovementResult(null);
      setRouteAlignment(null);
      setBiomechanics((current) => current.result ? { ...current, result: undefined } : current);
    }
    const byUser = acceptanceMetadata?.frameReviewed || source === "Manual" || source === "Official total time";
    // Quick Analyze fills in what is missing; it never replaces the user's own markers.
    const keepUserMarkers = !byUser && analysisRuns.automatic !== null;
    setTimestamps((current) => {
      if (keepUserMarkers && isUserMarker(current.find(marker => marker.id === id))) return current;
      const result = applyTimestampAcceptance(current, {
        id,
        rawTime,
        source,
        confidence,
        durationSeconds: metadata?.duration,
        detectedRawTime: acceptanceMetadata?.detectedRawTime,
        offsetApplied: acceptanceMetadata?.offsetApplied,
        note: acceptanceMetadata?.note,
        acceptanceMode: acceptanceMetadata?.frameReviewed ? "frame-review" : source === "Manual" || source === "Official total time" ? "manual-entry" : "automatic",
        observationIntervalSeconds: acceptanceMetadata?.observationIntervalSeconds,
      });
      return keepUserMarkers && id === "startSignal" ? restoreUserMarkers(result.timestamps, current, metadata?.duration) : result.timestamps;
    });
  }

  function acceptManualTimestamp(
    id: TimestampMarker["id"],
    rawTime: number,
    acceptanceMetadata?: { detectedRawTime?: number; offsetApplied?: number; note?: string; frameReviewed?: boolean; observationIntervalSeconds?: number },
  ) {
    const validation = applyTimestampAcceptance(timestamps, {
      id,
      rawTime,
      source: "Manual",
      confidence: "Medium",
      durationSeconds: metadata?.duration,
      detectedRawTime: acceptanceMetadata?.detectedRawTime,
      offsetApplied: acceptanceMetadata?.offsetApplied,
      note: acceptanceMetadata?.note,
    });
    if (!validation.accepted) {
      setTimestampStatus(validation.reason ?? "That timestamp could not be accepted.");
      return false;
    }
    setTimestampStatus("");
    acceptTimestamp(id, rawTime, "Manual", "Medium", acceptanceMetadata);
    return true;
  }

  function clearFinishDependents(clearMarker = true) {
    setFinishResult(null);
    setFinishStatus("");
    if (clearMarker) {
      clearTimestamp("finishPad");
    }
  }

  function invalidateAthleteSelection(message: string) {
    pendingAutomaticContextRef.current = null;
    automaticLaneCandidatesRef.current = [];
    automaticLaneRunContextRef.current = null;
    closeTimestampReview();
    setTimestamps(clearAthleteDependentMarkers);
    setStartResult(null);
    setSuggestedStartRawTime(null);
    setStartReviewNeeded(false);
    setStartEvidenceStatus(message);
    setMovementResult(null);
    setMovementPreviewFrames({});
    setFinishResult(null);
    setFinishStatus(message);
    setAutomaticFinishReview(null);
    setBiomechanics(clearAutomaticLaneBiomechanics);
    setRouteAlignment(null);
    setHold10SecondPass(null);
    setSecondPassStatus("");
    setAutoAnalysisStatus(message);
  }

  function invalidateStartDetectorSuggestion(message: string) {
    pendingAutomaticContextRef.current = null;
    automaticLaneCandidatesRef.current = [];
    automaticLaneRunContextRef.current = null;
    setStartResult(null);
    setSuggestedStartRawTime(null);
    setStartReviewNeeded(false);
    setMovementResult(null);
    setMovementPreviewFrames({});
    setStartEvidenceStatus("");
    const acceptedStart = getTimestamp(timestamps, "startSignal");
    const detectorDerived = DETECTOR_DERIVED_START_SOURCES.has(acceptedStart.source);
    if (detectorDerived) {
      setTimestamps((current) => clearMarkerTimestamp(current, "startSignal"));
      setFinishResult(null);
      setFinishStatus("");
      setRouteAlignment(null);
      setBiomechanics((current) => current.result ? { ...current, result: undefined } : current);
    }
    setAutoAnalysisStatus(`${message}${detectorDerived ? " Previous detector-derived Start and dependent timing were cleared." : ""}`);
  }

  function invalidateMovementSuggestion(message: string) {
    setMovementResult(null);
    setMovementPreviewFrames({});
    const hasDetectorMarker = MOVEMENT_MARKER_IDS.some((id) => getTimestamp(timestamps, id).source === "Body motion detection");
    if (hasDetectorMarker) {
      setTimestamps((current) => MOVEMENT_MARKER_IDS.reduce(
        (next, id) => getTimestamp(next, id).source === "Body motion detection"
          ? clearMarkerTimestamp(next, id)
          : next,
        current,
      ));
    }
    setAutoAnalysisStatus(`${message}${hasDetectorMarker ? " Previous detector-derived movement timing was cleared." : ""}`);
  }

  function handleStartSignalOffsetChange(value: number) {
    setStartSignalOffset(value);
    const acceptedStart = getTimestamp(timestamps, "startSignal");
    if (DETECTOR_DERIVED_START_SOURCES.has(acceptedStart.source)) {
      invalidateStartDetectorSuggestion("Start correction changed. Run the analysis again before accepting the corrected time.");
    }
  }

  function handleFirstMovementOffsetChange(value: number) {
    setFirstMovementOffset(value);
    const hasDetectorMarker = MOVEMENT_MARKER_IDS.some((id) => getTimestamp(timestamps, id).source === "Body motion detection");
    if (hasDetectorMarker) {
      setTimestamps((current) => MOVEMENT_MARKER_IDS.reduce(
        (next, id) => getTimestamp(next, id).source === "Body motion detection"
          ? clearMarkerTimestamp(next, id)
          : next,
        current,
      ));
      setAutoAnalysisStatus("Movement correction changed. Previous detector-derived movement timing was cleared; review the corrected suggestion again.");
    }
  }

  function invalidateStartLightDependents(message: string) {
    pendingAutomaticContextRef.current = null;
    automaticLaneCandidatesRef.current = [];
    automaticLaneRunContextRef.current = null;
    setStartLightCalibration({});
    setCalibrationStatus(message);
    const acceptedStart = getTimestamp(timestamps, "startSignal");
    const lightDerivedStart = acceptedStart.source === "Start light detection" || acceptedStart.source === "Fused start detection";
    if (lightDerivedStart) {
      clearTimestamp("startSignal");
      setAutoAnalysisStatus("The accepted Start used the changed light evidence, so Start and all dependent timing were cleared.");
    } else {
      invalidateStartDetectorSuggestion("Start-light evidence changed. Run the analysis again to generate a matching suggestion.");
      clearFinishDependents();
    }
  }

  function clearTimestamp(id: TimestampMarker["id"]) {
    if (id === "startSignal") {
      pendingAutomaticContextRef.current = null;
      automaticLaneCandidatesRef.current = [];
      automaticLaneRunContextRef.current = null;
      setStartResult(null);
      setSuggestedStartRawTime(null);
    setStartReviewNeeded(false);
      setMovementResult(null);
      setFinishResult(null);
      setFinishStatus("");
      setRouteAlignment(null);
      setBiomechanics((current) => current.result ? { ...current, result: undefined } : current);
    } else if (id === "finishPad") {
      setFinishResult(null);
      setFinishStatus("");
      setRouteAlignment(null);
      setBiomechanics((current) => current.result ? { ...current, result: undefined } : current);
    }
    setTimestamps((current) => clearMarkerTimestamp(current, id));
  }

  function handleOfficialTotalTimeChange(value: string) {
    const officialFinishWasAccepted = getTimestamp(timestamps, "finishPad").source === "Official total time";
    if (officialFinishWasAccepted) {
      // The marker was calculated from the previous field value, so retaining
      // it would silently display an obsolete total and stale pose range.
      clearTimestamp("finishPad");
    }
    setOfficialTotalTime(value);
    setFinishResult(null);
    setFinishStatus(officialFinishWasAccepted
      ? "The previous official-time Finish Pad was cleared. Review and accept the updated suggestion."
      : "Official-time cross-check changed. Rerun automatic finish detection if you want it compared.");
  }

  function handleStartSearchWindowChange(boundary: "start" | "end", value: number) {
    startWindowChosenRef.current = true;
    if (boundary === "start") {
      setStartSearchStart(value);
    } else {
      setStartSearchEnd(value);
    }
    invalidateStartDetectorSuggestion("Start search window changed. Run the analysis again to generate a matching suggestion.");
  }

  function setTimestampFromInput(id: TimestampMarker["id"], value: string, mode: "raw" | "climb") {
    const parsed = parseOptionalNumber(value);
    if (parsed === null) {
      if (value.trim()) {
        setTimestampStatus("Enter a valid number for the timestamp.");
      }
      return;
    }

    const startRaw = getTimestamp(timestamps, "startSignal").rawTime ?? startResult?.rawTime;
    const rawTime = mode === "climb" && startRaw !== null && startRaw !== undefined ? startRaw + parsed : parsed;
    return acceptManualTimestamp(id, rawTime);
  }

  function buildDebugReport(): DetectionDebugReport {
    return {
      videoMetadata: metadata,
      zones,
      frameSamplingTest: frameDebug,
      startSignalDetection: startResult?.debug ?? null,
      firstMovementDetection: movementResult?.debug ?? null,
      finishSignalDetection: finishResult?.debug ?? null,
      acceptedTimestamps: timestamps,
    };
  }

  async function copyDebugReport() {
    const report = JSON.stringify(buildDebugReport(), null, 2);
    try {
      await navigator.clipboard.writeText(report);
      setCopyStatus("Copied");
      window.setTimeout(() => setCopyStatus(""), 1800);
    } catch {
      setCopyStatus("Copy failed. Use the JSON download instead.");
    }
  }

  function buildDatasetExport() {
    return createSessionDataset({ session: buildSessionSnapshot(), exportBuild: APP_BUILD, exportedAt: new Date().toISOString(),
      biomechanics, effectiveBiomechanicsResult, startResult, movementResult, finishResult,
      secondPassEvidence: activeHold10SecondPass?.evidence, startEvidenceStatus, autoAnalysisStatus, finishStatus });
  }

  function buildObsidianMarkdown(dataset = buildDatasetExport()) {
    return createSessionReport(dataset, { fallbackDate: todayDateString(), startReason: startResult?.reason, movementReason: movementResult?.reason });
  }

  async function copyObsidianNote() {
    try {
      await navigator.clipboard.writeText(buildObsidianMarkdown());
      setExportStatus("Obsidian note copied.");
    } catch {
      setExportStatus("Clipboard access was blocked. Use Download report instead.");
    }
  }

  async function exportFileWithStatus(fileName: string, content: string, type: string, setStatus: (message: string) => void) {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExportBusy(true);
    setStatus(NATIVE_APP ? "Opening export options…" : "Preparing download…");
    try {
      const result = await exportTextFile(fileName, content, type);
      setStatus(exportResultMessage(result, fileName));
    } catch (error) {
      setStatus(error instanceof Error ? `Export failed: ${error.message}` : "Export failed. Your analysis is still available here.");
    } finally {
      exportingRef.current = false;
      setExportBusy(false);
    }
  }

  function downloadMarkdown() {
    const name = `${slugify(sessionName || "climbiq-attempt")}.md`;
    void exportFileWithStatus(name, buildObsidianMarkdown(), "text/markdown", setExportStatus);
  }

  async function copyDatasetJson() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(buildDatasetExport(), null, 2));
      setExportStatus("Dataset JSON copied.");
    } catch {
      setExportStatus("Clipboard access was blocked. Use Download data instead.");
    }
  }

  function downloadDatasetJson() {
    const name = `${slugify(sessionName || "climbiq-attempt")}.climbiq-dataset.json`;
    void exportFileWithStatus(name, JSON.stringify(buildDatasetExport(), null, 2), "application/json", setExportStatus);
  }

  async function chooseObsidianFolder() {
    if (!("showDirectoryPicker" in window)) {
      setExportStatus("Direct folder saving works only in supported desktop browsers. Downloads and copy buttons work everywhere.");
      return;
    }

    try {
      obsidianDirectoryHandle.current = await (window as any).showDirectoryPicker({ mode: "readwrite" });
      setObsidianFolderName(obsidianDirectoryHandle.current?.name ?? "Selected folder");
      setExportStatus("Obsidian folder selected.");
    } catch (error) {
      setExportStatus(error instanceof Error ? error.message : "Folder selection cancelled.");
    }
  }

  async function saveExportsToObsidianFolder() {
    if (!obsidianDirectoryHandle.current) {
      setExportStatus("Choose an Obsidian folder first.");
      return;
    }

    try {
      const baseName = slugify(sessionName || "climbiq-attempt");
      const dataset = buildDatasetExport();
      const markdown = buildObsidianMarkdown(dataset);
      await writeFileToDirectory(obsidianDirectoryHandle.current, `${baseName}.md`, markdown);
      await writeFileToDirectory(obsidianDirectoryHandle.current, `${baseName}.climbiq-dataset.json`, JSON.stringify(dataset, null, 2));
      setExportStatus(`Saved Markdown and JSON to ${obsidianFolderName || "selected folder"}.`);
    } catch (error) {
      setExportStatus(error instanceof Error ? error.message : "Could not save to selected folder.");
    }
  }

  function buildSessionSnapshot(id = activeSessionId ?? draftSessionId): SavedAnalysisSession {
    const existing = savedSessions.find((session) => session.id === id);
    const name = sessionName.trim() || metadata?.fileName?.replace(/\.[^/.]+$/, "") || "Untitled climb analysis";
    const now = new Date().toISOString();

    return {
      id,
      attemptLineageId: attemptLineageId ?? (existing ? resolveAttemptLineageId(existing) : id),
      analysisBuild,
      version: 1,
      name,
      climberName: climberName.trim(),
      date: attemptDate,
      location: attemptLocation.trim(),
      attemptType: attemptType.trim(),
      notes: sessionNotes.trim(),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      videoFileName: metadata?.fileName,
      videoMetadata: metadata,
      zones,
      startLightCalibration,
      settings: {
        startSearchStart,
        startSearchEnd,
        startSensitivity,
        startLightVisibility,
        startDetectionProfile,
        reactionTimeOffset,
        startSignalOffset,
        movementSensitivity,
        firstMovementDefinition,
        committedLaunchMinDelay,
        firstMovementOffset,
        officialTotalTime,
      },
      timestamps,
      splitCalculations: buildSplitMap(splitRows),
      biomechanics: compactedBiomechanics,
    };
  }

  async function persistSavedSessions(update: (current: SavedAnalysisSession[]) => SavedAnalysisSession[]): Promise<string | null> {
    try { await updateSessions(update); return null; }
    catch (error) { return error instanceof Error ? error.message : "Could not save your changes. Export the analysis to keep a backup."; }
  }

  async function saveCurrentSession() {
    if (videoAnalysisRunning) {
      setSessionStatus("Wait for the active analysis to finish before saving the session.");
      return;
    }
    const context = analysisContextRef.current;
    const requestedName = sessionName;
    const session = buildSessionSnapshot();
    const storageError = await persistSavedSessions(current => [session, ...current.filter((item) => item.id !== session.id)].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    ));
    if (storageError) {
      setSessionStatus(storageError);
      return;
    }
    if (context === analysisContextRef.current) {
      setActiveSessionId(session.id);
      setAttemptLineageId(resolveAttemptLineageId(session));
      setSessionName(current => current === requestedName ? session.name : current);
    }
    setSessionStatus(`Saved "${session.name}" locally.`);
  }

  function applySession(session: SavedAnalysisSession) {
    if (videoAnalysisRunning) {
      setSessionStatus("Wait for the active video analysis to finish before loading another session.");
      return;
    }
    analysisContextRef.current += 1;
    automaticLaneCandidatesRef.current = [];
    automaticLaneRunContextRef.current = null;
    pendingAutomaticContextRef.current = null;
    // Review callbacks capture the marker/session that opened them. Closing
    // the review prevents a frame accepted for one climb from mutating the
    // session that is about to be loaded or duplicated.
    closeTimestampReview();
    setAutomaticFinishReview(null);
    const safeVideoMetadata = sanitizeVideoMetadata(session.videoMetadata);
    const nextLineage = resolveAttemptLineageId(session);
    const compatibleCurrentVideo = Boolean(videoUrl && metadata?.metadataLoaded && safeVideoMetadata &&
      videoMetadataMatches(metadata, safeVideoMetadata) && timestampsFitVideo(session.timestamps, metadata.duration));
    const currentVideoMatches = Boolean(
      compatibleCurrentVideo && recordingLineagesRef.current.has(nextLineage),
    );
    let pendingAttachment: PendingVideoAttachment | null = null;
    if (compatibleCurrentVideo && !currentVideoMatches && previousObjectUrl.current && videoFileRef.current && metadata) {
      // Keep the decoded file available for an explicit association, while
      // withholding saved overlays/seek links from an unconfirmed recording.
      const objectUrl = previousObjectUrl.current;
      pendingAttachment = { lineageId: nextLineage, sessionName: session.name, knownLineages: [...recordingLineagesRef.current],
        prepared: { file: videoFileRef.current, metadata: { ...metadata, metadataLoaded: true }, objectUrl, previewDataUrl: "", dispose: () => URL.revokeObjectURL(objectUrl) } };
    }
    if (!currentVideoMatches) {
      if (previousObjectUrl.current) {
        if (!pendingAttachment) URL.revokeObjectURL(previousObjectUrl.current);
        previousObjectUrl.current = null;
      }
      setVideoUrl(null);
      videoFileRef.current = null;
      setCurrentTime(0);
      setCapturedFrame(null);
      setCapturedFrameRawTime(null);
      setClimberSetupStatus("");
      pendingSessionVideoMetadataRef.current = null;
      pendingVideoFileNameRef.current = null;
      recordingLineagesRef.current = new Set();
    }
    setActiveSessionId(session.id);
    setAttemptLineageId(nextLineage);
    setAnalysisBuild(session.analysisBuild);
    setSessionName(session.name);
    setClimberName(session.climberName ?? "");
    setAttemptDate(session.date || todayDateString());
    setAttemptLocation(session.location ?? "");
    setAttemptType(session.attemptType ?? "Training");
    setSessionNotes(session.notes ?? "");
    setZones(sanitizeZoneMap(session.zones));
    setStartLightCalibration(sanitizeStartLightCalibration(
      session.startLightCalibration,
      safeVideoMetadata?.duration,
    ));
    const safeSettings = sanitizeAnalysisSessionSettings(session.settings);
    setStartSearchStart(safeSettings.startSearchStart);
    setStartSearchEnd(safeSettings.startSearchEnd);
    startWindowChosenRef.current = safeSettings.startSearchStart > 0 || safeSettings.startSearchEnd !== 12 &&
      Math.abs(safeSettings.startSearchEnd - (safeVideoMetadata?.duration ?? safeSettings.startSearchEnd)) > 0.01;
    setLaneChoice(null);
    setWallClocks(null);
    setLaneConcern(null);
    setStartSensitivity(safeSettings.startSensitivity);
    setStartLightVisibility(safeSettings.startLightVisibility);
    setStartDetectionProfile(safeSettings.startDetectionProfile);
    setReactionTimeOffset(safeSettings.reactionTimeOffset);
    setStartSignalOffset(safeSettings.startSignalOffset);
    setMovementSensitivity(safeSettings.movementSensitivity);
    setFirstMovementDefinition(safeSettings.firstMovementDefinition);
    setCommittedLaunchMinDelay(safeSettings.committedLaunchMinDelay);
    setFirstMovementOffset(safeSettings.firstMovementOffset);
    setOfficialTotalTime(safeSettings.officialTotalTime);
    setTimestamps(sanitizeTimestampSequence(
      mergeTimestampDefaults(session.timestamps ?? []),
      safeVideoMetadata?.duration,
    ));
    setBiomechanics(sanitizeBiomechanicsSession(session.biomechanics));
    setRouteAlignment(null);
    pendingAutomaticContextRef.current = null;
    setStartResult(null);
    setSuggestedStartRawTime(null);
    setStartReviewNeeded(false);
    setMovementResult(null);
    setFinishResult(null);
    setFinishStatus("");
    setFrameDebug(null);
    if (!currentVideoMatches) {
      setMetadata(safeVideoMetadata);
    }
    pendingVideoAttachmentRef.current = pendingAttachment;
    setPendingVideoAttachment(pendingAttachment);
    setSessionStatus(pendingAttachment ? `Loaded "${session.name}". Confirm whether the open recording belongs to this attempt.` : currentVideoMatches
      ? `Loaded "${session.name}" with the matching local video still attached.`
      : `Loaded "${session.name}". Reupload the matching local video before running frame or pose analysis.`);
  }

  function loadSelectedSession(sessionId: string) {
    const session = savedSessions.find((item) => item.id === sessionId);
    if (session && !videoAnalysisRunning) {
      applySession(session);
      window.requestAnimationFrame(() => {
        document.getElementById("results")?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      });
    }
  }

  function detachCurrentSavedSession() {
    setActiveSessionId(null);
    setDraftSessionId(createSessionId());
  }

  function reloadSavedAttempts() {
    if (librarySaving) return;
    if (libraryConflict && activeSessionId) {
      detachCurrentSavedSession();
      setSessionStatus("Your open analysis is kept as an unsaved copy. Saving it after reload will keep the newer saved attempt too.");
    }
    reloadLibrary();
  }

  async function deleteActiveSession() {
    if (videoAnalysisRunning) {
      setSessionStatus("Wait for the active analysis to finish before deleting a session.");
      return;
    }
    if (!activeSessionId) {
      setSessionStatus("Choose a saved session before deleting.");
      return;
    }
    const context = analysisContextRef.current;
    const deletedSession = savedSessions.find(session => session.id === activeSessionId);
    const storageError = await persistSavedSessions(current => current.filter((session) => session.id !== activeSessionId));
    if (storageError) {
      setSessionStatus(storageError);
      return;
    }
    if (context === analysisContextRef.current) detachCurrentSavedSession();
    setRecentlyDeletedSession(deletedSession ?? null);
    setSessionStatus("Saved session deleted.");
    setLibraryStatus(`Deleted "${deletedSession?.name ?? "saved attempt"}". You can undo this deletion until another attempt is deleted or the app closes.`);
  }

  async function undoSessionDeletion() {
    if (!recentlyDeletedSession || videoAnalysisRunning) return;
    const removed = recentlyDeletedSession;
    const storageError = await persistSavedSessions(current => mergeSessionLibraries(current, [removed]).sessions);
    if (storageError) { setLibraryStatus(storageError); return; }
    setRecentlyDeletedSession(null);
    setLibraryStatus(`Restored "${removed.name}" to your library.`);
  }

  async function renameActiveSession() {
    if (videoAnalysisRunning) {
      setSessionStatus("Wait for the active analysis to finish before renaming the session.");
      return;
    }
    if (!activeSessionId) {
      setSessionStatus("Load a saved session before renaming.");
      return;
    }

    const nextName = sessionName.trim();
    if (!nextName) {
      setSessionStatus("Enter a session name before renaming.");
      return;
    }

    const storageError = await persistSavedSessions(current => current.map((session) =>
      session.id === activeSessionId
        ? { ...session, name: nextName, updatedAt: new Date().toISOString() }
        : session,
    ).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    if (storageError) {
      setSessionStatus(storageError);
      return;
    }
    setSessionStatus(`Renamed session to "${nextName}".`);
  }

  async function duplicateActiveSession() {
    if (videoAnalysisRunning) {
      setSessionStatus("Wait for the active analysis to finish before duplicating a session.");
      return;
    }
    const context = analysisContextRef.current;
    const source = buildSessionSnapshot();
    if (!source) {
      setSessionStatus("No session available to duplicate.");
      return;
    }

    const now = new Date().toISOString();
    const duplicate = {
      ...source,
      id: createSessionId(),
      attemptLineageId: resolveAttemptLineageId(source),
      name: `${source.name} copy`,
      createdAt: now,
      updatedAt: now,
    };
    const storageError = await persistSavedSessions(current => [duplicate, ...current].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    if (storageError) {
      setSessionStatus(storageError);
      return;
    }
    if (context === analysisContextRef.current) applySession(duplicate);
    setSessionStatus(`Duplicated "${source.name}".`);
  }

  function exportCurrentSession() {
    const session = buildSessionSnapshot();
    void exportFileWithStatus(
      `${slugify(session.name)}.climbiq-session.json`,
      JSON.stringify(session, null, 2),
      "application/json",
      setSessionStatus,
    );
  }

  function exportSessionLibrary() {
    if (savedSessions.length === 0) {
      setLibraryStatus("Save at least one analysis before exporting a library backup.");
      return;
    }

    const backup = createSessionLibraryBackup(savedSessions);
    void exportFileWithStatus(
      `climbiq-library-${todayDateString()}.json`,
      JSON.stringify(backup, null, 2),
      "application/json",
      setLibraryStatus,
    );
  }

  async function importSession(event: ChangeEvent<HTMLInputElement>) {
    if (videoAnalysisRunning || !libraryReady || librarySaving || importPendingRef.current) {
      setLibraryStatus("Wait for analysis and saved-attempt loading or saving to finish before importing.");
      event.target.value = "";
      return;
    }
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    try {
      importPendingRef.current = true;
      setImportPending(true);
      const context = analysisContextRef.current;
      const parsed = JSON.parse(await file.text());
      if (isSessionLibraryBackup(parsed)) {
        const importedSessions = parsed.sessions
          .filter(isSavedAnalysisSession)
          .map(sanitizeSavedSession);
        if (importedSessions.length === 0) {
          throw new Error("This ClimbIQ library backup does not contain any valid saved attempts.");
        }

        let merged!: ReturnType<typeof mergeSessionLibraries>;
        const storageError = await persistSavedSessions(current => {
          merged = mergeSessionLibraries(current, importedSessions);
          return merged.sessions;
        });
        if (storageError) throw new Error(storageError);
        const activeCopyWasUpdated = Boolean(activeSessionId && merged.updatedSessionIds.includes(activeSessionId));
        if (activeCopyWasUpdated && context === analysisContextRef.current) {
          // Keep an analysis already open on screen intact. Detaching it means a
          // later Save creates a separate copy instead of silently overwriting
          // the newer session that just arrived from another computer.
          detachCurrentSavedSession();
        }
        const summary = [
          `${merged.addedCount} added`,
          `${merged.updatedCount} updated`,
          `${merged.unchangedCount} already current`,
        ].join(", ");
        setLibraryStatus(`Library imported: ${summary}. Your local-only attempts were preserved.${activeCopyWasUpdated ? " The analysis already open on screen was left unchanged; load the imported copy when you are ready." : ""}`);
        setExportStatus(`Library imported: ${summary}.`);
        return;
      }

      const parsedSession = isDatasetExport(parsed) ? datasetToSavedSession(parsed) : parsed;
      if (!isSavedAnalysisSession(parsedSession)) {
        throw new Error("This file is not a ClimbIQ analysis session.");
      }

      let session = sanitizeSavedSession({
        ...parsedSession,
        id: parsedSession.id || createSessionId(),
        updatedAt: new Date().toISOString(),
      });
      const storageError = await persistSavedSessions(current => {
        session = preserveKnownAttemptLineage(current.find(item => item.id === session.id), session);
        return [session, ...current.filter(item => item.id !== session.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      });
      if (storageError) throw new Error(storageError);
      if (context === analysisContextRef.current) applySession(session);
      setSessionStatus(`Session imported. Reload the matching local video file if you want to review frames.`);
      setLibraryStatus(`Imported "${session.name}" and opened its saved results.`);
      setExportStatus(`Imported "${session.name}".`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Session import failed.";
      setSessionStatus(message);
      setLibraryStatus(message);
    } finally {
      event.target.value = "";
      importPendingRef.current = false;
      setImportPending(false);
    }
  }

  const { hasSelectedVideo, hasLoadedVideo } = getVideoUiState(videoUrl, Boolean(metadata?.metadataLoaded));
  const hasOpenAttempt = hasSelectedVideo || activeSessionId !== null || attemptLineageId !== null;
  const openSnapshot = useMemo(() => buildSessionSnapshot(), [activeSessionId, draftSessionId, attemptLineageId, analysisBuild,
    sessionName, climberName, attemptDate, attemptLocation, attemptType, sessionNotes, metadata, zones, startLightCalibration,
    startSearchStart, startSearchEnd, startSensitivity, startLightVisibility, startDetectionProfile, reactionTimeOffset,
    startSignalOffset, movementSensitivity, firstMovementDefinition, committedLaunchMinDelay, firstMovementOffset,
    officialTotalTime, timestamps, compactedBiomechanics, splitRows, savedSessions]);
  const activeSavedSession = savedSessions.find(session => session.id === activeSessionId);
  const openEditableKey = useMemo(() => savedSessionEditableKey(openSnapshot), [openSnapshot]);
  const storedEditableKey = useMemo(() => activeSavedSession ? savedSessionEditableKey(activeSavedSession) : undefined, [activeSavedSession]);
  const openBiomechanicsKey = useMemo(() => savedBiomechanicsKey(compactedBiomechanics), [compactedBiomechanics]);
  const storedBiomechanicsKey = useMemo(() => savedBiomechanicsKey(activeSavedSession?.biomechanics), [activeSavedSession?.biomechanics]);
  const openAttemptSaved = !!activeSavedSession && activeSavedSession.id === openSnapshot.id &&
    openEditableKey === storedEditableKey && openBiomechanicsKey === storedBiomechanicsKey;
  const canCompareSaved = useMemo(() => savedSessions.some(session =>
    resolveAttemptLineageId(session) !== resolveAttemptLineageId(openSnapshot) && hasComparableTiming(session)), [savedSessions, openSnapshot]);
  const practicePairSaved = useMemo(() => ["a", "b"].every(id => savedSessions.some(session =>
    practiceIdForLineage(session.attemptLineageId ?? null) === id)), [savedSessions]);
  const acceptedMovementRawTime = getTimestamp(timestamps, "firstMovement").rawTime;
  const acceptedFinish = getTimestamp(timestamps, "finishPad");
  const activeFinishRecovery = automaticFinishReview?.source === videoUrl &&
    automaticFinishReview.start === startSignalRaw ? automaticFinishReview.recovery : undefined;
  const acceptedStart = getTimestamp(timestamps, "startSignal");
  const acceptedHold10 = getTimestamp(timestamps, "hold10");
  const calculatedClimbTime =
    startSignalRaw !== null && acceptedFinish.rawTime !== null
      ? Math.max(0, acceptedFinish.rawTime - startSignalRaw)
      : null;
  const hold10PhaseSplits = calculateHold10PhaseSplits(
    acceptedStart.rawTime,
    acceptedHold10.rawTime,
    acceptedFinish.rawTime,
    acceptedHold10.confidence,
  );
  const acceptedReactionTime =
    startSignalRaw !== null && acceptedMovementRawTime !== null
      ? Math.max(0, acceptedMovementRawTime - startSignalRaw)
      : null;
  const completedWorkflowSteps = [
    hasLoadedVideo,
    startSignalRaw !== null,
    acceptedFinish.rawTime !== null,
    Boolean(effectiveBiomechanicsResult),
  ].filter(Boolean).length;
  const analysisStage = autoAnalysisRunning
    ? "Analyzing video"
    : effectiveBiomechanicsResult
      ? "Insights ready"
      : acceptedFinish.rawTime !== null
        ? "Timing ready"
        : startSignalRaw !== null
          ? "Start confirmed"
          : hasLoadedVideo
            ? "Ready to analyze"
            : "Waiting for a video";
  // Storage status and unrelated saved-attempt edits must not discard an
  // in-flight coaching request or its retry ID. The panel checks its baseline.
  const coachingSourceKey = JSON.stringify([
    videoUrl, activeSessionId ?? draftSessionId,
    sessionName.trim() || metadata?.fileName?.replace(/\.[^/.]+$/, "") || "Untitled climb analysis",
    timestamps, zones.startBody, biomechanics.result?.createdAt, biomechanics.calibration, biomechanics.settings,
  ]);
  const askingWallClock = Boolean(wallClocks) && !videoAnalysisRunning && calculatedClimbTime === null;

  // The time is shown the moment this run accepts it, while body tracking carries on.
  const tracking = autoAnalysisRunning && calculatedClimbTime !== null && finishResult?.detected === true &&
    Math.abs((finishResult.rawTime ?? Number.NaN) - acceptedFinish.rawTime!) < 0.002;

  const canReplay = !autoAnalysisRunning && Boolean(effectiveBiomechanicsResult && biomechanics.calibration);
  const openLineage = resolveAttemptLineageId(openSnapshot);
  const replayRivals = useMemo(() => savedSessions.filter(session =>
    session.biomechanics?.result && resolveAttemptLineageId(session) !== openLineage), [savedSessions, openLineage]);

  const timingConcern = laneConcern === OWN_TIMES_DISAGREE ? laneConcern : laneConcern && !isUserMarker(acceptedStart) && !isUserMarker(acceptedFinish) ? laneConcern : null;

  return (
    <main className="app-shell mobile-workflow-enabled" id="top" data-app-version={APP_VERSION}
      data-analysis-running={autoAnalysisRunning} data-analysis-scope={activeAnalysisScope}
      data-tracking={tracking || undefined}
      data-light={autoAnalysisRunning && !tracking ? "scan" : calculatedClimbTime !== null ? "done" : startSignalRaw !== null ? "run" : "go"}
      data-session-storage-state={librarySaving ? "saving" : libraryError ? "error" : libraryReady ? "ready" : "loading"}>
      <a className="skip-link" href="#upload">Skip to the timer</a>
      <div className="lane-light" aria-hidden="true" />
      <header className="site-header">
        <a className="brand" href="#top" aria-label="ClimbIQ home">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M1.5 5.5 9.3 8.6 17.8 1.5 21.6 4.4 15.9 12.2 22.5 19.4 19 22.5 11.6 15.8 4.2 21.7 1.6 18.3 7.4 12.3Z" /></svg>
          <strong>ClimbIQ</strong>
        </a>
        <nav className="site-nav" aria-label="Primary navigation">
          <a href="#upload">Timer</a>
          {canReplay && <a href="#replay">Replay</a>}
          {hasSelectedVideo && <a href="#center-of-mass">Body movement</a>}
          <a href="#saved-attempts">Saved climbs{savedSessions.length > 0 ? ` (${savedSessions.length})` : ""}</a>
        </nav>
        <span className="site-private">Videos stay on this device</span>
      </header>

      <section id="upload" className={`board${hasSelectedVideo ? " has-video" : hasOpenAttempt ? " is-saved-only" : " is-empty"}${visibleTimestampReview ? " is-reviewing" : ""}`} aria-label="Climb timer">
        {hasOpenAttempt ? <h1 className="visually-hidden">ClimbIQ analysis</h1> : <HeroWall />}
        {(videoPreparationPending || pendingVideoAttachment || videoLoadError) && <div className="board-notice">
          {videoPreparationPending && <div className="video-selection-status" role="status">
            <p>Opening the video…{hasOpenAttempt ? " Your current climb is still here." : ""}</p>
            <button type="button" onClick={cancelVideoPreparation}>Cancel opening video</button>
          </div>}
          {pendingVideoAttachment && <VideoAttachmentChoice fileName={pendingVideoAttachment.prepared.file.name}
            previewDataUrl={pendingVideoAttachment.prepared.previewDataUrl} sessionName={pendingVideoAttachment.sessionName}
            onAttach={() => resolveVideoAttachment(true)} onNewAttempt={() => resolveVideoAttachment(false)}
            onCancel={() => { clearVideoAttachment(true); setSessionStatus("Recording attachment cancelled. Your analysis is unchanged."); }} />}
          {videoLoadError && <p className="analysis-error upload-error" role="alert">{videoLoadError}</p>}
        </div>}

        <div className="board-clock">
          {hasOpenAttempt ? <section id="results" className="run-summary" aria-live="polite">
            {laneChoice && !videoAnalysisRunning ? <LanePicker choice={laneChoice} onChoose={takeLaneChoice}
              keptTime={calculatedClimbTime ?? undefined} onKeep={() => setLaneChoice(null)} />
              : wallClocks && askingWallClock ? <WallClockPicker clocks={wallClocks.clocks} onChoose={takeWallClock}
                onNone={() => takeWallClock(null)} /> : <div className="summary-primary-metric">
              <h2>{sessionName || "Climb time"}</h2>
              <TimerDigits value={calculatedClimbTime === null ? "0.000" : calculatedClimbTime.toFixed(3)}
                tone={calculatedClimbTime === null || (autoAnalysisRunning && !tracking) ? "idle" : timingConfidence(acceptedStart, acceptedFinish) === "Low" ? "unsure" : "solid"} />
              <strong className="visually-hidden">{calculatedClimbTime === null ? "—" : calculatedClimbTime.toFixed(3)}<small>{calculatedClimbTime === null ? "" : "s"}</small></strong>
            </div>}
            {calculatedClimbTime !== null && (!laneChoice || videoAnalysisRunning) && <div className={`clock-notes confidence-${timingConfidence(acceptedStart, acceptedFinish).toLowerCase()}`}>
              <p className="clock-confidence">{autoAnalysisRunning && !tracking ? "Your last time. Reading the video again."
                : `${timingConfidence(acceptedStart, acceptedFinish)} confidence${timingConfidence(acceptedStart, acceptedFinish) === "High" || timingConcern ? "" : ". Check the start and finish frames."}`}</p>
              {timingConcern && !(autoAnalysisRunning && !tracking) && <div className="clock-concern">
                <p>{timingConcern}</p>
                {hasLoadedVideo && ([["Start", acceptedStart.rawTime], ["Finish", acceptedFinish.rawTime]] as const).map(([label, rawTime]) => rawTime !== null &&
                  <button key={label} type="button" className="quiet" disabled={videoAnalysisRunning}
                    onClick={() => { jumpTo(rawTime); document.getElementById("video-review")?.scrollIntoView({ block: "nearest" }); }}>See the {label.toLowerCase()}</button>)}
              </div>}
              <p className="timing-precision-note">{finishPrecisionNote(acceptedFinish)}</p>
            </div>}
          </section> : <div className="run-summary">
            <h1><span>Film the climb.</span> <span>Get the time.</span></h1>
            <p>Your time, your splits and a replay of every move, from one phone video.</p>
          </div>}
        </div>

        <div className="board-stage">
          <label
            className={`upload-dropzone${hasSelectedVideo ? " loaded" : ""}${videoDropActive ? " drag-active" : ""}`}
            onDragEnter={handleVideoDragEnter}
            onDragOver={handleVideoDragOver}
            onDragLeave={handleVideoDragLeave}
            onDrop={handleVideoDrop}
          >
            <span className="upload-copy">
              <strong>{videoDropActive ? "Drop it here" : hasSelectedVideo ? metadata?.fileName : hasOpenAttempt ? "Add the video to see the frames" : "Add a climb video"}</strong>
              {!hasSelectedVideo && <small>{hasOpenAttempt
                ? `The saved times are all here. ${metadata?.fileName ? `Choose ${metadata.fileName}` : "Choose the original video"} to check them.`
                : "Drop it here, or choose a file."}</small>}
            </span>
            <span className="upload-action">{hasSelectedVideo ? "Replace video" : "Choose video"}</span>
            <input aria-label={hasSelectedVideo ? "Replace video" : "Choose video"} type="file" accept="video/*" onChange={handleVideoUpload} disabled={videoReplacementBlocked} />
          </label>

          {hasSelectedVideo && (
          <section id="video-review" className="video-review-card" aria-label="Video">
            <div className={`review-workspace${visibleTimestampReview ? " active" : ""}`}>
            <div className="review-player-area">
            <div className="video-viewport">
            <video
              key={videoUrl ?? "empty-video"}
              ref={videoRef}
              src={videoUrl ?? undefined}
              className="video-player"
              preload="auto"
              playsInline
              controls={!videoAnalysisRunning}
              onLoadedMetadata={handleMetadataLoaded}
              onLoadedData={handleMetadataLoaded}
              onCanPlay={handleMetadataLoaded}
              onError={handleVideoLoadError}
              onTimeUpdate={(event) => { if (!autoAnalysisRunning) setCurrentTime(event.currentTarget.currentTime); }}
              onSeeking={() => { if (timestampReview) setReviewFrameReady(false); }}
              onPlay={() => { if (timestampReview) setReviewFrameReady(false); }}
              onPause={(event) => { if (!autoAnalysisRunning) { setCurrentTime(event.currentTarget.currentTime); setReviewFrameReady(!event.currentTarget.seeking); } }}
              onSeeked={(event) => {
                // Automatic sampling owns this cursor; publish its restored
                // position once through runWithVideoRestore, not every crop.
                if (autoAnalysisRunning) return;
                setCurrentTime(event.currentTarget.currentTime);
                setReviewFrameReady(event.currentTarget.paused);
              }}
            />
            <Suspense fallback={null}>
              <PoseVideoOverlay
                result={videoUrl && metadata?.metadataLoaded ? effectiveBiomechanicsResult : undefined}
                calibration={biomechanics.calibration}
                hold10ImageOverride={hold10ImageOverride}
                alignedRouteHolds={routeAlignment?.holds.length
                  ? routeAlignment.holds.filter((hold) => Boolean(hold.observedImage) || hold.projected)
                  : undefined}
                currentTime={currentTime}
                videoWidth={metadata?.videoWidth ?? 0}
                videoHeight={metadata?.videoHeight ?? 0}
              />
            </Suspense>
              {autoAnalysisRunning && <div className="video-analysis-overlay" aria-hidden="true" />}
            </div>
          <div className="player-controls">
            <div className="transport">
            <button disabled={videoAnalysisRunning} onClick={() => stepVideo(-0.1)}>-0.10s</button>
            <button data-frame-step="previous" disabled={videoAnalysisRunning} onClick={() => nativeFrameStepsAvailable ? stepSourceFrame(-1) : stepVideo(-0.03)}
              aria-label={nativeFrameStepsAvailable ? "Previous decoded frame" : "Back 0.03 seconds (approximate)"}
              title="Uses browser-reported frame timing; variable-rate seeking depends on the decoder.">{nativeFrameStepsAvailable ? "← Frame" : "-0.03s"}</button>
            <button disabled={videoAnalysisRunning} onClick={() => (videoRef.current?.paused ? videoRef.current.play() : videoRef.current?.pause())}>
              Play / pause
            </button>
            <button data-frame-step="next" disabled={videoAnalysisRunning} onClick={() => nativeFrameStepsAvailable ? stepSourceFrame(1) : stepVideo(0.03)}
              aria-label={nativeFrameStepsAvailable ? "Next decoded frame" : "Forward 0.03 seconds (approximate)"}
              title="Uses browser-reported frame timing; variable-rate seeking depends on the decoder.">{nativeFrameStepsAvailable ? "Frame →" : "+0.03s"}</button>
            <button disabled={videoAnalysisRunning} onClick={() => stepVideo(0.1)}>+0.10s</button>
            </div>
            <span className="time-pill">Video time {currentTime.toFixed(3)}s</span>
            <input
              className="small-input review-jump-field"
              value={jumpInput}
              aria-label="Jump to raw video time"
              onChange={(event) => setJumpInput(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter" && parseOptionalNumber(jumpInput) !== null) jumpTo(Number(jumpInput)); }}
              placeholder="Seconds"
              disabled={videoAnalysisRunning}
            />
            <button className="review-jump-action" disabled={videoAnalysisRunning || parseOptionalNumber(jumpInput) === null} onClick={() => jumpTo(Number(jumpInput))}>Jump</button>
          </div>
            </div>
            {visibleTimestampReview ? <TimestampReviewPanel
            label={visibleTimestampReview.label} confidence={visibleTimestampReview.confidence}
            instruction={visibleTimestampReview.instruction}
            navigationOnly={visibleTimestampReview.navigationOnly}
            suggestedRawTime={visibleTimestampReview.suggestedRawTime} currentTime={currentTime}
            decodedRawTime={decodedReviewTime} frameStatus={framePresentation.status}
            sourceFrameDurationSeconds={decodedReviewTime !== undefined && framePresentation.status === "available" ? framePresentation.durationSeconds : undefined}
            frameReady={reviewFrameReady} busy={videoAnalysisRunning} acceptLabel={visibleTimestampReview.acceptLabel}
            onReturn={() => reviewTimestamp(visibleTimestampReview)} onAccept={acceptReviewedTimestamp}
            onClose={closeTimestampReview}
            onJumpToTime={jumpTo}
          >{reviewAcceptanceRejected && <p role="alert">{timestampStatus || "That frame was not accepted. Check the event order and choose a frame within this attempt."}</p>}
          {visibleTimestampReview.kind === "start" && displayedStartSearchWindow && <Suspense fallback={<p>Preparing audio review…</p>}><AudioStartReviewPanel
            file={videoFileRef.current} sourceKey={videoRef.current?.src ?? ""} sourceGeneration={analysisContextRef.current}
            window={displayedStartSearchWindow} busy={videoAnalysisRunning}
            isCurrentSource={(file, key, generation) => videoFileRef.current === file && videoRef.current?.src === key && analysisContextRef.current === generation}
            onInspect={time => openManualStartReviewAt(time, true)} /></Suspense>}
          {visibleTimestampReview.kind === "finish" && <Suspense fallback={<p>Preparing finish close-up…</p>}><FinishReviewPanel key={`${videoUrl}:${startSignalRaw}`}
            video={videoRef.current} currentTime={currentTime} frameReady={reviewFrameReady}
            busy={videoAnalysisRunning} scanning={finishReviewRunning} progress={finishReviewProgress}
            zone={zones.finishPad} contextZone={zones.finishLight}
            automaticRecovery={activeFinishRecovery}
            onZone={zone => setZones(current => zone ? { ...current, finishPad: zone } : omitZone(current, "finishPad"))}
            onScan={rescanMarkedFinishPad} onCancel={() => finishReviewAbortRef.current?.abort()}
            onJump={jumpTo} /></Suspense>}</TimestampReviewPanel> : null}
            </div>
            <button style={visibleTimestampReview ? { display: "none" } : undefined} disabled={videoAnalysisRunning || !hasLoadedVideo || startSignalRaw === null} onClickCapture={focusReviewOpener} onClick={openGuidedFinishReview}>Review finish / mark pad</button>
            {/fail|unavailable/i.test(videoRestoreStatus) && <p className="status-message">{videoRestoreStatus}</p>}
          </section>
          )}
          {hasLoadedVideo && metadata && (
            <div className="video-meta-line" aria-label="Loaded video details">
              <span>Ready</span>
              <span>{metadata.duration.toFixed(2)} s long</span>
              <span>{metadata.videoWidth} × {metadata.videoHeight}</span>
            </div>
          )}
        </div>

        {hasOpenAttempt && <div className="board-wall">
          {autoAnalysisRunning && !tracking ? <AnalysisWall status={autoAnalysisStatus} />
            : <WallReadout canShow={hasLoadedVideo && !videoAnalysisRunning}
              onShow={rawTime => { jumpTo(rawTime); document.getElementById("video-review")?.scrollIntoView({ block: "nearest" }); }}
              phases={hold10PhaseSplits.available ? {
                bottom: hold10PhaseSplits.startToHold10Seconds!, top: hold10PhaseSplits.hold10ToFinishSeconds!,
                slower: hold10PhaseSplits.slowerPhase === "balanced" ? null : hold10PhaseSplits.slowerPhase === "start-to-hold10" ? "bottom" : "top",
              } : undefined}
              stations={[
                { id: "finish", label: "Finish", climbTime: calculatedClimbTime, rawTime: acceptedFinish.rawTime,
                  unsure: calculatedClimbTime !== null && timingConfidence(acceptedStart, acceptedFinish) === "Low" },
                { id: "hold10", label: "Hold 10", climbTime: acceptedHold10.climbTime, rawTime: acceptedHold10.rawTime,
                  action: hasLoadedVideo && !autoAnalysisRunning && calculatedClimbTime !== null && acceptedHold10.rawTime === null
                    ? <button type="button" disabled={videoAnalysisRunning} onClickCapture={focusReviewOpener} onClick={openManualHold10Review}>Review Hold 10 contact</button> : undefined },
                { id: "move", label: "First move", climbTime: acceptedReactionTime, rawTime: acceptedMovementRawTime },
                { id: "start", label: "Start", climbTime: startSignalRaw === null ? null : 0, rawTime: startSignalRaw },
              ]} />}
        </div>}

        <div className="board-next">
          {(hasSelectedVideo || (hasOpenAttempt && calculatedClimbTime !== null)) && (!(laneChoice || askingWallClock) || videoAnalysisRunning) && <NextStepCard
            stage={!hasSelectedVideo ? "results" : !hasLoadedVideo ? "loading" : climberSetupRunning ? "preparing-climber" : tracking ? "tracking" : videoTaskRunning && (autoAnalysisRunning || calculatedClimbTime === null) ? "analyzing" : suggestedStartRawTime !== null || startReviewNeeded ? "review-start" : opposingFinishLanes ? "select-climber" : calculatedClimbTime !== null ? "results" : startSignalRaw !== null ? "review-finish" : "ready"}
            status={nextStepStatus && nextStepStatus !== autoAnalysisStatus ? nextStepStatus : undefined}
            suggestedStart={suggestedStartRawTime ?? undefined}
            saved={openAttemptSaved} canCompare={canCompareSaved}
            onCancel={climberSetupRunning ? cancelClimberSetup : undefined}
            onSelectClimber={() => { void openClimberSelection(); }}
            onChooseVideo={() => document.querySelector<HTMLInputElement>("#upload .upload-dropzone input")?.click()}
            onReview={suggestedStartRawTime !== null ? () => reviewTimestamp({
          label: "Suggested start", suggestedRawTime: Math.max(0, roundTime(suggestedStartRawTime + startSignalOffset)),
          confidence: startResult?.confidence ?? "Medium", acceptLabel: "Accept start",
          onAccept: (rawTime, frameTimeNote, observationIntervalSeconds) => { void acceptSuggestedStart(rawTime, frameTimeNote, observationIntervalSeconds); },
        }) : startReviewNeeded ? openManualStartReview : startSignalRaw !== null ? openGuidedFinishReview : undefined}
          />}
          {hasOpenAttempt && <div className={`quick-analysis-box${hasLoadedVideo && startSignalRaw === null && suggestedStartRawTime === null && !startReviewNeeded && !laneChoice ? " is-primary" : ""}`}>
            {autoAnalysisStatus && !(laneChoice && autoAnalysisStatus.startsWith(laneChoice.reason)) && <p className="status-message" aria-live="polite">{autoAnalysisStatus}</p>}
            {tracking && <TrackingProgress status={autoAnalysisStatus} />}
            {startEvidenceStatus && <details className="start-evidence"><summary>How the start was found</summary><p className="evidence-message">{startEvidenceStatus}</p></details>}
            <div className="analyze-row">
              <label className="analysis-scope"><span>Analysis</span>
                <select aria-label="Analysis scope" value={analysisScope}
                  onChange={event => setAnalysisScope(event.target.value as AnalysisScope)} disabled={videoAnalysisRunning}>
                  <option value="full">Full analysis</option>
                  <option value="timing-only">Start &amp; finish only</option>
                </select>
              </label>
              <button
                className="primary analyze-button"
                onClick={() => void runAutomaticAnalysis()}
                disabled={!hasLoadedVideo || videoAnalysisRunning}
              >
                {autoAnalysisRunning ? "Analyzing climb…" : hasLoadedVideo ? analysisScope === "timing-only" ? "Find start & finish" : "Run full analysis" : hasSelectedVideo ? "Loading video…" : "Add a video to analyze"}
              </button>
            </div>
            <div className="analyze-more">
              {autoAnalysisRunning && <button onClick={() => analysisRuns.automatic?.abort()}>Cancel</button>}
              {hasLoadedVideo && <button className="quiet" disabled={videoAnalysisRunning} onClickCapture={focusReviewOpener} onClick={openManualStartReview}>Review timing manually</button>}
            </div>
            {!autoAnalysisRunning && startReviewNeeded && displayedStartSearchWindow && startSignalRaw === null && metadata && metadata.duration > displayedStartSearchWindow.end + .5 && (
              <p className="muted">ClimbIQ searched for a start between {displayedStartSearchWindow.start.toFixed(1)} and {displayedStartSearchWindow.end.toFixed(1)}s. If yours is later, change that in Review &amp; advanced tools.</p>
            )}
          </div>}
          {(!hasOpenAttempt || practiceIdForLineage(attemptLineageId)) && <PracticeWalkthrough
            active={practiceIdForLineage(attemptLineageId)} disabled={videoAnalysisRunning || !libraryReady} canReview={hasLoadedVideo}
            saved={openAttemptSaved} holdReviewed={getTimestamp(timestamps, "hold10").acceptanceMode === "frame-review"} bothSaved={practicePairSaved}
            revealRequested={practiceRevealContext !== null && practiceRevealContext === analysisContextRef.current} onRevealHandled={() => setPracticeRevealContext(null)}
            onOpen={id => { void openPractice(id); }}
            onInspect={event => {
              const reference = practiceRecordings.find(item => item.id === practiceIdForLineage(attemptLineageId));
              if (reference) jumpTo(reference[event]);
            }}
            onReviewHold={() => {
              const reference = practiceRecordings.find(item => item.id === practiceIdForLineage(attemptLineageId));
              if (reference) reviewTimestamp({ label: "Practice Hold 10 contact", suggestedRawTime: reference.hold10,
                confidence: "High", acceptLabel: "Accept Hold 10",
                onAccept: (time, note, observationIntervalSeconds) => acceptTimestamp("hold10", time, "Manual", "High", { frameReviewed: true, observationIntervalSeconds, note }),
              });
            }}
            onSave={() => { void saveCurrentSession(); }}
          />}
          {!hasOpenAttempt && <RecordingGuide />}
        </div>
      </section>

      {canReplay && <Suspense fallback={null}>
        <ClimbReplay key={effectiveBiomechanicsResult!.createdAt} result={effectiveBiomechanicsResult!} calibration={biomechanics.calibration}
          total={calculatedClimbTime} rivals={replayRivals}
          onShowInVideo={hasLoadedVideo && !videoAnalysisRunning ? rawTime => { jumpTo(rawTime); document.getElementById("video-review")?.scrollIntoView({ block: "nearest" }); } : undefined} />
      </Suspense>}

      <div className="sheet">
        {hasOpenAttempt && (
        <Card id="save-analysis" title="Save" className="session-card">
          <div className="session-save-summary">
            <div><strong>{sessionName || "This climb"}</strong>
              <p className="muted">Saves the times and tracking on this device. Keep the video file yourself.</p>
            </div>
            <button className="primary" onClick={saveCurrentSession} disabled={videoAnalysisRunning || !libraryReady || librarySaving}>Save Session</button>
          </div>
          {sessionStatus && <p className="status-message" role="status">{sessionStatus}</p>}
          <details className="session-details">
            <summary>Name, athlete and notes</summary>
            <div className="session-details-content">
          <div className="form-grid">
            <label>
              Session name
              <input type="text" value={sessionName} onChange={(event) => setSessionName(event.target.value)} />
            </label>
            <label>
              Climber
              <input type="text" value={climberName} onChange={(event) => setClimberName(event.target.value)} placeholder="Optional" />
            </label>
            <label>
              Date
              <input type="date" value={attemptDate} onChange={(event) => setAttemptDate(event.target.value)} />
            </label>
            <label>
              Location / gym
              <input type="text" value={attemptLocation} onChange={(event) => setAttemptLocation(event.target.value)} placeholder="Optional" />
            </label>
            <label>
              Attempt type
              <input type="text" value={attemptType} onChange={(event) => setAttemptType(event.target.value)} placeholder="Training" />
            </label>
          </div>
          <label className="single-field">
            Notes
            <textarea
              value={sessionNotes}
              onChange={(event) => setSessionNotes(event.target.value)}
              placeholder="What are you trying to verify in this run?"
            />
          </label>
          <div className="button-row">
            <button onClick={renameActiveSession} disabled={videoAnalysisRunning || !activeSessionId || !libraryReady || librarySaving}>Rename Session</button>
            <button onClick={duplicateActiveSession} disabled={videoAnalysisRunning || !libraryReady || librarySaving}>Duplicate Session</button>
            <button onClick={exportCurrentSession} disabled={videoAnalysisRunning || exportBusy}>Export current session</button>
          </div>
          <div className="session-load-row">
            <select aria-label="Load saved session" value={activeSessionId ?? ""} onChange={(event) => loadSelectedSession(event.target.value)} disabled={videoAnalysisRunning || savedSessions.length === 0 || !libraryReady || librarySaving}>
              <option value="">Load saved session</option>
              {savedSessions.map((session) => (
                <option key={session.id} value={session.id}>
                  {session.name} {session.videoFileName ? `- ${session.videoFileName}` : ""}
                </option>
              ))}
            </select>
            <button onClick={deleteActiveSession} disabled={videoAnalysisRunning || !activeSessionId || !libraryReady || librarySaving}>Delete Session</button>
          </div>
            </div>
          </details>
        </Card>
        )}

        {hasSelectedVideo && (
          <>
        {(effectiveBiomechanicsResult || hold10PhaseSplits.available || routeAlignment || activeHold10SecondPass || splitRows.some(row => row.value !== null)) && (
        <Card id="splits" title="Splits" className="full splits-card">
          {effectiveBiomechanicsResult && (
            <>
              <div className={hold10Contact?.detected ? "hold-contact-summary detected" : "hold-contact-summary"}>
                <div>
                  <strong>When you reached Hold 10</strong>
                  <span>
                    {acceptedHold10.climbTime !== null
                      ? `Accepted at ${acceptedHold10.climbTime.toFixed(3)}s after start · ${acceptedHold10.source} · ${acceptedHold10.confidence} confidence`
                      : activeHold10SecondPass && startSignalRaw !== null
                        ? `About ${(activeHold10SecondPass.evidence.candidateRawTime - startSignalRaw).toFixed(1)} s after the start. Check the frames below, then confirm it.`
                      : hold10Contact?.detected && hold10Contact.climbTime !== undefined
                        ? `About ${hold10Contact.climbTime.toFixed(1)} s after the start, with the ${hold10Contact.hand} hand. Check the frame, then confirm it.`
                        : hold10HeightEstimate?.detected && hold10HeightEstimate.climbTime !== undefined
                          ? `The ${hold10HeightEstimate.hand} hand passed this height about ${hold10HeightEstimate.climbTime.toFixed(1)} s after the start.`
                          : hold10HeightEstimate?.reason ?? hold10Contact?.reason ?? (hold10Target.source === "standard-template"
                            ? "Hold 10 timing is paused until the visible route aligns or you mark a manual Hold 10 zone."
                            : "Run center-of-mass analysis to check hand contact with Hold 10.")}
                  </span>
                  {acceptedHold10.rawTime !== null
                    ? <small>Change it in the marker editor if it looks wrong.</small>
                    : hold10Target.source !== "standard-template"
                      ? <details><summary>How Hold 10 was located</summary><small>{hold10Target.reason}</small></details>
                      : <small>{hold10HeightEstimate?.detected
                        ? "This only shows the hand passing that height. Confirm the contact frame to use it."
                        : "ClimbIQ needs to see the hold itself before it times the contact."}</small>}
                </div>
                {acceptedHold10.rawTime === null && activeHold10SecondPass && (
                  <button disabled={videoAnalysisRunning} onClickCapture={focusReviewOpener} onClick={() => reviewRefinedHold10(activeHold10SecondPass.evidence.candidateRawTime)}>Review close-up evidence</button>
                )}
                {acceptedHold10.rawTime === null && !activeHold10SecondPass && hold10Contact?.detected && hold10Contact.rawTime !== undefined && (
                  <button onClickCapture={focusReviewOpener} onClick={() => reviewTimestamp({
                    label: "Detected Hold 10 hand contact",
                    suggestedRawTime: hold10Contact.rawTime!,
                    confidence: hold10Contact.confidence,
                    acceptLabel: "Set Hold 10",
                    onAccept: (rawTime, frameTimeNote, observationIntervalSeconds) => acceptTimestamp("hold10", rawTime, "Manual", "Medium", {
                      frameReviewed: true, observationIntervalSeconds,
                      detectedRawTime: hold10Contact.rawTime,
                      offsetApplied: roundTime(rawTime - hold10Contact.rawTime!),
                      note: `${hold10Contact.reason} Reviewed against the video frame. ${frameTimeNote ?? ""}`,
                    }),
                  })}>
                    Review Hold 10
                  </button>
                )}
                {acceptedHold10.rawTime === null && !activeHold10SecondPass && !hold10Contact?.detected && hold10HeightEstimate?.detected && hold10HeightEstimate.rawTime !== undefined && (
                  <button onClickCapture={focusReviewOpener} onClick={() => reviewTimestamp({
                    label: "Possible Hold 10 height passage",
                    suggestedRawTime: hold10HeightEstimate.rawTime!,
                    confidence: "Low",
                    acceptLabel: "Set Hold 10",
                    onAccept: (rawTime, frameTimeNote, observationIntervalSeconds) => acceptTimestamp("hold10", rawTime, "Manual", "Medium", {
                      frameReviewed: true, observationIntervalSeconds,
                      detectedRawTime: hold10HeightEstimate.rawTime,
                      offsetApplied: roundTime(rawTime - hold10HeightEstimate.rawTime!),
                      note: `${hold10HeightEstimate.reason} Confirmed manually against the contact frame. ${frameTimeNote ?? ""}`,
                    }),
                  })}>
                    Review possible Hold 10
                  </button>
                )}
              </div>
              {!activeHold10SecondPass && (hold10Contact?.detected || hold10HeightEstimate?.detected ||
                (hold10Target.source === "standard-template" && !routeAlignment && effectiveBiomechanicsResult.metrics.validFrames >= 3)) && (
                <div className="button-row"><button disabled={videoAnalysisRunning || !hasLoadedVideo} onClick={refineCurrentHold10}>Inspect Hold 10 more closely</button>
                  {secondPassRunning && <button onClick={() => secondPassAbortRef.current?.abort()}>Cancel closer scan</button>}
                </div>
              )}
              {secondPassStatus && <p className="status-message" role="status">{secondPassStatus}</p>}
              {finishTrimmedBiomechanics?.cutoff.source === "top-completion" && (
                <p className="status-message">
                  Tracking stops at the top, {finishTrimmedBiomechanics.cutoff.cutoffRawTime.toFixed(3)}s into the video. The way down is left out.
                </p>
              )}
            </>
          )}
          {routeAlignment && (
            <p className={routeAlignment.aligned ? "muted" : "guidance"}>
              {routeAlignment.aligned
                ? `Matched ${routeAlignment.diagnostics.matchedHoldIds.length} of 20 holds in the video.${describeProjectedHolds(routeAlignment)}`
                : routeAlignment.holds.length
                  ? `Matched ${routeAlignment.holds.length} of 20 holds. Unsure ones, including Hold 10, are hidden. ${routeAlignment.reason}`
                  : `Holds not shown: ${routeAlignment.reason}`}
            </p>
          )}
          {activeHold10SecondPass && <Suspense fallback={<p className="muted">Preparing Hold 10 frames…</p>}>
            <Hold10SecondPassPanel result={activeHold10SecondPass} disabled={videoAnalysisRunning} onReview={reviewRefinedHold10} />
          </Suspense>}
          {hold10PhaseSplits.available ? (
            <>
              <div className="split-grid hold10-phase-grid" aria-label="Hold 10 race phases">
                <Metric
                  label="Start → Hold 10"
                  value={`${hold10PhaseSplits.startToHold10Seconds!.toFixed(3)}s`}
                />
                <Metric
                  label="Hold 10 → Finish"
                  value={`${hold10PhaseSplits.hold10ToFinishSeconds!.toFixed(3)}s`}
                />
              </div>
              <p className="muted">
                {(hold10PhaseSplits.hold10Share! * 100).toFixed(1)}% of the climb was below Hold 10. {hold10PhaseSplits.slowerPhase === "balanced"
                  ? "The two phases are within 0.050s of each other."
                  : `The ${hold10PhaseSplits.slowerPhase === "start-to-hold10" ? "bottom" : "top"} took ${hold10PhaseSplits.phaseDifferenceSeconds!.toFixed(3)}s longer.`} {hold10PhaseSplits.confidence} Hold 10 confidence.
              </p>
            </>
          ) : (
            <p className="muted">Confirm Hold 10 to split the climb into bottom and top.</p>
          )}
          <details className="help-details">
            <summary>All splits</summary>
            <div className="split-grid">
              {splitRows.map((row) => (
                <Metric key={row.label} label={row.label} value={row.value === null ? "Not set" : `${row.value.toFixed(3)}s`} />
              ))}
            </div>
          </details>
        </Card>
        )}

        <Card id="center-of-mass" title="Body movement" className="full insights-card">
          <Suspense fallback={<p className="muted">Opening body tracking…</p>}>
            <BiomechanicsPanel
              key={`${videoUrl ?? "no-video"}:${activeSessionId ?? "unsaved-session"}`}
              videoRef={videoRef}
              metadata={metadata}
              currentTime={currentTime}
              startRawTime={startSignalRaw}
              finishRawTime={getTimestamp(timestamps, "finishPad").rawTime}
              fallbackFinishRawTime={analysisFinishFallbackRawTime}
              identityZone={zones.startBody}
              session={biomechanics}
              displayResult={effectiveBiomechanicsResult}
              finishCutoff={finishTrimmedBiomechanics?.cutoff}
              analysisBlocked={videoAnalysisRunning}
              onSessionChange={(nextSession) => {
                if (nextSession.calibration !== biomechanics.calibration) {
                  setRouteAlignment(null);
                }
                setBiomechanics(nextSession);
              }}
              onRunningChange={setBiomechanicsRunning}
              onJump={jumpTo}
              runVideoTask={runNamedVideoTask}
              onLocateRoute={locateVisibleRouteHolds}
            />
          </Suspense>
        </Card>

          </>
        )}

        {!hasOpenAttempt && new URLSearchParams(location.search).has("coachingReview") && (
          <Card id="coaching-review" title="Coaching">
            <Suspense fallback={<p className="muted">Opening your review…</p>}>
              <CoachingReviewPanel getCurrentSession={() => buildSessionSnapshot()} sessions={[]} onJump={jumpTo} disabled />
            </Suspense>
          </Card>
        )}

        {hasOpenAttempt && (
        <Card id="coaching-review" title="Coaching">
          <Suspense fallback={<p className="muted">Opening your review…</p>}>
            <CoachingReviewPanel
              key={coachingSourceKey}
              getCurrentSession={() => buildSessionSnapshot()}
              sessions={savedSessions}
              onJump={jumpTo}
              disabled={videoAnalysisRunning}
              canSeek={hasLoadedVideo}
            />
          </Suspense>
        </Card>
        )}

        {hasSelectedVideo && (
          <>
        <Card id="timing-markers" title="Markers" className="full results-card">
          <details className="results-details">
            <summary>
              <span><strong>Edit exact times</strong><small>Nothing changes unless you change it here.</small></span>
            </summary>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Marker</th>
                  <th>Video time</th>
                  <th>Climb time</th>
                  <th>Source</th>
                  <th>Confidence</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {timestamps.map((item) => (
                  <tr key={`${item.id}:${videoUrl ?? "no-video"}:${activeSessionId ?? "draft"}`}>
                    <td>{item.label}</td>
                    <td>{formatTime(item.rawTime)}</td>
                    <td>{formatTime(item.climbTime)}</td>
                    <td>{item.source}</td>
                    <td>{item.confidence}</td>
                    <td>
                      <div className="table-actions">
                        {item.rawTime !== null && (
                          <>
                            <button
                              disabled={videoAnalysisRunning}
                              onClickCapture={focusReviewOpener} onClick={() => reviewTimestamp({
                                label: item.label,
                                suggestedRawTime: item.rawTime!,
                                confidence: item.confidence,
                                acceptLabel: "Update marker",
                                onAccept: (rawTime, frameTimeNote, observationIntervalSeconds) => acceptManualTimestamp(item.id, rawTime, {
                                  frameReviewed: true, observationIntervalSeconds,
                                  detectedRawTime: item.rawTime ?? undefined,
                                  offsetApplied: item.rawTime === null ? undefined : roundTime(rawTime - item.rawTime),
                                  note: `Accepted time reviewed and adjusted in the video player. ${frameTimeNote ?? ""}`,
                                }),
                              })}
                            >
                              Review
                            </button>
                            <button disabled={videoAnalysisRunning} onClick={() => clearTimestamp(item.id)}>Clear</button>
                          </>
                        )}
                        <button disabled={videoAnalysisRunning || !hasLoadedVideo} onClick={() => {
                          const video = videoRef.current;
                          if (!video || video.seeking || !video.paused) { setTimestampStatus("Pause the video and wait for the frame before setting a marker."); return; }
                          acceptManualTimestamp(item.id, video.currentTime, { note: "Set from the paused video cursor; a decoded-frame timestamp was not requested." });
                        }}>Set current</button>
                        <input
                          aria-label={`${item.label} raw video time`}
                          disabled={videoAnalysisRunning}
                          inputMode="decimal"
                          placeholder="Raw"
                          onBlur={(event) => { if (setTimestampFromInput(item.id, event.target.value, "raw")) event.currentTarget.value = ""; }}
                          onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
                        />
                        <input
                          aria-label={`${item.label} climb time`}
                          inputMode="decimal"
                          placeholder="Climb"
                          disabled={videoAnalysisRunning || startSignalRaw === null}
                          onBlur={(event) => { if (setTimestampFromInput(item.id, event.target.value, "climb")) event.currentTarget.value = ""; }}
                          onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {timestampStatus && <p className="error-message" role="alert">{timestampStatus}</p>}
          </details>
        </Card>

        <details className="advanced-workspace" id="review-tools" onToggle={event => { if (event.target === event.currentTarget) setReviewToolsOpen(event.currentTarget.open); }}>
          <summary>
            <span><strong>Review & advanced tools</strong><small>Lane, light and timing settings for when the automatic result needs help.</small></span>
          </summary>
          <div className="advanced-workspace-grid">
        <Card id="zones" title="Manual lane setup" className="full secondary-card">
          <details className="section-details">
            <summary>
              <span>Open manual zone setup</span>
              <small>For when ClimbIQ picks the wrong lane, light or Hold 10.</small>
            </summary>
            <div className="section-details-content">
          <div className="toolbar">
            <button className="primary" onClick={captureCurrentFrameForZones} disabled={videoAnalysisRunning}>
              Capture Current Frame for Zone Setup
            </button>
            <label htmlFor="manual-zone-target">Manual zone</label>
            <select id="manual-zone-target" value={selectedZoneId} onChange={(event) => setSelectedZoneId(event.target.value as ZoneId)} disabled={videoAnalysisRunning}>
              {ZONES.map((zone) => (
                <option key={zone.id} value={zone.id}>
                  {zone.label}
                </option>
              ))}
            </select>
            <button
              disabled={videoAnalysisRunning}
              onClick={() => {
                pendingAutomaticContextRef.current = null;
                if (selectedZoneId === "startLight") {
                  invalidateStartLightDependents("Start-light region deleted; its learned colors and finish were cleared.");
                } else if (selectedZoneId === "startBody" && zones.startBody) {
                  invalidateAthleteSelection("Climber selection removed. Start was kept; select your climber and run analysis again, or review timing manually.");
                }
                setZones((current) => omitZone(current, selectedZoneId));
              }}
            >
              Delete selected zone
            </button>
            <button
              disabled={videoAnalysisRunning}
              onClick={() => {
                pendingAutomaticContextRef.current = null;
                invalidateAthleteSelection("Athlete zones cleared. Movement, Hold 10, Finish, and tracking need review.");
                invalidateStartLightDependents("All zones and lane-light calibration were cleared.");
                setZones({});
              }}
            >
              Clear all zones
            </button>
          </div>
          <p className="muted zone-helper">
            Two climbers in view? Draw a Start Body Zone around yours. Draw a Start Light Zone tightly around the light if ClimbIQ misses it, or a small Hold 10 Zone if the overlay is off.
          </p>

          {capturedFrame ? (
            <>
            {capturedFrameRawTime !== null ? <p className="muted" data-zone-frame-time={capturedFrameRawTime}>Captured source frame near {capturedFrameRawTime.toFixed(3)}s. Selecting a region does not accept a timing event.</p> : null}
            <div
              ref={zoneFrameWrapRef}
              className={`zone-frame-wrap ${zoneDisplayMode}`}
            >
              <div
                ref={zoneStageRef}
                className="zone-image-stage"
                style={zoneStageStyle}
              >
                <img className="zone-frame" src={capturedFrame} alt="Captured frame for zone setup" />
                <div
                  className={`zone-overlay${videoAnalysisRunning ? " locked" : ""}`}
                  aria-disabled={videoAnalysisRunning}
                  onPointerDown={beginZoneDrag}
                  onPointerMove={updateZoneDrag}
                  onPointerUp={finishZoneDrag}
                  onPointerCancel={finishZoneDrag}
                >
                  {Object.values(zones).map((zone) => (
                    <ZoneRect key={zone.id} zone={zone} active={zone.id === selectedZoneId} />
                  ))}
                  {draftZone && <ZoneRect zone={draftZone} active preview />}
                </div>
              </div>
            </div>
            {selectedZoneId === "startBody" ? <StartBodyRegionEditor zone={zones.startBody} disabled={videoAnalysisRunning}
              onApply={commitZone} /> : null}
            </>
          ) : (
            <p className="muted">Capture a frame to draw on.</p>
          )}
          <ZoneWarnings zones={zones} />
            </div>
          </details>
        </Card>

        <Card id="timing" title="Start timing">
          <p className="muted">
            With a clear lane light, ClimbIQ reads the whole video. Without one, it looks for the start inside the window below. Change the window to time a different climb.
          </p>
          <details className="help-details">
            <summary>Manual timing settings</summary>
          <div className="form-grid">
            <label>
              Ignore video before (seconds)
              <input type="number" min="0" value={startSearchStart} step="0.1" disabled={videoAnalysisRunning} onChange={(event) => handleStartSearchWindowChange("start", Number(event.target.value))} />
            </label>
            <label>
              Stop start search at video time (seconds)
              <input type="number" min="0.5" value={startSearchEnd} step="0.1" disabled={videoAnalysisRunning} onChange={(event) => handleStartSearchWindowChange("end", Number(event.target.value))} />
            </label>
            <label>
              Sensitivity
              <select
                disabled={videoAnalysisRunning}
                value={startSensitivity}
                onChange={(event) => {
                  setStartSensitivity(event.target.value as Sensitivity);
                  invalidateStartDetectorSuggestion("Start sensitivity changed. Run the analysis again to generate a matching suggestion.");
                }}
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
            </label>
            <label>
              Detection profile
              <select
                disabled={videoAnalysisRunning}
                value={startDetectionProfile}
                onChange={(event) => {
                  const value = event.target.value as StartDetectionProfile;
                  setStartDetectionProfile(value);
                  if (value === "blocked") {
                    setStartLightVisibility("blocked");
                    handleStartSignalOffsetChange(-0.1);
                  }
                  invalidateStartDetectorSuggestion("Start detection profile changed. Run the analysis again to generate a matching suggestion.");
                }}
              >
                <option value="auto">Auto / Generic</option>
                <option value="calibrated">Calibrated Start Light</option>
                <option value="generic">Generic Start Light</option>
                <option value="motion">Motion-Based Start Estimate</option>
                <option value="blocked">Blocked Light</option>
                <option value="manual">Manual / Review Mode</option>
              </select>
            </label>
            <label>
              Start Light Visibility
              <select
                disabled={videoAnalysisRunning}
                value={startLightVisibility}
                onChange={(event) => {
                  const value = event.target.value as "clear" | "blocked";
                  setStartLightVisibility(value);
                  handleStartSignalOffsetChange(value === "blocked" ? -0.1 : 0);
                  invalidateStartDetectorSuggestion("Start-light visibility changed. Run the analysis again to generate a matching suggestion.");
                }}
              >
                <option value="clear">Clear</option>
                <option value="blocked">Partially blocked by climber</option>
              </select>
            </label>
            <label>
              Start Signal offset
              <input
                type="number"
                step="0.001"
                disabled={videoAnalysisRunning}
                value={startSignalOffset}
                onChange={(event) => handleStartSignalOffsetChange(Number(event.target.value))}
              />
            </label>
            <label>
              Estimated reaction time offset
              <input
                type="number"
                step="0.01"
                disabled={videoAnalysisRunning}
                value={reactionTimeOffset}
                onChange={(event) => {
                  setReactionTimeOffset(Number(event.target.value));
                  invalidateStartDetectorSuggestion("Reaction estimate changed. Run the analysis again to generate a matching suggestion.");
                }}
              />
            </label>
          </div>
          {startLightVisibility === "blocked" && (
            <p className="guidance">
              Because the light may be blocked, the visible color change can occur slightly after the true start.
            </p>
          )}
          {isCalibrationWeak && (
            <p className="guidance">
              The light change is weak in this video. Start light detection may not be reliable. Try a tighter light zone, a clearer before/after frame, or use motion-based start fallback.
            </p>
          )}
          <p className="muted">Detection method: {startDetectionMethodLabel}</p>
          <div className="button-row">
            <button disabled={videoAnalysisRunning || !zones.startLight} onClick={() => setCalibrationSample("before")}>Use current frame as green</button>
            <button disabled={videoAnalysisRunning || !zones.startLight} onClick={() => setCalibrationSample("after")}>Use current frame as blue</button>
            {hasCalibrationSamples && (
              <button
                disabled={videoAnalysisRunning}
                onClick={() => {
                  invalidateStartLightDependents("Manual light calibration and dependent finish timing were cleared.");
                }}
              >
                Clear light calibration
              </button>
            )}
          </div>
          {calibrationStatus && <p className="status-message">{calibrationStatus}</p>}
          <CalibrationPanel calibration={startLightCalibration} lightZone={zones.startLight} />
          </details>
          <button className="primary" disabled={videoAnalysisRunning} onClick={runStartSignalDetection}>
            {startRunning ? "Finding start…" : "Find start automatically"}
          </button>
          {(isCalibrationWeak || (startResult && !startResult.detected)) && (
            <button className="primary secondary-action" disabled={videoAnalysisRunning} onClick={runMotionBasedStartEstimate}>
              Try Motion-Based Start Estimate
            </button>
          )}
          <DetectionCard
            title="Suggested Start Signal"
            result={startResult}
            climbTime={0}
            detectedClimbTime={0}
            offset={startSignalOffset}
            finalRawTime={startFinalRaw}
            finalClimbTime={0}
            offsetButtons={[-0.05, -0.1, -0.15]}
            onOffsetChange={handleStartSignalOffsetChange}
            onJumpCandidate={(candidate, delta = 0) => jumpTo(Math.max(0, roundTime(candidate.rawTime + startSignalOffset + delta)))}
            onReviewCandidate={(candidate) => reviewTimestamp({
              label: `Start signal backup (${candidate.kind})`,
              suggestedRawTime: Math.max(0, roundTime(candidate.rawTime + startSignalOffset)),
              confidence: candidate.confidence,
              acceptLabel: "Accept start",
              onAccept: (rawTime, frameTimeNote, observationIntervalSeconds) => acceptTimestamp("startSignal", rawTime, startSourceForCandidate(candidate), candidate.confidence, {
                frameReviewed: true, observationIntervalSeconds,
                detectedRawTime: candidate.rawTime,
                offsetApplied: roundTime(rawTime - candidate.rawTime),
                note: `${candidate.reason} Reviewed against the video frame. ${frameTimeNote ?? ""}`,
              }),
            })}
            getCandidateJumpTarget={(candidate) => Math.max(0, roundTime(candidate.rawTime + startSignalOffset))}
            onReview={() => startResult?.rawTime !== undefined && reviewTimestamp({
              label: "Suggested start signal",
              suggestedRawTime: Math.max(0, roundTime(startResult.rawTime + startSignalOffset)),
              confidence: startResult.confidence,
              acceptLabel: "Accept start",
              onAccept: (rawTime, frameTimeNote, observationIntervalSeconds) => acceptTimestamp("startSignal", rawTime, startSourceForResult(startResult), startResult.confidence, {
                frameReviewed: true, observationIntervalSeconds,
                detectedRawTime: startResult.rawTime!,
                offsetApplied: roundTime(rawTime - startResult.rawTime!),
                note: `${startResult.reason} Reviewed against the video frame. ${frameTimeNote ?? ""}`,
              }),
            })}
            onJump={(delta = 0) => jumpTo(startFinalRaw !== undefined ? Math.max(0, roundTime(startFinalRaw + delta)) : undefined)}
            onReject={() => {
              setStartResult(null);
              setSuggestedStartRawTime(null);
    setStartReviewNeeded(false);
            }}
            emptyText="Start Signal not detected."
            defaultCandidateSource="Start light detection"
          />
        </Card>

        <Card title="First movement">
          <p className="muted">Runs by itself after the start is found. Change the settings only if it gets it wrong.</p>
          <details className="help-details">
            <summary>Manual movement settings</summary>
          <label className="single-field">
            Sensitivity
            <select
              disabled={videoAnalysisRunning}
              value={movementSensitivity}
              onChange={(event) => {
                setMovementSensitivity(event.target.value as Sensitivity);
                invalidateMovementSuggestion("Movement sensitivity changed. Detect first movement again before reviewing a suggestion.");
              }}
            >
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </select>
          </label>
          <label className="single-field">
            First movement definition
            <select
              disabled={videoAnalysisRunning}
              value={firstMovementDefinition}
              onChange={(event) => {
                setFirstMovementDefinition(event.target.value as FirstMovementDefinition);
                invalidateMovementSuggestion("First-movement definition changed. Detect first movement again before reviewing a suggestion.");
              }}
            >
              <option value="earliest">Earliest visible motion</option>
              <option value="committed">Committed launch</option>
            </select>
          </label>
          <p className="muted">
            {firstMovementDefinition === "earliest"
              ? "Earliest visible motion: first visible movement after the start signal. May include preload or weight shift."
              : "Committed launch: stronger launch movement after preload. Ignores very early small shifts by default."}
          </p>
          <label className="single-field">
            Committed launch minimum delay
            <select
              disabled={videoAnalysisRunning}
              value={committedLaunchMinDelay}
              onChange={(event) => {
                setCommittedLaunchMinDelay(Number(event.target.value));
                invalidateMovementSuggestion("Committed-launch delay changed. Detect first movement again before reviewing a suggestion.");
              }}
            >
              <option value={0}>0.00s</option>
              <option value={0.05}>0.05s</option>
              <option value={0.1}>0.10s</option>
              <option value={0.15}>0.15s</option>
              <option value={0.2}>0.20s</option>
            </select>
          </label>
          <label className="single-field">
            First Movement offset
            <input
              type="number"
              step="0.001"
              disabled={videoAnalysisRunning}
              value={firstMovementOffset}
              onChange={(event) => handleFirstMovementOffsetChange(Number(event.target.value))}
            />
          </label>
          </details>
          {startSignalRaw === null && <p className="muted">Accept a Start Signal suggestion or set Start Signal manually first.</p>}
          <button className="primary" disabled={videoAnalysisRunning || startSignalRaw === null} onClick={runFirstMovementDetection}>
            {movementRunning ? "Detecting…" : "Detect first movement"}
          </button>
          <DetectionCard
            title="Suggested First Movement"
            result={movementResult}
            climbTime={movementFinalClimb}
            detectedClimbTime={movementResult?.climbTime}
            offset={firstMovementOffset}
            finalRawTime={movementFinalRaw}
            finalClimbTime={movementFinalClimb}
            offsetButtons={[-0.03, -0.05, -0.1]}
            onOffsetChange={handleFirstMovementOffsetChange}
            onJumpCandidate={(candidate, delta = 0) => jumpTo(Math.max(0, roundTime(candidate.rawTime + firstMovementOffset + delta)))}
            onReviewCandidate={(candidate) => {
              const definition = movementDefinitionForCandidate(candidate);
              reviewTimestamp({
                label: `${movementDefinitionLabel(definition)} backup`,
                suggestedRawTime: Math.max(0, roundTime(candidate.rawTime + firstMovementOffset)),
                confidence: candidate.confidence,
                acceptLabel: `Accept ${movementDefinitionLabel(definition).toLowerCase()}`,
                onAccept: (rawTime, frameTimeNote, observationIntervalSeconds) => acceptTimestamp(definition === "committed" ? "committedLaunch" : "firstMovement", rawTime, "Body motion detection", candidate.confidence, {
                  frameReviewed: true, observationIntervalSeconds,
                  detectedRawTime: candidate.rawTime,
                  offsetApplied: roundTime(rawTime - candidate.rawTime),
                  note: `${candidate.reason} Reviewed against the video frame. ${frameTimeNote ?? ""}`,
                }),
              });
            }}
            getCandidateJumpTarget={(candidate) => Math.max(0, roundTime(candidate.rawTime + firstMovementOffset))}
            candidatePreviewFrames={movementPreviewFrames}
            defaultCandidateSource="Body motion detection"
            showMovementCandidateActions
            onReview={() => movementResult?.rawTime !== undefined && reviewTimestamp({
              label: `Suggested ${movementDefinitionLabel(firstMovementDefinition).toLowerCase()}`,
              suggestedRawTime: Math.max(0, roundTime(movementResult.rawTime + firstMovementOffset)),
              confidence: movementResult.confidence,
              acceptLabel: `Accept ${movementDefinitionLabel(firstMovementDefinition).toLowerCase()}`,
              onAccept: (rawTime, frameTimeNote, observationIntervalSeconds) => acceptTimestamp(firstMovementDefinition === "committed" ? "committedLaunch" : "firstMovement", rawTime, "Body motion detection", movementResult.confidence, {
                frameReviewed: true, observationIntervalSeconds,
                detectedRawTime: movementResult.rawTime!,
                offsetApplied: roundTime(rawTime - movementResult.rawTime!),
                note: `${movementResult.reason} Reviewed against the video frame. ${frameTimeNote ?? ""}`,
              }),
            })}
            onJump={(delta = 0) => jumpTo(movementFinalRaw !== undefined ? Math.max(0, roundTime(movementFinalRaw + delta)) : undefined)}
            onReject={() => setMovementResult(null)}
            emptyText="First Movement not detected."
          />
        </Card>

        <Card title="Finish timing">
          <p className="muted">
            ClimbIQ watches your lane light for up to 30 seconds after the start and stops the clock when it changes back.
          </p>
          <div className="button-row">
            <button
              className="primary"
              disabled={videoAnalysisRunning || startSignalRaw === null}
              onClick={runAutomaticFinishDetection}
            >
              {finishRunning ? "Finding finish…" : "Find finish automatically"}
            </button>
          </div>
          {finishStatus && <p className="status-line">{finishStatus}</p>}
          {finishResult?.detected && finishResult.rawTime !== undefined && startSignalRaw !== null && (
            <div className="suggestion-card" data-finish-evidence>
              <h3>{finishResult.debug.finishEvidenceKind === "physical-top-reach" || finishResult.debug.finishEvidenceKind === "upper-wall-presence"
                ? "Upper-wall motion for review" : "Finish review candidate"}</h3>
              <p>Raw video time: {finishResult.rawTime.toFixed(3)}s</p>
              <p>Climb time: {(finishResult.rawTime - startSignalRaw).toFixed(3)}s</p>
              <p>Confidence: {finishResult.confidence}</p>
              <p className="muted">{finishResult.reason}</p>
              <div className="button-row review-first-actions">
                <button
                  className="primary"
                  onClickCapture={focusReviewOpener} onClick={() => reviewTimestamp({
                    kind: "finish", label: "Suggested finish",
                    suggestedRawTime: finishResult.rawTime!,
                    confidence: finishResult.confidence,
                    acceptLabel: "Accept finish",
                    onAccept: (rawTime, frameTimeNote, observationIntervalSeconds) => acceptManualTimestamp("finishPad", rawTime, {
                      frameReviewed: true, observationIntervalSeconds,
                      detectedRawTime: finishResult.rawTime,
                      offsetApplied: roundTime(rawTime - finishResult.rawTime!),
                      note: `${finishResult.reason} Reviewed against the video frame. ${frameTimeNote ?? ""}`,
                    }),
                  })}
                >
                  Review finish at video
                </button>
                <button onClick={() => setFinishResult(null)}>Dismiss</button>
              </div>
            </div>
          )}
          {!finishResult?.detected && Boolean(finishResult?.candidates?.length) && startSignalRaw !== null && (
            <details className="technical-details">
              <summary>Inspect unverified color changes</summary>
              <p className="muted">These are not verified finishes. Digits, clothing and reflections can change color too. Find the pad contact in the video.</p>
              <div className="button-row">
                {finishResult!.candidates!.slice(0, 5).map((candidate, index) => (
                  <button key={`${candidate.rawTime}-${index}`} disabled={videoAnalysisRunning} onClickCapture={focusReviewOpener} onClick={() => reviewTimestamp({
                    kind: "finish", label: "Unverified color change — locate actual finish contact",
                    suggestedRawTime: candidate.rawTime,
                    confidence: "Low", acceptLabel: "Set manual finish",
                    onAccept: (rawTime, frameTimeNote, observationIntervalSeconds) => acceptManualTimestamp("finishPad", rawTime, {
                      frameReviewed: true, observationIntervalSeconds,
                      detectedRawTime: candidate.rawTime, offsetApplied: roundTime(rawTime - candidate.rawTime),
                      note: `Manually reviewed from an unverified color-change cursor, not a verified light event. ${finishResult?.debug.partialSourceObservation?.reason ?? ""} ${frameTimeNote ?? ""}`,
                    }),
                  })}>Inspect {candidate.rawTime.toFixed(3)}s</button>
                ))}
              </div>
            </details>
          )}
          <hr />
          <label className="single-field">
            Official total time (optional cross-check)
            <input
              type="number"
              min="0.001"
              step="0.001"
              disabled={videoAnalysisRunning}
              value={officialTotalTime}
              placeholder="13.125"
              onChange={(event) => handleOfficialTotalTimeChange(event.target.value)}
            />
          </label>
          {startSignalRaw === null ? (
            <p className="muted">Set Start Signal first; an official time can still calculate a fallback Finish Pad.</p>
          ) : officialTimeError ? (
            <p className="error-message" role="alert">{officialTimeError}</p>
          ) : finishSuggestion ? (
            <div className="suggestion-card">
              <h3>Suggested Finish Pad</h3>
              <p>Climb time: {finishSuggestion.climbTime.toFixed(3)}s after Start Signal</p>
              <p>Raw video time: {finishSuggestion.rawTime.toFixed(3)}s</p>
              <p>Source: Calculated from official total time, not video-detected</p>
              <p>Confidence: High</p>
              <p className="muted">Jump target: {finishSuggestion.rawTime.toFixed(3)}s raw</p>
              <div className="button-row review-first-actions">
                <button
                  className="primary"
                  onClickCapture={focusReviewOpener} onClick={() => reviewTimestamp({
                    kind: "finish", label: "Official-time finish",
                    suggestedRawTime: finishSuggestion.rawTime,
                    confidence: "High",
                    acceptLabel: "Accept finish",
                    onAccept: (rawTime, frameTimeNote, observationIntervalSeconds) => acceptTimestamp("finishPad", rawTime, "Official total time", "High", {
                      frameReviewed: true, observationIntervalSeconds,
                      detectedRawTime: finishSuggestion.rawTime,
                      offsetApplied: roundTime(rawTime - finishSuggestion.rawTime),
                      note: `Official-time finish reviewed against the video frame. ${frameTimeNote ?? ""}`,
                    }),
                  })}
                >
                  Review finish at video
                </button>
              </div>
            </div>
          ) : (
            <p className="muted">Enter an official total time to calculate Finish Pad.</p>
          )}
        </Card>
          </div>
        </details>

        <Card id="export" title="Export" className="export-card">
          <div className="button-row">
            <button className="primary" onClick={downloadMarkdown} disabled={exportBusy}>{NATIVE_APP ? "Share report" : "Download report"}</button>
            <button onClick={downloadDatasetJson} disabled={exportBusy}>{NATIVE_APP ? "Share data" : "Download data"}</button>
          </div>
          <p className="muted">The report is a readable note. The data file is JSON. Neither includes your video.</p>
          {exportStatus && <p className="status-message">{exportStatus}</p>}
          <details className="help-details">
            <summary>Copy or save to Obsidian</summary>
            <div className="button-row">
              <button onClick={copyObsidianNote}>Copy Obsidian note</button>
              <button onClick={copyDatasetJson}>Copy JSON</button>
              <button onClick={chooseObsidianFolder}>Choose Obsidian folder</button>
              <button onClick={saveExportsToObsidianFolder}>Save report + data to folder</button>
            </div>
            {obsidianFolderName && <p className="muted">Folder: {obsidianFolderName}</p>}
            <p className="muted">Saving to a folder needs a desktop browser that supports it. A tidy vault: Attempts for notes, Exports for JSON.</p>
          </details>
        </Card>
          </>
        )}

        <Card id="saved-attempts" title="Saved climbs" className="comparison-card">
          {!libraryReady && !libraryError && <p role="status">Opening your saved climbs…</p>}
          {libraryError && <div role="alert" className="library-alert"><p>{libraryError}</p>
            {libraryConflict && hasOpenAttempt && <p>Your open climb is kept as an unsaved copy. Reload the library, then save or export it.</p>}
            <button onClick={reloadSavedAttempts} disabled={librarySaving}>{libraryConflict ? "Reload latest saved attempts" : "Retry loading saved attempts"}</button>
          </div>}
          {libraryNotice && <p className="muted">{libraryNotice}</p>}
          {librarySaving && <p role="status">Saving…</p>}
          {recentlyDeletedSession && <button type="button" onClick={undoSessionDeletion} disabled={videoAnalysisRunning || !libraryReady}>Undo last deletion</button>}
          <SavedAttemptsPanel sessions={savedSessions} activeSessionId={activeSessionId} onLoad={loadSelectedSession}
            disabled={videoAnalysisRunning || !libraryReady || librarySaving} loading={!libraryReady} />
          <Suspense fallback={<p className="muted">Opening the comparison…</p>}>
            <AttemptComparisonPanel sessions={savedSessions} />
          </Suspense>
          <div className="library-transfer">
            <p className="muted">Saved on this device only. Export a backup to keep a copy or move to another device.</p>
            <div className="button-row">
              <button onClick={exportSessionLibrary} disabled={savedSessions.length === 0 || videoAnalysisRunning || !libraryReady || librarySaving || exportBusy}>
                Export saved library
              </button>
              <label className="file-button">
                Import session or library
                <input type="file" accept="application/json,.json" onChange={importSession} disabled={videoAnalysisRunning || !libraryReady || librarySaving} />
              </label>
            </div>
            {libraryStatus && <p className="status-message" role="status">{libraryStatus}</p>}
          </div>
        </Card>
      </div>

      <footer className="build-identity" data-build-identity={APP_BUILD.commitSha ?? "unknown"}>ClimbIQ {formatBuildIdentity(APP_BUILD)}</footer>
      <MobileWorkflow hasVideo={hasLoadedVideo} hasResults={hasOpenAttempt && calculatedClimbTime !== null} analysisRunning={videoAnalysisRunning} savedCount={savedSessions.length} />
      <AnalysisActivity active={autoAnalysisRunning} time={tracking ? calculatedClimbTime?.toFixed(3) : undefined} status={autoAnalysisStatus} onCancel={() => analysisRuns.automatic?.abort()} />
    </main>
  );
}

function Card({
  id,
  title,
  children,
  className = "",
}: {
  id?: string;
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section id={id} className={`card ${className}`}>
      <h2>{title}</h2>
      <div className="card-body">{children}</div>
    </section>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="metric">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function SampleTable({ samples }: { samples: FrameSamplingDebug["samples"] }) {
  if (!samples.length) {
    return null;
  }

  return (
    <div className="mini-table">
      {samples.map((sample) => (
        <div key={sample.requestedTime}>
          <span>{sample.requestedTime.toFixed(3)}s</span>
          <span>{sample.success ? `RGB ${sample.averageRgb.r}, ${sample.averageRgb.g}, ${sample.averageRgb.b}` : sample.error}</span>
        </div>
      ))}
    </div>
  );
}

function ErrorList({ errors }: { errors: string[] }) {
  if (!errors.length) {
    return null;
  }
  return (
    <ul className="errors">
      {errors.map((error) => (
        <li key={error}>{error}</li>
      ))}
    </ul>
  );
}

function ZoneRect({ zone, active, preview = false }: { zone: NormalizedZone; active?: boolean; preview?: boolean }) {
  const left = Math.min(zone.x1, zone.x2) * 100;
  const top = Math.min(zone.y1, zone.y2) * 100;
  const width = Math.abs(zone.x2 - zone.x1) * 100;
  const height = Math.abs(zone.y2 - zone.y1) * 100;
  const tone = ZONES.find((item) => item.id === zone.id)?.tone ?? "#ffffff";

  return (
    <div
      className={`zone-rect ${active ? "active" : ""} ${preview ? "preview" : ""}`}
      style={{
        left: `${left}%`,
        top: `${top}%`,
        width: `${width}%`,
        height: `${height}%`,
        borderColor: tone,
      }}
    >
      <span style={{ background: tone }}>{zone.label}</span>
    </div>
  );
}

function ZoneWarnings({ zones }: { zones: Partial<Record<ZoneId, NormalizedZone>> }) {
  const warnings: string[] = [];
  const startLightArea = zones.startLight ? zoneArea(zones.startLight) : 0;
  const startBodyArea = zones.startBody ? zoneArea(zones.startBody) : 0;

  if (startLightArea > 0.1) {
    warnings.push(`Draw the Start Light Zone tightly around only the light. Large zones dilute the color change and make detection unstable across videos. Current area: ${(startLightArea * 100).toFixed(2)}%; recommended under 2-5%.`);
  } else if (startLightArea > 0.05) {
    warnings.push(`Start Light Zone area: ${(startLightArea * 100).toFixed(2)}%. Recommended: under 2-5% of the frame for a light zone.`);
  } else if (startLightArea > 0) {
    warnings.push(`Start Light Zone area: ${(startLightArea * 100).toFixed(2)}%.`);
  }
  if (startBodyArea > 0.3) {
    warnings.push(`Large body zones can include background movement and make first movement detection inaccurate. Current area: ${(startBodyArea * 100).toFixed(2)}%.`);
  } else if (startBodyArea > 0 && startBodyArea < 0.02) {
    warnings.push(`Small body zones may miss early arm or torso movement. Current area: ${(startBodyArea * 100).toFixed(2)}%.`);
  } else if (startBodyArea > 0) {
    warnings.push(`Start Body Zone area: ${(startBodyArea * 100).toFixed(2)}%.`);
  }

  if (!warnings.length) {
    return null;
  }

  return (
    <div className="warnings">
      {warnings.map((warning) => (
        <p key={warning}>{warning}</p>
      ))}
    </div>
  );
}

function ZoneCoordinateList({ zones }: { zones: Partial<Record<ZoneId, NormalizedZone>> }) {
  const values = Object.values(zones);
  if (!values.length) {
    return null;
  }

  return (
    <div className="zone-list">
      {values.map((zone) => (
        <div key={zone.id}>
          <strong>{zone.label}</strong>
          <span>
            x1 {zone.x1.toFixed(3)}, y1 {zone.y1.toFixed(3)}, x2 {zone.x2.toFixed(3)}, y2 {zone.y2.toFixed(3)}
          </span>
        </div>
      ))}
    </div>
  );
}

function CalibrationPanel({ calibration, lightZone }: { calibration: StartLightCalibration; lightZone?: NormalizedZone }) {
  const delta = calibration.colorDelta;
  const areaPercent = lightZone ? zoneArea(lightZone) * 100 : null;
  const zoneMayBeLarge = areaPercent !== null && areaPercent > 5;
  return (
    <div className="calibration-panel">
      <ColorMetric label="Before RGB" rgb={calibration.beforeStartRGB} time={calibration.calibrationFrameBeforeTime} />
      <ColorMetric label="After RGB" rgb={calibration.afterStartRGB} time={calibration.calibrationFrameAfterTime} />
      <Metric label="Color difference" value={delta !== undefined ? delta.toFixed(3) : "Not set"} />
      <Metric
        label="Calibration strength"
        value={
          delta === undefined
            ? "Waiting"
            : delta >= 35
              ? "Strong"
              : delta >= 18
                ? "Moderate"
                : "Weak"
        }
      />
      <Metric label="Recommended minimum" value="18.000" />
      <Metric label="Light zone area" value={areaPercent !== null ? `${areaPercent.toFixed(2)}%` : "Not set"} />
      {delta !== undefined && delta < 18 && (
        <p className="guidance full-span">
          The light change is weak in this video. Start light detection may not be reliable. Try a tighter light zone, a clearer before/after frame, or use motion-based start fallback.
        </p>
      )}
      {zoneMayBeLarge && (
        <p className="guidance full-span">
          The Start Light Zone may be too large. Large zones dilute faint color changes and make detection unstable.
        </p>
      )}
    </div>
  );
}

function ColorMetric({ label, rgb, time }: { label: string; rgb?: RGB; time?: number }) {
  return (
    <div className="metric color-metric">
      <span>{label}</span>
      <div className="swatch-row">
        <ColorSwatch rgb={rgb} />
        <strong>{rgb ? `${rgb.r}, ${rgb.g}, ${rgb.b}` : "Not set"}</strong>
      </div>
      <small>{time !== undefined ? `${time.toFixed(3)}s raw` : ""}</small>
    </div>
  );
}

function ColorSwatch({ rgb }: { rgb?: RGB }) {
  return (
    <span
      className="color-swatch"
      style={{ background: rgb ? `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})` : "transparent" }}
    />
  );
}

function PointerDebugPanel({
  pointerDebug,
  zoneDisplayMode,
}: {
  pointerDebug: PointerDebugInfo | null;
  zoneDisplayMode: ZoneDisplayMode;
}) {
  const hasNormalizedPoint =
    pointerDebug !== null && pointerDebug.normalizedX !== null && pointerDebug.normalizedY !== null;
  const normalizedPointValue = hasNormalizedPoint
    ? `${Number(pointerDebug.normalizedX).toFixed(3)}, ${Number(pointerDebug.normalizedY).toFixed(3)}`
    : "Outside image";

  return (
    <div className="pointer-debug">
      <Metric label="Raw pointer x/y" value={pointerDebug ? `${pointerDebug.rawX.toFixed(0)}, ${pointerDebug.rawY.toFixed(0)}` : "n/a"} />
      <Metric
        label="Normalized image x/y"
        value={normalizedPointValue}
      />
      <Metric label="Inside image bounds" value={pointerDebug?.insideImage ? "Yes" : "No"} />
      <Metric
        label={zoneDisplayMode === "scroll" ? "Scroll top / left" : "Scroll top"}
        value={pointerDebug ? `${pointerDebug.scrollTop.toFixed(0)} / ${pointerDebug.scrollLeft.toFixed(0)}` : "0 / 0"}
      />
    </div>
  );
}

function DetectionCard({
  title,
  result,
  climbTime,
  detectedClimbTime,
  offset = 0,
  finalRawTime,
  finalClimbTime,
  offsetButtons = [],
  onOffsetChange,
  onJumpCandidate,
  onReview,
  onReviewCandidate,
  getCandidateJumpTarget,
  candidatePreviewFrames,
  defaultCandidateSource,
  showMovementCandidateActions = false,
  onJump,
  onReject,
  emptyText,
}: {
  title: string;
  result: StartSignalDetectionResult | FirstMovementDetectionResult | null;
  climbTime?: number;
  detectedClimbTime?: number;
  offset?: number;
  finalRawTime?: number;
  finalClimbTime?: number;
  offsetButtons?: number[];
  onOffsetChange?: (offset: number) => void;
  onJumpCandidate?: (candidate: DetectionCandidate, delta?: number) => void;
  onReview?: () => void;
  onReviewCandidate?: (candidate: DetectionCandidate) => void;
  getCandidateJumpTarget?: (candidate: DetectionCandidate) => number;
  candidatePreviewFrames?: Record<string, CandidatePreviewFrames>;
  defaultCandidateSource?: string;
  showMovementCandidateActions?: boolean;
  onJump: (delta?: number) => void;
  onReject: () => void;
  emptyText: string;
}) {
  if (!result) {
    return null;
  }

  const candidates = result.candidates ?? [];

  if (!result.detected || result.rawTime === undefined) {
    const debug = result.debug;
    const maxSignal = "maxColorDistance" in debug ? debug.maxColorDistance : debug.maxMotion;
    return (
      <div className="suggestion-card muted-card">
        <h3>{emptyText}</h3>
        <p>Max signal: {maxSignal.toFixed(3)}</p>
        <p>Threshold: {result.threshold.toFixed(3)}</p>
        <p>Frames sampled: {debug.framesSampled}</p>
        <p>Failure reason: {debug.failureReason ?? result.reason}</p>
        <DetectionDebugSummary result={result} />
        <CandidateList
          candidates={candidates}
          suggestedRawTime={result.rawTime}
          onJumpCandidate={onJumpCandidate}
          onReviewCandidate={onReviewCandidate}
          getCandidateJumpTarget={getCandidateJumpTarget}
          candidatePreviewFrames={candidatePreviewFrames}
          defaultCandidateSource={defaultCandidateSource}
          showMovementCandidateActions={showMovementCandidateActions}
        />
      </div>
    );
  }

  const jumpTarget = finalRawTime ?? result.rawTime;

  return (
    <div className="suggestion-card">
      <h3>{title}</h3>
      <div className="timing-calibration">
        <div>
          <span>Detected</span>
          <strong>{result.rawTime.toFixed(3)}s raw</strong>
          <small>{detectedClimbTime !== undefined ? `${detectedClimbTime.toFixed(3)}s climb` : ""}</small>
        </div>
        <div>
          <span>Correction</span>
          <strong>{offset.toFixed(3)}s</strong>
          <small>Applied offset</small>
        </div>
        <div>
          <span>Final</span>
          <strong>{(finalRawTime ?? result.rawTime).toFixed(3)}s raw</strong>
          <small>{finalClimbTime !== undefined ? `${finalClimbTime.toFixed(3)}s climb` : `${(climbTime ?? 0).toFixed(3)}s climb`}</small>
        </div>
      </div>
      <p>Confidence: {result.confidence}</p>
      {"detectionMethod" in result.debug && result.debug.detectionMethod && <p>Source: {result.debug.detectionMethod}</p>}
      <p>Reason: {result.reason}</p>
      {"detectionMethod" in result.debug && result.debug.detectionMethod === "Motion-based start estimate" && (
        <p className="guidance">Estimated from body motion, not light-detected. This is not an exact official start. Review recommended.</p>
      )}
      {result.confidence === "Low" && <p className="guidance">Low confidence. Use Jump to Suggestion to verify before accepting.</p>}
      {candidates.some((candidate) => candidate.rawTime === result.rawTime && candidate.boundaryRisk) && (
        <p className="guidance">This may be inaccurate because it occurs at the edge of the search window.</p>
      )}
      {candidates.some((candidate) => candidate.rawTime === result.rawTime && candidate.suspiciousFirstFrame) && (
        <p className="guidance">Detection occurred very close to the first sampled frame. Verify this is real movement and not sampling noise.</p>
      )}
      <DetectionDebugSummary result={result} />
      <p className="muted">Jump target: {jumpTarget.toFixed(3)}s raw</p>
      <div className="button-row review-first-actions">
        <button className="primary" onClickCapture={onReview ? focusReviewOpener : undefined} onClick={onReview ?? (() => onJump(0))}>Review at video</button>
        <button onClick={onReject}>Reject</button>
      </div>
      <details className="candidate-advanced">
        <summary>Fine-tune this time</summary>
        <p className="muted">Preview nearby frames, or apply a small correction before accepting.</p>
        <div className="button-row compact-row">
          <button onClick={() => onJump(-0.1)}>Preview -0.10s</button>
          <button onClick={() => onJump(0)}>Preview exact</button>
          <button onClick={() => onJump(0.1)}>Preview +0.10s</button>
          {onOffsetChange && offsetButtons.map((buttonOffset) => (
            <button key={buttonOffset} onClick={() => onOffsetChange(buttonOffset)}>
              Correction {buttonOffset.toFixed(2)}s
            </button>
          ))}
          {onOffsetChange && <button onClick={() => onOffsetChange(0)}>Reset correction</button>}
        </div>
      </details>
      <CandidateList
        candidates={candidates}
        suggestedRawTime={result.rawTime}
        onJumpCandidate={onJumpCandidate}
        onReviewCandidate={onReviewCandidate}
        getCandidateJumpTarget={getCandidateJumpTarget}
        candidatePreviewFrames={candidatePreviewFrames}
        defaultCandidateSource={defaultCandidateSource}
        showMovementCandidateActions={showMovementCandidateActions}
      />
    </div>
  );
}

function CandidateList({
  candidates,
  suggestedRawTime,
  onJumpCandidate,
  onReviewCandidate,
  getCandidateJumpTarget,
  candidatePreviewFrames,
  defaultCandidateSource = "Detection",
  showMovementCandidateActions = false,
}: {
  candidates: DetectionCandidate[];
  suggestedRawTime?: number;
  onJumpCandidate?: (candidate: DetectionCandidate, delta?: number) => void;
  onReviewCandidate?: (candidate: DetectionCandidate) => void;
  getCandidateJumpTarget?: (candidate: DetectionCandidate) => number;
  candidatePreviewFrames?: Record<string, CandidatePreviewFrames>;
  defaultCandidateSource?: string;
  showMovementCandidateActions?: boolean;
}) {
  if (!candidates.length) {
    return null;
  }

  const rankedCandidates = [...candidates].sort(compareReviewCandidates);
  const primaryCandidate = suggestedRawTime === undefined ? rankedCandidates[0] : undefined;
  const referenceTime = suggestedRawTime ?? primaryCandidate?.rawTime;
  const minimumBackupGap = showMovementCandidateActions ? 0.08 : 0.12;
  const backupCandidate = referenceTime === undefined
    ? undefined
    : rankedCandidates.find((candidate) =>
      candidate !== primaryCandidate &&
      Math.abs(candidate.rawTime - referenceTime) >= minimumBackupGap,
    );
  const visibleCandidates = [primaryCandidate, backupCandidate].filter(
    (candidate): candidate is DetectionCandidate => Boolean(candidate),
  );
  const hiddenCandidates = candidates.filter((candidate) => !visibleCandidates.includes(candidate));

  return (
    <div className="candidate-list">
      {visibleCandidates.length > 0 && (
        <>
          <h4>{suggestedRawTime === undefined ? "Best available options" : "Backup option"}</h4>
          {visibleCandidates.map((candidate, index) => (
            <CandidateRow
              key={`${candidate.rawTime}-${candidate.kind}-${index}`}
              candidate={candidate}
              compact
              label={primaryCandidate === candidate ? "Best available" : "Different timing"}
              onJumpCandidate={onJumpCandidate}
              onReviewCandidate={onReviewCandidate}
              getCandidateJumpTarget={getCandidateJumpTarget}
              candidatePreviewFrames={candidatePreviewFrames}
              defaultCandidateSource={defaultCandidateSource}
            />
          ))}
        </>
      )}
      {hiddenCandidates.length > 0 && (
        <details className="candidate-advanced">
          <summary>Advanced: {hiddenCandidates.length} technical detector result{hiddenCandidates.length === 1 ? "" : "s"}</summary>
          <p className="muted">These are supporting signals and near-duplicate timings. The automatic recommendation already considers them.</p>
          {hiddenCandidates.map((candidate, index) => (
            <CandidateRow
              key={`${candidate.rawTime}-${candidate.kind}-${index}`}
              candidate={candidate}
              onJumpCandidate={onJumpCandidate}
              onReviewCandidate={onReviewCandidate}
              getCandidateJumpTarget={getCandidateJumpTarget}
              candidatePreviewFrames={candidatePreviewFrames}
              defaultCandidateSource={defaultCandidateSource}
            />
          ))}
        </details>
      )}
    </div>
  );
}

function CandidateRow({
  candidate,
  compact = false,
  label,
  onJumpCandidate,
  onReviewCandidate,
  getCandidateJumpTarget,
  candidatePreviewFrames,
  defaultCandidateSource,
}: {
  candidate: DetectionCandidate;
  compact?: boolean;
  label?: string;
  onJumpCandidate?: (candidate: DetectionCandidate, delta?: number) => void;
  onReviewCandidate?: (candidate: DetectionCandidate) => void;
  getCandidateJumpTarget?: (candidate: DetectionCandidate) => number;
  candidatePreviewFrames?: Record<string, CandidatePreviewFrames>;
  defaultCandidateSource: string;
}) {
  const jumpTarget = getCandidateJumpTarget?.(candidate) ?? candidate.rawTime;
  const previews = candidatePreviewFrames?.[movementCandidateKey(candidate)];

  return (
    <div className={`candidate-row${compact ? " compact-candidate" : ""}`}>
      <div>
        <strong>{label ? `${label}: ` : ""}{candidate.rawTime.toFixed(3)}s</strong>
        {candidate.climbTime !== undefined && <span>Climb {candidate.climbTime.toFixed(3)}s</span>}
        <span>{compact ? `${candidate.confidence} confidence · ${candidate.kind}` : `${candidate.kind} / score ${candidate.score.toFixed(3)} / ${candidate.confidence}`}</span>
        <span>Source: {candidate.method ?? defaultCandidateSource}</span>
        {!compact && (candidate.distanceToBefore !== undefined || candidate.distanceToAfter !== undefined) && (
          <span>
            Before {candidate.distanceToBefore?.toFixed(3) ?? "n/a"} / After {candidate.distanceToAfter?.toFixed(3) ?? "n/a"}
          </span>
        )}
        {!compact && candidate.detectedMovementRawTime !== undefined && (
          <span>
            First movement {candidate.detectedMovementRawTime.toFixed(3)}s / reaction offset {candidate.reactionOffset?.toFixed(2) ?? "n/a"}s
          </span>
        )}
        {!compact && candidate.persistenceFrames !== undefined && <span>Persistence: {candidate.persistenceFrames} sample{candidate.persistenceFrames === 1 ? "" : "s"}</span>}
        {candidate.suspiciousFirstFrame && (
          <span>Detection occurred very close to the first sampled frame. Verify this is real movement and not sampling noise.</span>
        )}
        {candidate.preloadFlag && <span>Possible preload / weight shift before committed launch.</span>}
        {candidate.method === "Motion-based start estimate" && (
          <span>Estimated from body motion, not light-detected. Review recommended.</span>
        )}
        {!compact && candidate.rgb && (
          <span className="inline-swatch"><ColorSwatch rgb={candidate.rgb} /> Candidate RGB {candidate.rgb.r}, {candidate.rgb.g}, {candidate.rgb.b}</span>
        )}
        <p>{candidate.reason}{candidate.boundaryRisk ? " Edge-of-window candidate." : ""}</p>
        {!compact && <span className="muted">Jump target: {jumpTarget.toFixed(3)}s raw</span>}
        {previews && <CandidatePreviewStrip previews={previews} />}
      </div>
      <div className="candidate-actions">
        {!compact && <button onClick={() => onJumpCandidate?.(candidate, -0.1)}>Jump -0.10s</button>}
        <button onClickCapture={onReviewCandidate ? focusReviewOpener : undefined} onClick={() => onReviewCandidate ? onReviewCandidate(candidate) : onJumpCandidate?.(candidate, 0)}>
          {compact ? "Review at video" : "Jump exact"}
        </button>
        {!compact && <button onClick={() => onJumpCandidate?.(candidate, 0.1)}>Jump +0.10s</button>}
      </div>
    </div>
  );
}

function compareReviewCandidates(left: DetectionCandidate, right: DetectionCandidate) {
  const confidenceDifference = confidenceRank(right.confidence) - confidenceRank(left.confidence);
  if (confidenceDifference !== 0) {
    return confidenceDifference;
  }

  const leftRisk = Number(Boolean(left.boundaryRisk)) + Number(Boolean(left.suspiciousFirstFrame));
  const rightRisk = Number(Boolean(right.boundaryRisk)) + Number(Boolean(right.suspiciousFirstFrame));
  if (leftRisk !== rightRisk) {
    return leftRisk - rightRisk;
  }

  return right.score - left.score;
}

function confidenceRank(confidence: Confidence) {
  return confidence === "High" ? 3 : confidence === "Medium" ? 2 : 1;
}

function movementDefinitionForCandidate(candidate: DetectionCandidate): FirstMovementDefinition {
  const kind = candidate.kind.toLowerCase();
  return kind.includes("committed") || kind.includes("largest early motion") ? "committed" : "earliest";
}

function CandidatePreviewStrip({ previews }: { previews: CandidatePreviewFrames }) {
  if (previews.error) {
    return <span className="muted">Preview frames unavailable: {previews.error}</span>;
  }

  return (
    <div className="candidate-previews" aria-label="Candidate preview frames">
      <PreviewFrame label="-0.10s" src={previews.before} />
      <PreviewFrame label="Exact" src={previews.exact} />
      <PreviewFrame label="+0.10s" src={previews.after} />
    </div>
  );
}

function PreviewFrame({ label, src }: { label: string; src?: string }) {
  return (
    <figure>
      {src ? <img src={src} alt={`${label} candidate preview`} /> : <div className="preview-placeholder" />}
      <figcaption>{label}</figcaption>
    </figure>
  );
}

function DetectionDebugSummary({
  result,
}: {
  result: StartSignalDetectionResult | FirstMovementDetectionResult;
}) {
  const debug = result.debug;

  if ("maxColorDistance" in debug) {
    const baseline = debug.baselineRgb
      ? `${debug.baselineRgb.r}, ${debug.baselineRgb.g}, ${debug.baselineRgb.b}`
      : "n/a";
    return (
      <details className="technical-details">
        <summary>Technical detection details</summary>
        <div className="detection-summary">
          <span>Baseline RGB: {baseline}</span>
          <span>Method: {debug.detectionMethod ?? "Generic color-distance detection"}</span>
          <span>First crossing: {formatOptionalTime(debug.firstThresholdCrossingTime)}</span>
          <span>Strongest signal: {formatOptionalTime(debug.strongestSignalTime)}</span>
          <span>Selected: {formatOptionalTime(debug.selectedCandidateTime)}</span>
          {debug.selectedCandidateReason && <span>{debug.selectedCandidateReason}</span>}
        </div>
      </details>
    );
  }

  return (
    <details className="technical-details">
      <summary>Technical motion details</summary>
      <div className="detection-summary">
      <span>Start Signal used: {formatOptionalTime(debug.startSignalRawTime)}</span>
      <span>Window: {formatOptionalTime(debug.searchWindowStart)} to {formatOptionalTime(debug.searchWindowEnd)}</span>
      <span>Sample rate: {debug.sampleRateFps?.toFixed(0) ?? "n/a"} fps</span>
      <span>Frame interval: {debug.frameInterval?.toFixed(3) ?? "n/a"}s</span>
      <span>First sampled after start: {debug.firstSampledTimeAfterStart?.toFixed(3) ?? "n/a"}s</span>
      <span>Detected after start: {debug.detectedTimeAfterStart?.toFixed(3) ?? "n/a"}s</span>
      <span>Committed min delay: {debug.committedLaunchMinDelay?.toFixed(3) ?? "n/a"}s</span>
      <span>First sample / max: {debug.firstSampleToMaxRatio?.toFixed(3) ?? "n/a"}</span>
      <span>Zone area: {debug.zoneAreaPercentage?.toFixed(2) ?? "n/a"}%</span>
      <span>Baseline motion: {debug.baselineMotion?.toFixed(3) ?? "n/a"}</span>
      <span>Max motion: {debug.maxMotion.toFixed(3)}</span>
      <span>Earliest threshold: {debug.earliestMotionThreshold?.toFixed(3) ?? debug.threshold.toFixed(3)}</span>
      <span>Committed threshold: {debug.committedLaunchThreshold?.toFixed(3) ?? "n/a"}</span>
      <span>Fixed / dynamic / final: {debug.fixedThreshold?.toFixed(3) ?? "n/a"} / {debug.dynamicThreshold?.toFixed(3) ?? "n/a"} / {debug.threshold.toFixed(3)}</span>
      <span>First crossing: {formatOptionalTime(debug.firstThresholdCrossingTime)}</span>
      <span>Selected default: {debug.selectedCandidateKind ?? "n/a"}</span>
      {debug.suspiciousFirstFrameDetection && (
        <span>Warning: selected candidate is very close to the first sampled frame.</span>
      )}
      {debug.movementAlreadyUnderway && (
        <span className="full-span">Movement appears to already be underway at the start of the analysis window. Start Signal may be slightly late; try a -0.05s or -0.10s Start Signal offset.</span>
      )}
      {debug.preStartMotionDetected && (
        <span className="full-span">Motion was detected before or exactly at the detected Start Signal. Verify Start Signal timing and Start Body Zone.</span>
      )}
      {debug.topMotionPeaks && debug.topMotionPeaks.length > 0 && (
        <span className="full-span">
          Top motion peaks: {debug.topMotionPeaks.map((peak) => `${peak.climbTime.toFixed(3)}s (${peak.motionScore.toFixed(3)})`).join(", ")}
        </span>
      )}
      {debug.movementSegments && debug.movementSegments.length > 0 && (
        <span className="full-span">
          Motion segments: {debug.movementSegments.map((segment) => `${(segment.startTime - (debug.startSignalRawTime ?? segment.startTime)).toFixed(3)}s-${(segment.endTime - (debug.startSignalRawTime ?? segment.endTime)).toFixed(3)}s max ${segment.maxMotion.toFixed(3)}`).join(", ")}
        </span>
      )}
      {debug.samples.length > 0 && (
        <MotionSparkline
          samples={debug.samples}
          threshold={debug.threshold}
          candidates={result.candidates ?? []}
        />
      )}
      </div>
    </details>
  );
}

function MotionSparkline({
  samples,
  threshold,
  candidates,
}: {
  samples: Array<{ time: number; smoothedMotionScore: number }>;
  threshold: number;
  candidates: DetectionCandidate[];
}) {
  const max = Math.max(threshold, ...samples.map((sample) => sample.smoothedMotionScore), 0.001);
  const firstTime = samples[0]?.time ?? 0;
  const lastTime = samples[samples.length - 1]?.time ?? firstTime + 1;
  const timeSpan = Math.max(0.001, lastTime - firstTime);
  const points = samples
    .map((sample, index) => {
      const x = samples.length <= 1 ? 0 : (index / (samples.length - 1)) * 100;
      const y = 28 - (sample.smoothedMotionScore / max) * 26;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");

  return (
    <svg className="motion-graph full-span" viewBox="0 0 100 30" preserveAspectRatio="none" aria-label="Motion curve">
      <line x1="0" x2="100" y1={28 - (threshold / max) * 26} y2={28 - (threshold / max) * 26} />
      <polyline points={points} />
      {candidates
        .filter((candidate) =>
          candidate.kind.includes("Earliest Visible Motion") ||
          candidate.kind.includes("Committed Launch") ||
          candidate.kind.includes("Largest Early Motion Spike") ||
          candidate.kind.includes("Possible preload")
        )
        .slice(0, 5)
        .map((candidate) => {
          const x = clamp(((candidate.rawTime - firstTime) / timeSpan) * 100, 0, 100);
          return (
            <line
              key={`${candidate.rawTime}-${candidate.kind}`}
              className={`candidate-marker ${motionMarkerClass(candidate.kind)}`}
              x1={x}
              x2={x}
              y1="1"
              y2="29"
            />
          );
        })}
    </svg>
  );
}

function buildAudioStartResult(audio: AudioStartResult): StartSignalDetectionResult {
  const rawTime = audio.rawTime ?? 0;
  return {
    detected: audio.found,
    rawTime: audio.rawTime,
    confidence: audio.confidence,
    reason: audio.reason,
    threshold: 0,
    candidates: audio.found ? [{
      rawTime,
      confidence: audio.confidence,
      reason: audio.reason,
      score: audio.sequence?.length ?? 0,
      kind: "Changed-pitch final start beep",
      method: "Pitch-coded start audio detection",
      persistenceFrames: audio.sequence?.length,
    }] : [],
    debug: {
      zoneExists: false,
      detectionMethod: "Pitch-coded start audio detection",
      audioTimingWindow: audio.timingWindow,
      framesSampled: audio.segments.length,
      maxColorDistance: 0,
      threshold: 0,
      detectedCrossings: [],
      detectedRawTime: audio.rawTime,
      selectedCandidateTime: audio.rawTime,
      selectedCandidateReason: audio.reason,
      samples: [],
    },
  };
}

function startSourceForResult(result: StartSignalDetectionResult): TimestampSource {
  return result.debug.detectionMethod?.startsWith("Fused")
    ? "Fused start detection"
    : result.debug.detectionMethod === "Motion-based start estimate"
      ? "Motion-based estimate"
      : "Start light detection";
}

function startSourceForCandidate(candidate: DetectionCandidate): TimestampSource {
  return candidate.method?.startsWith("Start fusion")
    ? "Fused start detection"
    : candidate.method === "Motion-based start estimate"
      ? "Motion-based estimate"
      : "Start light detection";
}

function normalizeZone(zone: NormalizedZone): NormalizedZone {
  return {
    ...zone,
    x1: Math.min(zone.x1, zone.x2),
    y1: Math.min(zone.y1, zone.y2),
    x2: Math.max(zone.x1, zone.x2),
    y2: Math.max(zone.y1, zone.y2),
  };
}

function omitZone(zones: Partial<Record<ZoneId, NormalizedZone>>, zoneId: ZoneId) {
  const next = { ...zones };
  delete next[zoneId];
  return next;
}

function zoneLabel(zoneId: ZoneId) {
  return ZONES.find((zone) => zone.id === zoneId)?.label ?? zoneId;
}

function zoneArea(zone: NormalizedZone) {
  return Math.abs(zone.x2 - zone.x1) * Math.abs(zone.y2 - zone.y1);
}

function rgbDistance(rgbA: RGB, rgbB: RGB) {
  return roundTime(Math.sqrt((rgbA.r - rgbB.r) ** 2 + (rgbA.g - rgbB.g) ** 2 + (rgbA.b - rgbB.b) ** 2));
}

function yesNo(value: boolean) {
  return value ? "Yes" : "No";
}

function formatTime(value: number | null) {
  return value === null ? "Not set" : `${value.toFixed(3)}s`;
}

function formatSignedTime(value: number) {
  const rounded = Math.abs(value) < 0.0005 ? 0 : value;
  return `${rounded >= 0 ? "+" : ""}${rounded.toFixed(3)}s`;
}

function formatOptionalTime(value: number | undefined) {
  return value === undefined ? "n/a" : `${value.toFixed(3)}s`;
}

function diff(valueA: number | null, valueB: number | null) {
  if (valueA === null || valueB === null) {
    return null;
  }
  return roundTime(valueA - valueB);
}

async function captureCandidatePreviewFrames(video: HTMLVideoElement, rawTime: number): Promise<CandidatePreviewFrames> {
  try {
    const captureAt = async (time: number) => {
      await seekTo(video, clamp(time, 0, Math.max(0, video.duration - 0.001)));
      return captureFrame(video).dataUrl;
    };

    return {
      before: await captureAt(rawTime - 0.1),
      exact: await captureAt(rawTime),
      after: await captureAt(rawTime + 0.1),
    };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Unknown preview capture error.",
    };
  }
}

function movementCandidateKey(candidate: DetectionCandidate) {
  return `${candidate.rawTime.toFixed(3)}-${candidate.kind}`;
}

function movementDefinitionLabel(definition: FirstMovementDefinition) {
  return definition === "committed" ? "Committed Launch" : "Earliest Visible Motion";
}

function motionMarkerClass(kind: string) {
  if (kind.includes("Committed Launch")) {
    return "committed";
  }
  if (kind.includes("Largest Early Motion Spike")) {
    return "largest";
  }
  if (kind.includes("Possible preload")) {
    return "preload";
  }
  return "earliest";
}

function parseOptionalNumber(value: string) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && value.trim() !== "" ? parsed : null;
}

async function writeFileToDirectory(directoryHandle: any, fileName: string, content: string) {
  const fileHandle = await directoryHandle.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(content);
  await writable.close();
}

function slugify(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    || "climbiq-session";
}



export default App;
