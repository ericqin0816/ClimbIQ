import ComparisonPlayback from "./ComparisonPlayback";
import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { SavedAnalysisSession } from "../types";
import { attemptComparisonContextKey, compareAttempts, hasComparableTiming, type AttemptComparison, type AttemptComparisonRow } from "../lib/attemptComparison";
import { attemptIdentityConfirmationKey } from "../lib/attemptIdentity";
import { comparisonPlaybackRange } from "../lib/comparisonPlayback";
import { AttemptRace } from "./insights/AttemptRace";
import { getComparisonPick, subscribeComparisonPick } from "./insights/comparisonPick";
import "./insights/insights.css";
import "./AttemptComparisonPanel.css";

const GROUPS = [
  { title: "Whole climb", ids: ["total", "reaction"] },
  { title: "Before and after Hold 10", ids: ["bottom-phase", "top-phase"] },
  { title: "By wall height, from body tracking", ids: ["lower-third", "middle-third", "top-third"] },
];

export default memo(function AttemptComparisonPanel({ sessions }: { sessions: SavedAnalysisSession[] }) {
  const eligibleSessions = useMemo(
    () => sessions.filter(hasComparableTiming).sort((a, b) =>
      (typeof b.date === "string" ? b.date : "").localeCompare(typeof a.date === "string" ? a.date : "") ||
      b.createdAt.localeCompare(a.createdAt)),
    [sessions],
  );
  const [selectedBaselineId, setSelectedBaselineId] = useState("");
  const [selectedCandidateId, setSelectedCandidateId] = useState("");
  const [confirmedIdentityKey, setConfirmedIdentityKey] = useState("");
  const [confirmedContextKey, setConfirmedContextKey] = useState("");
  const target = useRef<HTMLDetailsElement>(null);
  const pick = useSyncExternalStore(subscribeComparisonPick, getComparisonPick, () => null);

  useEffect(() => {
    if (!pick) return;
    setConfirmedIdentityKey("");
    setConfirmedContextKey("");
    setSelectedBaselineId(pick.baselineId);
    setSelectedCandidateId(pick.candidateId);
  }, [pick]);

  useEffect(() => {
    const reveal = () => {
      if (!target.current) return;
      target.current.open = true;
      target.current.focus({ preventScroll: true });
    };
    const onHashChange = () => {
      if (location.hash !== "#attempt-comparison") return;
      reveal();
      target.current?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    };
    const onLink = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a") : null;
      if (link?.getAttribute("href") === "#attempt-comparison") reveal();
    };
    window.addEventListener("hashchange", onHashChange);
    document.addEventListener("click", onLink);
    onHashChange();
    return () => {
      window.removeEventListener("hashchange", onHashChange);
      document.removeEventListener("click", onLink);
    };
  }, [eligibleSessions.length]);

  if (eligibleSessions.length < 2) {
    return (
      <div id="attempt-comparison" className="comparison-empty insight" tabIndex={-1}>
        <h3>Compare two attempts</h3>
        <p>Save two timed attempts and you will see which was quicker, by how much, and where on the wall it happened.</p>
      </div>
    );
  }

  const sessionById = new Map(eligibleSessions.map((session) => [session.id, session]));
  const baselineId = selectedBaselineId && sessionById.has(selectedBaselineId)
    ? selectedBaselineId
    : eligibleSessions[1].id;
  const candidateId = selectedCandidateId && sessionById.has(selectedCandidateId) && selectedCandidateId !== baselineId
    ? selectedCandidateId
    : eligibleSessions.find((session) => session.id !== baselineId)!.id;
  const identityKey = attemptIdentityConfirmationKey(sessionById.get(baselineId)!, sessionById.get(candidateId)!);
  const contextKey = attemptComparisonContextKey(sessionById.get(baselineId)!, sessionById.get(candidateId)!);
  const comparison = compareAttempts(sessionById.get(baselineId)!, sessionById.get(candidateId)!, {
    distinctAttemptsConfirmed: identityKey === confirmedIdentityKey,
    comparisonContextConfirmed: contextKey === confirmedContextKey,
  });
  const visibleRows = comparison.rows.filter((row) => row.baseline || row.candidate);
  const changedPhase = comparison.performanceComparisonAllowed ? comparison.rows
    .filter(row => (row.id === "bottom-phase" || row.id === "top-phase") && (row.outcome === "gained" || row.outcome === "lost"))
    .sort((a, b) => Math.abs(b.deltaSeconds!) - Math.abs(a.deltaSeconds!))[0] : undefined;
  const requestedPhase = changedPhase?.id === "bottom-phase" ? "bottom" : changedPhase?.id === "top-phase" ? "top" : undefined;
  const preferredPhase = requestedPhase && comparisonPlaybackRange(sessionById.get(baselineId)!, requestedPhase) &&
    comparisonPlaybackRange(sessionById.get(candidateId)!, requestedPhase) ? requestedPhase : undefined;

  function chooseBaseline(nextId: string) {
    setConfirmedIdentityKey("");
    setConfirmedContextKey("");
    setSelectedBaselineId(nextId);
    if (nextId === candidateId) {
      setSelectedCandidateId(baselineId);
    }
  }

  function chooseCandidate(nextId: string) {
    setConfirmedIdentityKey("");
    setConfirmedContextKey("");
    setSelectedCandidateId(nextId);
    if (nextId === baselineId) {
      setSelectedBaselineId(candidateId);
    }
  }

  const verdict = describeVerdict(comparison);
  // One scale for every row, wide enough to show the zone that is too small to call.
  const reach = Math.max(0.2, ...visibleRows.map(row => Math.max(Math.abs(row.deltaSeconds ?? 0) * 1.08, (row.comparisonFloorSeconds ?? 0) * 1.5)));
  const option = (session: SavedAnalysisSession) => <option key={session.id} value={session.id}>
    {session.name}{session.date ? ` · ${session.date}` : ""}
  </option>;

  return (
    <details ref={target} id="attempt-comparison" className="comparison-details insight i-fold" tabIndex={-1} open>
      <summary><strong>Compare two attempts</strong></summary>
      <div className="comparison-content">
        <div className="comparison-selectors">
          <label>
            Baseline attempt
            <select aria-label="Baseline attempt" value={baselineId} onChange={(event) => chooseBaseline(event.target.value)}>
              {eligibleSessions.map(option)}
            </select>
          </label>
          <button type="button" onClick={() => chooseBaseline(candidateId)}>Swap</button>
          <label>
            New attempt
            <select aria-label="New attempt" value={candidateId} onChange={(event) => chooseCandidate(event.target.value)}>
              {eligibleSessions.map(option)}
            </select>
          </label>
        </div>

        <div className="comparison-top">
          <div className={`comparison-insight ${verdict.tone}`} aria-live="polite">
            <span className="comparison-scope">{comparison.performanceComparisonAllowed ? "Both runs confirmed comparable" : comparison.identity.relationship === "same-attempt" ? "Annotation comparison only" : "Recorded times only"}</span>
            <strong className="i-lead">{verdict.title}</strong>
            {verdict.lines.map(line => <p key={line}>{line}</p>)}
            {preferredPhase && <a className="comparison-replay-link i-action" href="#comparison-replay" onClick={() => document.getElementById("comparison-replay")?.focus({ preventScroll: true })}>Replay changed {preferredPhase} phase</a>}
          </div>
          <AttemptRace baseline={comparison.baseline} candidate={comparison.candidate} />
        </div>

        <div className="comparison-confirm">
        {comparison.identity.requiresDistinctAttemptConfirmation && <label className="comparison-identity-check i-check">
          <input type="checkbox" checked={confirmedIdentityKey === identityKey} onChange={event => setConfirmedIdentityKey(event.target.checked ? identityKey : "")} />
          <span>These are two different climbs, not two edits of the same one. Their recording details overlap, so I checked.</span>
        </label>}
        <div className="comparison-context-review">
          <label className="comparison-context-check i-check">
            <input type="checkbox" checked={confirmedContextKey === contextKey}
              disabled={comparison.identity.relationship === "same-attempt" || Boolean(comparison.contextMismatchReason)}
              onChange={event => setConfirmedContextKey(event.target.checked ? contextKey : "")} />
            <span>I checked both recordings: same climber on the same route, comparable normal-speed video clocks, and markers on the same physical events.</span>
          </label>
          <p className="i-note">This is your own check, not independent verification or a timing-accuracy guarantee. If you are not sure, leave it off. The recorded times still show.</p>
        </div>
        </div>
        <section className="comparison-ledger" aria-labelledby="comparison-ledger-heading">
          <h3 id="comparison-ledger-heading">Where the time changed</h3>
          <p className="i-note">Bars to the left took less time in the new attempt. Anything inside the grey zone is too small to call.</p>
          <div className="comparison-table" role="table" aria-label="Saved attempt timing comparison">
            <div role="rowgroup"><div className="comparison-row comparison-header" role="row">
              <span role="columnheader">Section</span>
              <span role="columnheader">Baseline</span>
              <span role="columnheader">New</span>
              <span role="columnheader">Change</span>
            </div></div>
            {GROUPS.map(group => {
              const rows = visibleRows.filter(row => group.ids.includes(row.id));
              return rows.length > 0 && <div key={group.title} role="rowgroup" aria-label={group.title}>
                <p className="comparison-group" aria-hidden="true">{group.title}</p>
                {rows.map(row => <ComparisonRow key={row.id} row={row} reach={reach} />)}
              </div>;
            })}
          </div>
        </section>

        <ComparisonPlayback key={identityKey} baseline={sessionById.get(baselineId)!} candidate={sessionById.get(candidateId)!} preferredPhase={preferredPhase} />

        <details className="i-fold comparison-limits">
          <summary>How sure is this?</summary>
          <div className="i-fold-body">
            <div className="comparison-quality">
              <EvidenceQuality label="Baseline" session={comparison.baseline} />
              <EvidenceQuality label="New attempt" session={comparison.candidate} />
            </div>
            <ul className="comparison-note">
              <li>Timing changes under 0.100s are never called. Body-motion timing needs 0.200s, and wall-height sections need at least two tracking samples. Coarser video raises the limit.</li>
              <li>These limits are cautious rules, not measured error bars.</li>
              <li>Hold 10 sections need a reviewed contact in both attempts.</li>
              <li>Hold 10 sections and wall-height sections cover the same climb in two ways. Do not add them together.</li>
            </ul>
          </div>
        </details>
      </div>
    </details>
  );
});

/** Words for the verdict. Which changes count is decided in attemptComparison. */
function describeVerdict(comparison: AttemptComparison): { title: string; lines: string[]; tone: string } {
  const { baseline, candidate, rows, identity, primaryInsight } = comparison;
  const total = rows.find(row => row.id === "total");
  if (identity.relationship === "same-attempt") return { tone: "unproven", title: "Same attempt, marked twice.", lines: [primaryInsight] };
  if (comparison.contextMismatchReason) return { tone: "unproven", title: "These two can't be ranked.", lines: [primaryInsight] };
  if (total?.outcome === "identity-review") return { tone: "unproven", title: "Two climbs, or one?", lines: [primaryInsight] };
  if (total?.deltaSeconds === undefined) return { tone: "unproven", title: "No overall result.", lines: [total?.outcome === "review"
    ? "At least one total has low confidence. Review its start and finish first." : primaryInsight] };
  const gap = Math.abs(total.deltaSeconds).toFixed(3);
  const times = `${candidate.name}: ${total.candidate!.valueSeconds.toFixed(3)}s. ${baseline.name}: ${total.baseline!.valueSeconds.toFixed(3)}s.`;
  if (total.outcome === "context-review") return { tone: "unproven", title: `${gap}s apart`,
    lines: [total.deltaSeconds === 0 ? times : `${total.deltaSeconds < 0 ? candidate.name : baseline.name} has the shorter recorded time.`, "Confirm below that the runs are comparable to see a result."] };
  // Hold 10 phases first: they split the climb cleanly. Wall thirds stand in when there are none.
  const detail = (ids: string[]) => rows.filter(row => ids.includes(row.id) && row.deltaSeconds !== undefined);
  const phases = detail(["bottom-phase", "top-phase"]);
  const changed = (phases.length ? phases : detail(["lower-third", "middle-third", "top-third"])).filter(row => row.outcome === "gained" || row.outcome === "lost")
    .sort((a, b) => Math.abs(b.deltaSeconds!) - Math.abs(a.deltaSeconds!))[0];
  const where = changed ? `Biggest change: ${SECTION_NAMES[changed.id] ?? changed.label.toLowerCase()}, ${Math.abs(changed.deltaSeconds!).toFixed(3)}s ${changed.outcome === "gained" ? "faster" : "slower"}.`
    : phases.length || rows.some(row => row.id.endsWith("-third") && row.deltaSeconds !== undefined) ? "No single section changed enough to call."
      : "Review Hold 10 in both attempts to see where it came from.";
  if (total.outcome === "similar") return { tone: "similar", title: "Too close to call.",
    lines: [`${gap}s apart. This timing can only separate more than ${total.comparisonFloorSeconds!.toFixed(3)}s.`, where] };
  return { tone: total.outcome, title: `${gap}s ${total.outcome === "gained" ? "faster" : "slower"} overall`, lines: [times, where] };
}

const SECTION_NAMES: Record<string, string> = {
  "bottom-phase": "from the start to Hold 10", "top-phase": "from Hold 10 to the finish",
  "lower-third": "the lower third", "middle-third": "the middle third", "top-third": "the top third",
};

function ComparisonRow({ row, reach }: { row: AttemptComparisonRow; reach: number }) {
  const at = (seconds: number) => `${50 + Math.max(-1, Math.min(1, seconds / reach)) * 50}%`;
  const delta = row.deltaSeconds, floor = row.comparisonFloorSeconds;
  return (
    <div className={`comparison-row ${row.outcome}`} role="row">
      <span role="rowheader"><strong>{row.label}</strong><small>{evidenceLabel(row)}</small></span>
      <span role="cell"><MetricValue metric={row.baseline} /></span>
      <span role="cell"><MetricValue metric={row.candidate} /></span>
      <span role="cell" className="comparison-delta">
        {delta !== undefined && floor !== undefined && <span className="delta-bar" aria-hidden="true">
          <i className="delta-zone" style={{ left: at(-floor), right: `calc(100% - ${at(floor)})` }} />
          {delta !== 0 && <i className="delta-fill" style={delta < 0 ? { left: at(delta), right: "50%" } : { left: "50%", right: `calc(100% - ${at(delta)})` }} />}
          <i className="delta-zero" />
        </span>}
        <strong>{formatDelta(row)}</strong>
        {floor !== undefined && <small>Callable above {floor.toFixed(3)}s</small>}
      </span>
    </div>
  );
}

function MetricValue({ metric }: { metric: AttemptComparisonRow["baseline"] }) {
  if (!metric) return <>–</>;
  return <>{metric.confidence === "Low" || metric.confidence === "None" ? "≈" : ""}{metric.valueSeconds.toFixed(3)}s{metric.confidence !== "High" && <small>{metric.confidence} confidence</small>}</>;
}

function EvidenceQuality({
  label,
  session,
}: {
  label: string;
  session: ReturnType<typeof compareAttempts>["baseline"];
}) {
  return (
    <span>
      <small>{label} evidence</small>
      <strong>{session.trackingQuality ?? (session.trackingNote ? "Tracking is out of date" : "Timing only")}</strong>
      {session.trackingNote && <small>{session.trackingNote}</small>}
      {session.trackingCoverage !== undefined && <small>{Math.round(session.trackingCoverage * 100)}% climber tracking</small>}
    </span>
  );
}

function formatDelta(row: AttemptComparisonRow): string {
  if (row.outcome === "context-review") return `${row.deltaSeconds! > 0 ? "+" : row.deltaSeconds! < 0 ? "−" : ""}${Math.abs(row.deltaSeconds!).toFixed(3)}s · Recorded difference`;
  if (row.outcome === "identity-review") return row.deltaSeconds === undefined ? "Confirm distinct attempts"
    : `${row.deltaSeconds > 0 ? "+" : row.deltaSeconds < 0 ? "−" : ""}${Math.abs(row.deltaSeconds).toFixed(3)}s · Annotation difference`;
  if (row.outcome === "review") return "Low confidence, not compared";
  if (row.deltaSeconds === undefined) return "Not comparable";
  if (row.outcome === "similar") return `${row.deltaSeconds > 0 ? "+" : row.deltaSeconds < 0 ? "−" : ""}${Math.abs(row.deltaSeconds).toFixed(3)}s · Too close to call`;
  return `${row.deltaSeconds > 0 ? "+" : "−"}${Math.abs(row.deltaSeconds).toFixed(3)}s ${row.outcome === "gained" ? "faster" : "slower"}`;
}

const EVIDENCE = { "Accepted timing": "From your markers", "Reviewed Hold 10": "Reviewed Hold 10", "COM wall estimate": "Estimate" } as const;
function evidenceLabel(row: AttemptComparisonRow): string {
  const evidence = row.candidate?.evidence ?? row.baseline?.evidence;
  return evidence ? EVIDENCE[evidence] : "Unavailable";
}
