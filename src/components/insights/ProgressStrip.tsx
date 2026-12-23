import { useState } from "react";
import type { TrainingLog, TrainingLogEntry } from "../../lib/savedAttemptSearch";
import { formatDay } from "./formatDay";
import { useElementWidth } from "./useElementWidth";

const SLOT = 48, TOP = 30, PLOT = 112, REVIEW_ROW = 26, DATES = 28;

/** Every climb in date order. Each column opens its attempt, so the targets stay 44px wide. */
export function ProgressStrip({ log, disabled, onOpen }: { log: TrainingLog; disabled: boolean; onOpen: (sessionId: string) => void }) {
  const [box, width] = useElementWidth<HTMLDivElement>(358);
  const [active, setActive] = useState<string | null>(null);
  const shown = log.entries.slice(-Math.max(2, Math.min(16, Math.floor(width / SLOT))));
  const slot = width / shown.length;
  const timed = shown.filter(entry => entry.row.totalSeconds !== null);
  const values = timed.map(entry => entry.row.totalSeconds!);
  const best = log.best?.row.totalSeconds ?? undefined;
  if (best !== undefined) values.push(best);
  const low = Math.min(...values), high = Math.max(...values);
  // A floor on the range stops a few hundredths looking like a leap.
  const span = Math.max(high - low, .5), middle = (high + low) / 2;
  const untimed = timed.length < shown.length;
  const height = TOP + PLOT + (untimed ? REVIEW_ROW : 0) + DATES;
  const x = (index: number) => (index + .5) * slot;
  const y = (seconds: number) => TOP + 8 + (middle + span / 2 - seconds) / span * (PLOT - 34);
  const at = (entry: TrainingLogEntry) => entry.row.totalSeconds === null ? TOP + PLOT + REVIEW_ROW / 2 : y(entry.row.totalSeconds);
  const line = shown.map((entry, index) => ({ entry, index })).filter(({ entry }) => !entry.row.needsReview);
  // Labels sit above, except at a dip, where the lines either side run through that space.
  const labelTop = (entry: TrainingLogEntry, index: number) => {
    const near = line.filter(item => item.index !== index && Math.abs(item.index - index) <= 2).map(item => at(item.entry));
    const dip = entry.row.totalSeconds !== null && near.length > 0 && near.every(value => value < at(entry));
    return at(entry) + (dip ? 9 : -27);
  };
  const picked = shown.find(entry => entry.lineage === active);
  const bestY = best === undefined ? 0 : y(best);

  return <div className="progress-strip">
    <div className="progress-head">
      <h4>{shown.length < log.entries.length ? `Last ${shown.length} climbs` : "Every climb"}</h4>
      <p className="i-note" aria-hidden="true">{picked ? `${picked.row.session.name}, ${formatDay(picked.row.session.date) || "no date"}` : "Lower is faster"}</p>
    </div>
    <div ref={box} className="progress-plot" style={{ height }}>
      <svg width={width} height={height} aria-hidden="true">
        {best !== undefined && <line className="ps-best" x1={0} x2={width} y1={bestY} y2={bestY} />}
        {line.length > 1 && <polyline points={line.map(({ entry, index }) => `${x(index).toFixed(1)},${at(entry).toFixed(1)}`).join(" ")} />}
        {shown.map((entry, index) => <circle key={entry.lineage} cx={x(index)} cy={at(entry)} r={entry.lineage === active ? 6.5 : 5}
          className={entry.row.needsReview ? "ps-open" : entry === log.best ? "ps-top" : undefined} />)}
      </svg>
      {shown.map((entry, index) => {
        const { session, totalSeconds, needsReview } = entry.row;
        const labelled = entry === log.best || entry.lineage === active || (entry === log.latest && !active) || shown.length <= 3;
        const day = formatDay(session.date, true);
        return <button key={entry.lineage} type="button" className={`i-bare${labelled ? " labelled" : ""}`} disabled={disabled}
          style={{ left: index * slot, width: slot }}
          aria-label={`Open ${session.name}${day ? `, ${formatDay(session.date)}` : ""}, ${totalSeconds === null ? "no time yet" : `${totalSeconds.toFixed(3)} seconds${needsReview ? ", needs review" : ""}`}${entry === log.best ? ", best time" : ""}`}
          onPointerEnter={() => setActive(entry.lineage)} onPointerLeave={() => setActive(null)}
          onFocus={() => setActive(entry.lineage)} onBlur={() => setActive(null)} onClick={() => onOpen(session.id)}>
          <span className="ps-value" style={{ top: labelTop(entry, index) }}>{totalSeconds === null ? "Review" : `${needsReview ? "≈" : ""}${totalSeconds.toFixed(2)}`}</span>
          <span className="ps-day">{day || "–"}</span>
        </button>;
      })}
    </div>
    <ul className="i-legend" aria-hidden="true">
      {best !== undefined && <li><i className="ps-key-best" />Best time</li>}
      {shown.some(entry => entry.row.needsReview) && <li><i className="ps-key-open" />Time needs review</li>}
    </ul>
  </div>;
}
