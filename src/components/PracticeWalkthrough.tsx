import { useLayoutEffect, useRef } from "react";
import { resolveAppAssetUrl } from "../lib/appAssets";
import { practiceRecordings } from "../lib/practiceRecordings";
import "./PracticeWalkthrough.css";

export default function PracticeWalkthrough({ active, disabled, canReview, saved, holdReviewed, bothSaved, revealRequested = false, onRevealHandled, onOpen, onInspect, onReviewHold, onSave }: {
  active: "a" | "b" | null;
  disabled: boolean;
  canReview: boolean;
  saved: boolean;
  holdReviewed: boolean;
  bothSaved: boolean;
  revealRequested?: boolean;
  onRevealHandled?: () => void;
  onOpen(id: "a" | "b"): void;
  onInspect(event: "start" | "finish"): void;
  onReviewHold(): void;
  onSave(): void;
}) {
  const walkthrough = useRef<HTMLElement>(null);
  const revealHandled = useRef(false);
  const handleReveal = useRef(onRevealHandled);
  useLayoutEffect(() => { handleReveal.current = onRevealHandled; }, [onRevealHandled]);
  useLayoutEffect(() => {
    revealHandled.current = false;
    if (!revealRequested || !active) return;
    const onOutsideIntent = (event: Event) => {
      if (revealHandled.current || (event.target instanceof Node && walkthrough.current?.contains(event.target))) return;
      // Cancel immediately, before an outside action or a newly ready frame can
      // render. Only a fresh user-requested practice opening may reveal again.
      revealHandled.current = true;
      handleReveal.current?.();
    };
    document.addEventListener("pointerdown", onOutsideIntent, true);
    document.addEventListener("focusin", onOutsideIntent, true);
    document.addEventListener("keydown", onOutsideIntent, true);
    document.addEventListener("wheel", onOutsideIntent, { capture: true, passive: true });
    return () => {
      document.removeEventListener("pointerdown", onOutsideIntent, true);
      document.removeEventListener("focusin", onOutsideIntent, true);
      document.removeEventListener("keydown", onOutsideIntent, true);
      document.removeEventListener("wheel", onOutsideIntent, true);
    };
  }, [revealRequested, active]);
  useLayoutEffect(() => {
    if (!revealRequested || !active || !canReview || disabled || revealHandled.current) return;
    const step = walkthrough.current?.querySelector<HTMLElement>('[aria-current="step"]');
    if (!step) return;
    revealHandled.current = true;
    step.scrollIntoView({ block: "center", behavior: "instant" });
    step.querySelector<HTMLElement>("button.primary, a.primary")?.focus({ preventScroll: true });
    handleReveal.current?.();
  }, [revealRequested, active, canReview, disabled]);
  const next = !holdReviewed ? "review" : !saved ? "save" : bothSaved ? "compare" : "other";
  const other = active === "a" ? "b" : "a";
  if (!active) return <section ref={walkthrough} className="practice-clips" aria-label="Practice clips">
    <h2>No video yet? Try a practice clip.</h2>
    <div>{(["a", "b"] as const).map(id => {
      const clip = practiceRecordings.find(item => item.id === id)!;
      return <button key={id} type="button" disabled={disabled} onClick={() => onOpen(id)} aria-label={`Open practice ${id.toUpperCase()}`}>
        <img src={resolveAppAssetUrl(`samples/practice-${id}.webp`, import.meta.env.BASE_URL, location.href)} alt="" width="360" height="240" />
        <span><strong>Practice {id.toUpperCase()}</strong><small>{(clip.finish - clip.start).toFixed(1)} s, animated</small></span>
      </button>;
    })}</div>
  </section>;
  return <section ref={walkthrough} className="practice-walkthrough" aria-label="Practice walkthrough">
    <h2>Practice {active.toUpperCase()}</h2>
    <p className="visually-hidden" role="status">{next === "review" ? "Next: check the Hold 10 contact frame."
      : next === "save" ? "Contact reviewed. Next: save this practice attempt."
        : next === "compare" ? "Both practice attempts are saved. Next: compare their timing."
          : `Practice ${active.toUpperCase()} saved. Next: open practice ${other.toUpperCase()}.`}</p>
    <ol>
      <li className={next === "review" ? "practice-current" : "practice-complete"} aria-current={next === "review" ? "step" : undefined}>
        <strong>{holdReviewed ? "Hold 10 checked" : "Check the frames"}</strong>
        <p>Green light is the start, yellow is Hold 10, and the pad changes at the finish.</p>
        <div className="button-row">
          <button className={next === "review" ? "primary" : undefined} disabled={disabled || !canReview} onClick={event => { event.currentTarget.focus({ preventScroll: true }); onReviewHold(); }}>Review practice Hold 10</button>
          <button disabled={disabled || !canReview} onClick={() => onInspect("start")}>View practice start</button>
          <button disabled={disabled || !canReview} onClick={() => onInspect("finish")}>View practice finish</button>
        </div>
      </li>
      <li className={next === "save" ? "practice-current" : saved ? "practice-complete" : undefined} aria-current={next === "save" ? "step" : undefined}>
        <strong>{saved ? "Saved" : "Save it"}</strong>
        <div className="button-row"><button className={next === "save" ? "primary" : undefined} disabled={disabled} onClick={onSave}>Save practice attempt</button></div>
      </li>
      <li className={next === "other" || next === "compare" ? "practice-current" : undefined} aria-current={next === "other" || next === "compare" ? "step" : undefined}>
        <strong>{bothSaved ? "Compare the two" : `Do the same with practice ${other.toUpperCase()}`}</strong>
        <div className="button-row">
          {bothSaved && <a className={next === "compare" ? "button-link primary" : "button-link"} href="#attempt-comparison">Compare saved attempts</a>}
          <button className={next === "other" ? "primary" : undefined} disabled={disabled} onClick={() => onOpen(other)}>Open practice {other.toUpperCase()} as a new attempt</button>
        </div>
      </li>
    </ol>
    <small>These clips are animations with known times. They don't show how accurate ClimbIQ is on real video.</small>
  </section>;
}
