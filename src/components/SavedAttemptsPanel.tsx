import { Fragment, useMemo, useRef, useState } from "react";
import type { SavedAnalysisSession } from "../types";
import { hasComparableTiming } from "../lib/attemptComparison";
import { buildSavedAttemptRows, buildTrainingLog, searchSavedAttempts, type SavedAttemptFilter, type SavedAttemptSort, type TrainingLog } from "../lib/savedAttemptSearch";
import { pickComparison } from "./insights/comparisonPick";
import { formatDay } from "./insights/formatDay";
import { ProgressStrip } from "./insights/ProgressStrip";
import "./insights/insights.css";
import "./SavedAttemptsPanel.css";

interface SavedAttemptsPanelProps {
  sessions: SavedAnalysisSession[];
  activeSessionId: string | null;
  onLoad: (sessionId: string) => void;
  disabled?: boolean;
  loading?: boolean;
}

const PAGE = 8;

export default function SavedAttemptsPanel({ sessions, activeSessionId, onLoad, disabled = false, loading = false }: SavedAttemptsPanelProps) {
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<SavedAttemptFilter>("all");
  const [sort, setSort] = useState<SavedAttemptSort>("updated");
  const [visibleCount, setVisibleCount] = useState(PAGE);
  const [climber, setClimber] = useState<string>();
  const [picked, setPicked] = useState<string[]>([]);
  const rows = useMemo(() => buildSavedAttemptRows(sessions), [sessions]);
  const matches = useMemo(() => searchSavedAttempts(rows, query, filter, sort), [rows, query, filter, sort]);
  const log = useMemo(() => buildTrainingLog(rows, climber), [rows, climber]);
  const pickable = useMemo(() => new Set(rows.filter(row => row.totalSeconds !== null && hasComparableTiming(row.session)).map(row => row.session.id)), [rows]);

  if (loading) return null;
  if (!sessions.length) return <div className="attempt-library-empty insight">
    <strong className="i-lead">Your training history starts with one run.</strong>
    <p>Time a climb and save it. Your best time, your trend and every past run will live here, even without the video.</p>
    <a className="i-action" href="#upload">Time a climb</a>
  </div>;

  // Picks survive a search, and quietly drop attempts that are no longer saved.
  const chosen = picked.filter(id => pickable.has(id)).map(id => sessions.find(session => session.id === id)!);
  const pair = chosen.length === 2 ? [...chosen].sort((a, b) => (a.date || a.createdAt).localeCompare(b.date || b.createdAt) || a.createdAt.localeCompare(b.createdAt)) : null;
  const toggle = (id: string) => setPicked(held => held.includes(id) ? held.filter(item => item !== id) : [...held.filter(item => pickable.has(item)), id].slice(-2));
  const reset = () => setVisibleCount(PAGE);
  const filtering = query.trim() !== "" || filter !== "all";

  return <div className="attempt-library insight">
    <LogSummary log={log} />
    {log.entries.length > 1 && <div className="recent-attempts" role="group" aria-label="Climbs over time">
      <ProgressStrip log={log} disabled={disabled} onOpen={onLoad} />
    </div>}
    {log.climbers.length > 1 && <label className="attempt-library-climber">Climber
      <select value={log.climber} onChange={event => setClimber(event.target.value)}>
        {log.climbers.map(item => <option key={item.name} value={item.name}>{item.name || "No name saved"} ({item.attempts})</option>)}
      </select>
    </label>}

    <div className="attempt-library-log">
      <div className="attempt-library-heading">
        <h3>All attempts</h3>
        {pickable.size > 1 && <p className="i-note">Tick two to compare them.</p>}
      </div>
      {sessions.length > 1 && <div className="attempt-library-tools">
        <label className="attempt-library-search">Find an attempt
          <input ref={searchRef} type="search" value={query} placeholder="Name, gym, date or notes" onChange={event => { setQuery(event.target.value); reset(); }} />
        </label>
        <label>Show<select value={filter} onChange={event => { setFilter(event.target.value as SavedAttemptFilter); reset(); }}>
          <option value="all">All attempts</option><option value="timed">With a time</option><option value="review">Needs review</option>
        </select></label>
        <label>Order<select value={sort} onChange={event => { setSort(event.target.value as SavedAttemptSort); reset(); }}>
          <option value="updated">Last saved</option><option value="recorded">Date climbed</option>
        </select></label>
      </div>}
      <p className={filtering ? "attempt-library-count i-note" : "i-sr"} role="status">{filtering ? `${matches.length} of ${sessions.length} match` : `${sessions.length} saved`}</p>

      {!matches.length ? <div className="attempt-library-empty">
        <strong>No attempts match this search.</strong>
        <p>Try a name, a gym, a date, or a word from your notes.</p>
        <button type="button" onClick={() => { setQuery(""); setFilter("all"); reset(); searchRef.current?.focus(); }}>Clear search and filters</button>
      </div> : <div className={`saved-session-list attempt-library-list${pickable.size > 1 ? " can-compare" : ""}`}>
        {matches.slice(0, visibleCount).map(({ session, totalSeconds, needsReview }) => {
          const open = session.id === activeSessionId;
          return <Fragment key={session.id}>
            {pickable.size > 1 && (pickable.has(session.id)
              ? <label className="attempt-library-pick"><input type="checkbox" aria-label={`Compare ${session.name}`} checked={picked.includes(session.id)} onChange={() => toggle(session.id)} /></label>
              : <span className="attempt-library-pick" />)}
            <button type="button" className={`attempt-library-row i-bare${open ? " active" : ""}`} onClick={() => onLoad(session.id)} disabled={disabled} aria-current={open ? "true" : undefined}>
              <span className="attempt-library-description"><strong>{session.name}</strong>
                <span>{[formatDay(session.date), session.climberName, session.location].filter(Boolean).join(" · ") || session.videoFileName || "No details saved"}</span>
              </span>
              <span className={`attempt-library-value${needsReview ? " review" : ""}`}>
                <strong>{totalSeconds === null ? "–" : `${needsReview ? "≈" : ""}${totalSeconds.toFixed(3)}s`}</strong>
                {(needsReview || open || session.id === log.best?.row.session.id) && <small>{[
                  open && "Open now", needsReview ? totalSeconds === null ? "No time yet" : "Needs review" : session.id === log.best?.row.session.id && !log.practiceOnly && "Best",
                ].filter(Boolean).join(" · ")}</small>}
              </span>
            </button>
          </Fragment>;
        })}
      </div>}
      {matches.length > visibleCount && <button type="button" className="attempt-library-more" onClick={() => setVisibleCount(count => count + PAGE)}>Show more ({matches.length - visibleCount} left)</button>}

      {chosen.length > 0 && <div className="attempt-library-compare" role="group" aria-label="Compare two attempts">
        <p aria-live="polite">{pair ? <><strong>{pair[0].name}</strong> against <strong>{pair[1].name}</strong></> : <><strong>{chosen[0].name}</strong> picked. Tick one more.</>}</p>
        <div>
          <button type="button" onClick={() => setPicked([])}>Clear</button>
          {pair && <a className="attempt-library-go" href="#attempt-comparison" onClick={() => pickComparison({ baselineId: pair[0].id, candidateId: pair[1].id })}>Compare</a>}
        </div>
      </div>}
    </div>
  </div>;
}

function LogSummary({ log }: { log: TrainingLog }) {
  const { best, latest, verdict } = log;
  const climbs = `${log.entries.length} ${log.entries.length === 1 ? "climb" : "climbs"}`;
  if (!best) return <div className="log-summary">
    <h3 className="i-lead">No finished time yet.</h3>
    <p>{climbs} saved. Open one and check its start and finish to get a time.</p>
  </div>;
  const against = verdict && best !== latest ? best : verdict?.against;
  return <div className="log-summary">
    <h3>{log.practiceOnly ? "Quickest practice clip" : "Best time"}</h3>
    <p className="log-best">{best.row.totalSeconds!.toFixed(3)}<span>s</span></p>
    <p>{[best.row.session.name, formatDay(best.row.session.date)].filter(Boolean).join(", ")}</p>
    {log.practiceOnly ? <p className="i-note">Practice clips, not your climbing. Save a run of your own and this becomes your log.</p>
      : verdict && latest ? <div className={`log-latest ${verdict.kind}`}>
        <p><strong>{verdict.kind === "level" ? "Your latest is level with your best." : verdict.kind === "faster"
          ? `Your latest beat your old best by ${verdict.gapSeconds.toFixed(3)}s.` : `Your latest was ${verdict.gapSeconds.toFixed(3)}s off your best.`}</strong></p>
        <p>{latest.row.session.name}, {latest.row.totalSeconds!.toFixed(3)}s.{verdict.kind === "level" ? ` ${verdict.gapSeconds.toFixed(3)}s apart is too close to call.` : ""}</p>
        {against && <a className="i-action" href="#attempt-comparison" onClick={() => pickComparison({ baselineId: against.row.session.id, candidateId: latest.row.session.id })}>
          Compare latest with {verdict.kind === "faster" ? "old best" : "best"}</a>}
      </div> : <p className="i-note">Save another timed run to see how you are changing.</p>}
    <p className="i-note">Times are read from video.{verdict && " Compare the two runs before calling it progress."}</p>
  </div>;
}
