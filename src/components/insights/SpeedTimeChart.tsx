import { useId, useMemo, type KeyboardEvent, type PointerEvent } from "react";
import type { BiomechanicsFrame, BiomechanicsResult } from "../../types";
import { describeSpeedTrace, holdLevel, type WallPace } from "../../lib/biomechanicsPresentation";
import { sourceSampleTime } from "../../lib/sourceSampleTiming";
import type { RouteSplitAnalysis } from "../../lib/routeSplits";
import { useElementWidth } from "./useElementWidth";

const LEFT = 30, RIGHT = 10, TOP = 24, PLOT = 150;

/** Speed against the clock, with the scrubber as its time axis. */
export function SpeedTimeChart({ result, pace, splits, rough, currentTime, cursor, onHover, onSeek, disabled }: {
  result: BiomechanicsResult; pace: WallPace; splits: RouteSplitAnalysis; rough: boolean; currentTime: number;
  cursor: BiomechanicsFrame | undefined;
  onHover: (frame: BiomechanicsFrame | null) => void; onSeek: (time: number) => void; disabled: boolean;
}) {
  const [box, width] = useElementWidth<HTMLDivElement>(340);
  const id = useId().replace(/\W/g, "");
  const start = result.startRawTime, end = result.endRawTime, duration = Math.max(.001, end - start);
  const { chunks, gaps, coverage } = useMemo(() => describeSpeedTrace(result), [result]);
  const samples = useMemo(() => chunks.flat(), [chunks]);
  const peak = Math.max(1, Math.ceil(Math.max(0, ...samples.map(frame => frame.speedMps ?? 0))));
  const x = (time: number) => LEFT + Math.max(0, Math.min(1, (time - start) / duration)) * (width - LEFT - RIGHT);
  const y = (speed: number) => TOP + PLOT - Math.min(1, speed / peak) * PLOT;
  const point = (frame: BiomechanicsFrame) => `${x(sourceSampleTime(frame)).toFixed(1)},${y(frame.speedMps!).toFixed(1)}`;
  const tick = duration <= 7 ? 1 : duration <= 16 ? 2 : duration <= 40 ? 5 : 10;
  const inside = currentTime >= start && currentTime <= end;
  const at = Math.max(start, Math.min(end, currentTime));
  const markerTime = cursor ? sourceSampleTime(cursor) : at;

  function pick(event: PointerEvent<SVGSVGElement>): BiomechanicsFrame | null {
    const time = start + (event.clientX - event.currentTarget.getBoundingClientRect().left - LEFT) / (width - LEFT - RIGHT) * duration;
    let best: BiomechanicsFrame | null = null, distance = 1.2 * pace.sampleSeconds;
    for (const frame of samples) {
      const next = Math.abs(sourceSampleTime(frame) - time);
      if (next < distance) { best = frame; distance = next; }
    }
    return best;
  }
  function seek(event: PointerEvent<SVGSVGElement>) {
    if (disabled) return;
    const rect = event.currentTarget.getBoundingClientRect();
    onSeek(Math.max(start, Math.min(end, start + (event.clientX - rect.left - LEFT) / (width - LEFT - RIGHT) * duration)));
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // Arrows step one tracked sample, so every press lands on a measured frame.
    const direction = event.key === "ArrowRight" || event.key === "ArrowUp" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowDown" ? -1 : 0;
    const large = event.key === "PageUp" ? 1 : event.key === "PageDown" ? -1 : 0;
    if (!direction && !large) return;
    event.preventDefault();
    if (large) { onSeek(Math.max(start, Math.min(end, at + large))); return; }
    const next = direction > 0 ? result.frames.find(frame => frame.rawTime > at + .02 && frame.rawTime <= end)
      : [...result.frames].reverse().find(frame => frame.rawTime < at - .02 && frame.rawTime >= start);
    onSeek(next?.rawTime ?? (direction > 0 ? end : start));
  }
  const height = cursor?.smoothedWallCom?.yMeters;
  const value = `${(at - start).toFixed(1)} seconds. ${height === undefined ? "Not tracked here." : `${rough ? "About " : ""}${height.toFixed(1)} metres up, level with hold ${holdLevel(height, pace.holds)}${cursor?.speedMps === undefined ? "" : `, ${cursor.speedMps.toFixed(1)} metres per second`}.`}`;

  return <figure className="velocity-chart-figure">
    <figcaption><strong>Against the clock</strong><span>Drag to scrub the video.</span></figcaption>
    <div ref={box}>
      <svg width={width} height={TOP + PLOT + 24} viewBox={`0 0 ${width} ${TOP + PLOT + 24}`} role="img" className="speed-time" data-disabled={disabled || undefined}
        aria-label={`Speed over ${duration.toFixed(1)} seconds of climbing, continuously tracked for ${Math.round(coverage * 100)} percent of it. Hatched parts were not tracked.`}
        onPointerDown={event => { if (disabled) return; event.currentTarget.setPointerCapture(event.pointerId); seek(event); }}
        onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) { onHover(null); seek(event); } else if (event.pointerType !== "touch") onHover(pick(event)); }}
        onPointerLeave={() => onHover(null)}>
        <defs><pattern id={`${id}h`} width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line className="wp-hatch" x1="0" y1="0" x2="0" y2="7" /></pattern></defs>
        <text className="wp-tick" x="0" y={12}>m/s</text>
        {gaps.map(gap => <rect key={gap.startRawTime} className="speed-missing-interval" fill={`url(#${id}h)`} y={TOP} height={PLOT}
          x={x(gap.startRawTime)} width={Math.max(0, x(gap.endRawTime) - x(gap.startRawTime))}><title>Not tracked</title></rect>)}
        {[0, peak / 2, peak].map(speed => <g key={speed}>
          <line className={speed ? "wp-grid" : "wp-axis"} x1={LEFT} x2={width - RIGHT} y1={y(speed)} y2={y(speed)} />
          <text className="wp-tick" textAnchor="end" x={LEFT - 7} y={y(speed) + 4}>{speed}</text>
        </g>)}
        {Array.from({ length: Math.floor(duration / tick) + 1 }, (_, index) => index * tick).map(second =>
          <text key={second} className="wp-tick" textAnchor="middle" x={x(start + second)} y={TOP + PLOT + 18}>{second}{second === 0 ? " s" : ""}</text>)}
        {[splits.oneThird, splits.twoThirds].map(crossing => crossing.rawTime !== undefined && <g key={crossing.heightMeters}>
          <line className="wp-section" x1={x(crossing.rawTime)} x2={x(crossing.rawTime)} y1={TOP - 6} y2={TOP + PLOT} />
          <text className="wp-tick" x={x(crossing.rawTime) + 4} y={12}>{crossing.heightMeters.toFixed(0)} m</text>
        </g>)}
        {chunks.map(chunk => chunk.length > 1 ? <g key={chunk[0].rawTime}>
          <polygon className="speed-area" points={`${x(sourceSampleTime(chunk[0]))},${y(0)} ${chunk.map(point).join(" ")} ${x(sourceSampleTime(chunk[chunk.length - 1]))},${y(0)}`} />
          <polyline className={rough ? "speed-line rough" : "speed-line"} points={chunk.map(point).join(" ")} />
        </g> : <circle key={chunk[0].rawTime} className="speed-isolated-sample" r="4" cx={x(sourceSampleTime(chunk[0]))} cy={y(chunk[0].speedMps!)}><title>Single sample</title></circle>)}
        {!rough && pace.stalls.map(stall => <rect key={stall.startRawTime} className="speed-stall" x={x(stall.startRawTime)} y={y(0) - 4} width={x(stall.endRawTime) - x(stall.startRawTime)} height="4" />)}
        {(inside || cursor) && <g className="wp-cursor"><line x1={x(markerTime)} x2={x(markerTime)} y1={TOP - 4} y2={TOP + PLOT} />
          {cursor?.speedMps !== undefined && <circle r="5" cx={x(markerTime)} cy={y(cursor.speedMps)} />}</g>}
      </svg>
    </div>
    <input type="range" className="speed-scrub" aria-label="Scrub the run" aria-valuetext={value} min={start} max={end} step="any" value={at} disabled={disabled}
      onKeyDown={onKeyDown} onChange={event => { onHover(null); onSeek(Number(event.target.value)); }} />
    <p className="chart-quality-note i-note">Tracked for {Math.round(coverage * 100)}% of the run, one sample every {pace.sampleSeconds.toFixed(2).replace(/0$/, "")} s. A single spike can be tracking noise.</p>
  </figure>;
}
