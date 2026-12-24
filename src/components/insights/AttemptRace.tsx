import type { AttemptMetric, AttemptMetricId, AttemptSummary } from "../../lib/attemptComparison";

/** Both runs on one clock from zero, split at Hold 10 when both contacts were reviewed. */
export function AttemptRace({ baseline, candidate }: { baseline: AttemptSummary; candidate: AttemptSummary }) {
  const metric = (summary: AttemptSummary, id: AttemptMetricId) => summary.metrics.find(item => item.id === id);
  const lanes = [{ side: "baseline", role: "Baseline", summary: baseline }, { side: "candidate", role: "New", summary: candidate }]
    .map(lane => ({ ...lane, total: metric(lane.summary, "total"), bottom: metric(lane.summary, "bottom-phase") }));
  if (!lanes.every(lane => lane.total)) return null;
  const longest = Math.max(...lanes.map(lane => lane.total!.valueSeconds));
  const split = lanes.every(lane => lane.bottom);
  const gap = Math.abs(lanes[0].total!.valueSeconds - lanes[1].total!.valueSeconds);
  const share = (seconds: number) => `${seconds / longest * 100}%`;
  const weak = (value: AttemptMetric) => value.confidence === "Low" || value.confidence === "None";
  return <figure className="attempt-race">
    <figcaption className="i-sr">Both runs on the same clock{split ? ", split at Hold 10" : ""}. {lanes.map(lane => `${lane.summary.name}: ${lane.total!.valueSeconds.toFixed(3)} seconds.`).join(" ")}</figcaption>
    {lanes.map(({ side, role, summary, total, bottom }) => <div key={side} className={`race-lane ${side}${weak(total!) ? " weak" : ""}`} aria-hidden="true">
      <p><span><small>{role}</small> {summary.name}</span><strong>{total!.valueSeconds.toFixed(3)}s</strong></p>
      <div className="race-track">
        <div className="race-bar" style={{ width: share(total!.valueSeconds) }}>{split
          ? <><i style={{ width: `${bottom!.valueSeconds / total!.valueSeconds * 100}%` }} /><i /></> : <i />}</div>
        {gap > 0.0005 && total!.valueSeconds < longest && <span className="race-gap" />}
      </div>
    </div>)}
    {split && <p className="i-note" aria-hidden="true">The break in each bar is Hold 10.</p>}
  </figure>;
}
