import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { focusReviewOpener } from "../lib/reviewFocus";
import "./MobileWorkflow.css";

export interface MobileWorkflowProps {
  hasVideo: boolean;
  hasResults: boolean;
  analysisRunning: boolean;
  savedCount: number;
}

export type NextStepStage = "waiting" | "loading" | "ready" | "analyzing" | "tracking" | "review-start" | "review-finish" | "select-climber" | "preparing-climber" | "results";

export interface NextStepCardProps {
  stage: NextStepStage;
  status?: string;
  /** Raw video time of an automatic start that still needs a look. */
  suggestedStart?: number;
  children?: ReactNode;
  onAnalyze?: () => void;
  onReview?: () => void;
  onChooseVideo?: () => void;
  onCancel?: () => void;
  onSelectClimber?: () => void;
  saved?: boolean;
  canCompare?: boolean;
}

type WorkflowDestination = "upload" | "video-review" | "results" | "saved-attempts";

const DESTINATIONS: ReadonlyArray<{ id: WorkflowDestination; label: string; icon: ReactNode }> = [
  {
    id: "upload",
    label: "Time",
    icon: <><path d="M12 16V4m-4 4 4-4 4 4" /><path d="M5 14v5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5" /></>,
  },
  {
    id: "video-review",
    label: "Review",
    icon: <><rect x="3.5" y="4.5" width="17" height="15" /><path d="m10 9 5 3-5 3Z" /></>,
  },
  {
    id: "results",
    label: "Results",
    icon: <><path d="M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm0-12v4.5l3 2" /><path d="M9.5 2.5h5" /></>,
  },
  {
    id: "saved-attempts",
    label: "Saved",
    icon: <path d="M6 4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5V21l-6-4-6 4Z" />,
  },
];

/** Mirrors the document sections; it does not create a separate mobile router. */
export function MobileWorkflow({ hasVideo, hasResults, analysisRunning, savedCount }: MobileWorkflowProps) {
  const [activeDestination, setActiveDestination] = useState<WorkflowDestination>("upload");

  useEffect(() => {
    const media = window.matchMedia("(max-width: 720px)");
    let pendingFrame: number | undefined;

    function updateDestination() {
      pendingFrame = undefined;
      if (!media.matches) return;

      const readingLine = Math.min(window.innerHeight * 0.25, 160);
      // Sections nest inside #upload, so a tie goes to the more specific one.
      let nearest: { id: WorkflowDestination; distance: number } | undefined;
      for (const destination of DESTINATIONS) {
        if (destination.id === "video-review" && (!hasVideo || analysisRunning)) continue;
        if (destination.id === "results" && (!hasResults || analysisRunning)) continue;
        const element = document.getElementById(destination.id);
        if (!element || element.getClientRects().length === 0) continue;
        const rect = element.getBoundingClientRect();
        const distance = readingLine < rect.top
          ? rect.top - readingLine
          : readingLine > rect.bottom
            ? readingLine - rect.bottom
            : 0;
        if (!nearest || distance <= nearest.distance) nearest = { id: destination.id, distance };
      }
      if (nearest) setActiveDestination(nearest.id);
    }

    function scheduleUpdate() {
      if (pendingFrame === undefined) pendingFrame = window.requestAnimationFrame(updateDestination);
    }

    scheduleUpdate();
    window.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate);
    media.addEventListener("change", scheduleUpdate);
    return () => {
      if (pendingFrame !== undefined) window.cancelAnimationFrame(pendingFrame);
      window.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
      media.removeEventListener("change", scheduleUpdate);
    };
  }, [hasVideo, hasResults, analysisRunning, savedCount]);

  return (
    <nav className="mobile-workflow" aria-label="Mobile analysis navigation">
      {DESTINATIONS.map((destination) => {
        const disabledReason = destination.id === "video-review"
          ? !hasVideo ? "Choose a video to review" : analysisRunning ? "Available when analysis stops" : undefined
          : destination.id === "results"
            ? !hasResults ? "Analyze a video to see results" : analysisRunning ? "Available when analysis stops" : undefined
            : undefined;
        const contents = <>
          <span className="mobile-workflow-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {destination.icon}
            </svg>
            {destination.id === "saved-attempts" && savedCount > 0
              ? <span className="mobile-workflow-count" aria-hidden="true">{savedCount > 99 ? "99+" : savedCount}</span>
              : null}
          </span>
          <span>{destination.label}</span>
        </>;
        return disabledReason ? (
          <button key={destination.id} type="button" className="mobile-workflow-item" disabled title={disabledReason} aria-label={`${destination.label}: ${disabledReason}`}>
            {contents}
          </button>
        ) : (
          <a key={destination.id} href={`#${destination.id}`} className="mobile-workflow-item"
            aria-current={activeDestination === destination.id ? "location" : undefined}
            aria-label={destination.id === "saved-attempts" ? `Saved, ${savedCount} ${savedCount === 1 ? "attempt" : "attempts"}` : undefined}
            onClick={() => setActiveDestination(destination.id)}>
            {contents}
          </a>
        );
      })}
    </nav>
  );
}

const STEP_COPY: Record<NextStepStage, { title: string; description: string }> = {
  waiting: { title: "Pick a video.", description: "One climb, with the whole lane in view." },
  loading: { title: "Opening your video", description: "This takes a moment for long clips." },
  ready: { title: "Ready to time.", description: "Full analysis finds your time, splits and body movement. Start & finish only is quicker." },
  analyzing: { title: "Reading your climb", description: "Keep ClimbIQ open until it finishes." },
  tracking: { title: "Your time is in.", description: "Now following your body up the wall. Cancel any time and the clock stays." },
  "review-start": { title: "Check the start.", description: "Step to the frame where the start signal goes, then accept it." },
  "review-finish": { title: "Check the finish.", description: "Find the frame where the climber hits the pad. The clock stops when you accept it." },
  "select-climber": { title: "Which climber is yours?", description: "Start is accepted, but two lanes could be yours. Mark your climber, or set the finish yourself." },
  "preparing-climber": { title: "Opening the start frame", description: "You can mark your climber in a moment." },
  results: { title: "Keep this one?", description: "Save it to compare with your next run." },
};

export function NextStepCard({ stage, status, suggestedStart, onAnalyze, onReview, onChooseVideo, onCancel, onSelectClimber, saved = false, canCompare = false, children }: NextStepCardProps) {
  const copy = stage === "results" && saved
    ? { title: "Saved on this device.", description: canCompare ? "See where you gained or lost time." : "Time another run to compare it with this one." }
    : STEP_COPY[stage];
  const reviewing = stage === "review-start" || stage === "review-finish";
  const action = stage === "waiting" && onChooseVideo
    ? { label: "Choose a video", onClick: onChooseVideo }
    : stage === "ready" && onAnalyze
      ? { label: "Analyze this run", onClick: onAnalyze }
      : stage === "results" && saved && !canCompare && onChooseVideo
        ? { label: "Time another run", onClick: onChooseVideo }
      : stage === "select-climber" && onSelectClimber
        ? { label: "Select climber", onClick: onSelectClimber }
        : reviewing && onReview
          ? { label: stage === "review-finish" ? "Review finish" : suggestedStart === undefined ? "Review start" : `Review suggested start (${suggestedStart.toFixed(3)}s)`, onClick: onReview }
          : undefined;

  return (
    <section className={`next-step-card next-step-${stage}`} aria-label="Your next step">
      <h2>{copy.title}</h2>
      <p className="next-step-description">{copy.description}</p>
      {status ? <p className="next-step-status" role="status">{status}</p> : null}
      <div className="next-step-actions">
        {action ? <button type="button" className="primary next-step-action" onClickCapture={reviewing ? focusReviewOpener : undefined} onClick={action.onClick}>{action.label}</button> : null}
        {stage === "select-climber" && onReview ? <button type="button" onClickCapture={focusReviewOpener} onClick={onReview}>Review finish</button> : null}
        {stage === "analyzing" && onCancel ? <button type="button" onClick={onCancel}>Cancel analysis</button> : null}
        {stage === "preparing-climber" && onCancel ? <button type="button" onClick={onCancel}>Cancel opening frame</button> : null}
        {stage === "results" && (!saved || canCompare) ? <a className="button-link primary next-step-action" href={saved ? "#attempt-comparison" : "#save-analysis"}>
          {saved ? "Compare saved attempts" : "Save this attempt"}</a> : null}
        {children}
      </div>
    </section>
  );
}
