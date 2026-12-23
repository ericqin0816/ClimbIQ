import { useId, useMemo, type PointerEvent } from "react";
import type { BiomechanicsFrame, BiomechanicsResult } from "../../types";
import { chartMetricChunks, formatMeters, holdLevel, type WallBand, type WallPace } from "../../lib/biomechanicsPresentation";
import { STANDARD_SPEED_HOLDS } from "../../lib/standardSpeedRoute";
import { useElementWidth } from "./useElementWidth";

const WALL = 15;
const NUMBERED = new Set([1, 5, 10, 15, 20]);

/** The lane, drawn to scale, with climbing speed and the clock lined up beside it. */
export function WallPaceChart({ result, pace, rough, cursor, onHover, onSeek, disabled }: {
  result: BiomechanicsResult; pace: WallPace; rough: boolean;
  cursor: BiomechanicsFrame | undefined;
  onHover: (frame: BiomechanicsFrame | null) => void; onSeek: (time: number) => void; disabled: boolean;
}) {
  const [box, width] = useElementWidth<HTMLDivElement>(340);
  const id = useId().replace(/\W/g, "");
  const chunks = useMemo(() => chartMetricChunks(result.frames), [result]);
  const samples = useMemo(() => chunks.flat(), [chunks]);
  const height = width < 460 ? 555 : 645;
  const top = 30, scale = height / WALL, lane = 38, laneWidth = scale * 3;
  const clockX = lane + laneWidth + 6, barX = clockX + 44, plotRight = width - 34;
  const peak = Math.max(1, Math.ceil(Math.max(0, ...pace.bands.map(band => band.paceMps ?? 0)) * 2) / 2);
  const step = peak > 2 ? 1 : .5;
  const x = (metres: number) => lane + Math.max(-.1, Math.min(3.1, metres)) * scale;
  const y = (metres: number) => top + height - Math.max(0, Math.min(WALL, metres)) * scale;
  const barWidth = (speed: number) => Math.max(2, speed / peak * (plotRight - barX));
  const row = pace.bandMeters * scale, thick = Math.min(24, row - 10);
  const cursorHeight = cursor?.smoothedWallCom?.yMeters;
  const activeHold = cursorHeight === undefined ? null : holdLevel(cursorHeight);
  const isSlow = (band: WallBand) => !rough && pace.slowStretches.some(stretch => band.fromMeters >= stretch.fromMeters && band.toMeters <= stretch.toMeters);
  const slowBand = pace.bands.filter(isSlow).sort((a, b) => a.paceMps! - b.paceMps!)[0];
  const gaps = useMemo(() => pace.bands.reduce<Array<{ from: number; to: number }>>((all, band) => {
    if (band.state !== "gap") return all;
    const last = all[all.length - 1];
    if (last?.to === band.fromMeters) last.to = band.toMeters; else all.push({ from: band.fromMeters, to: band.toMeters });
    return all;
  }, []), [pace]);
  const above = pace.bands.find(band => band.state === "above-finish");
  let lastTick = Infinity;
  const clock = pace.clock.filter(mark => {
    const at = y(mark.heightMeters);
    if (lastTick - at < 15) return false;
    lastTick = at; return true;
  });
  const approx = rough ? "≈" : "";
  const summary = `Climbing speed by wall height, 0 to 15 metres.${pace.typicalPaceMps === undefined ? " Not enough tracking for a typical speed."
    : ` Typical ${rough ? "about " : ""}${pace.typicalPaceMps.toFixed(1)} metres per second.`}${!rough && pace.slowest ? ` Slowest stretch ${formatMeters(pace.slowest.fromMeters)} to ${formatMeters(pace.slowest.toMeters)} metres.` : ""}${
    gaps.length ? ` Not tracked: ${gaps.map(gap => `${formatMeters(gap.from)} to ${formatMeters(gap.to)} metres`).join(", ")}.` : ""}`;

  function frameAt(event: PointerEvent<SVGSVGElement>): BiomechanicsFrame | null {
    const metres = (top + height - (event.clientY - event.currentTarget.getBoundingClientRect().top)) / scale;
    let best: BiomechanicsFrame | null = null, distance = .6;
    for (const frame of samples) {
      const next = Math.abs(frame.smoothedWallCom!.yMeters - metres);
      if (next < distance) { best = frame; distance = next; }
    }
    return best;
  }

  return <figure className="wall-trajectory-figure">
    <figcaption><strong>Up the wall</strong><span>Speed at each height, next to your path. Tap a height to jump the video there.</span></figcaption>
    <div ref={box} className="wall-pace-box">
      <svg width={width} height={height + top + 26} viewBox={`0 0 ${width} ${height + top + 26}`} role="img" aria-label={summary} data-disabled={disabled || undefined}
        onPointerMove={event => { if (event.pointerType !== "touch") onHover(frameAt(event)); }} onPointerLeave={() => onHover(null)}
        onClick={event => { const frame = frameAt(event as unknown as PointerEvent<SVGSVGElement>); if (frame && !disabled) onSeek(frame.rawTime); }}>
        <defs>
          <pattern id={`${id}h`} width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line className="wp-hatch" x1="0" y1="0" x2="0" y2="7" /></pattern>
          <pattern id={`${id}r`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect className="wp-soft" width="5" height="5" /><line className="wp-soft-line" x1="0" y1="0" x2="0" y2="5" /></pattern>
        </defs>
        <text className="wp-head" x={lane} y="16">Wall</text>
        <text className="wp-head" x={clockX} y="16">Time</text>
        <text className="wp-head" x={barX} y="16">Speed, m/s</text>
        <rect x={lane} y={top} width={laneWidth} height={height} className="wall-map-background" />
        {gaps.map(gap => <g key={gap.from}>
          <rect className="wp-gap" fill={`url(#${id}h)`} x={barX} width={plotRight - barX} y={y(gap.to) + 1} height={(gap.to - gap.from) * scale - 2} />
        </g>)}
        {Array.from({ length: Math.floor(peak / step) + 1 }, (_, index) => index * step).map(value => <g key={value}>
          <line className={value ? "wp-grid" : "wp-axis"} x1={barX + value / peak * (plotRight - barX)} x2={barX + value / peak * (plotRight - barX)} y1={top} y2={top + height} />
          <text className="wp-tick" textAnchor="middle" x={barX + value / peak * (plotRight - barX)} y={top + height + 18}>{value}</text>
        </g>)}
        {[0, 5, 10, 15].map(metres => <g key={metres}>
          <line className="wp-section" x1={lane} x2={plotRight} y1={y(metres)} y2={y(metres)} />
          <text className="wp-tick" textAnchor="end" x={lane - 6} y={y(metres) + (metres === 15 ? 9 : metres ? 4 : 0)}>{metres} m</text>
        </g>)}
        {STANDARD_SPEED_HOLDS.map(hold => <g key={hold.id} className={hold.id === activeHold ? "wp-hold active" : "wp-hold"}>
          <circle cx={x(hold.wall.xMeters)} cy={y(hold.wall.yMeters)} r={hold.id === activeHold ? 5 : 3.5} />
          {(NUMBERED.has(hold.id) || hold.id === activeHold) && <text x={lane + laneWidth - 4} textAnchor="end" y={y(hold.wall.yMeters) + 4}>{hold.id}</text>}
        </g>)}
        {chunks.map(chunk => chunk.length > 1
          ? <polyline key={chunk[0].rawTime} className="wp-path" points={chunk.map(frame => `${x(frame.smoothedWallCom!.xMeters)},${y(frame.smoothedWallCom!.yMeters)}`).join(" ")} />
          : <circle key={chunk[0].rawTime} className="wp-path-dot" r="2.5" cx={x(chunk[0].smoothedWallCom!.xMeters)} cy={y(chunk[0].smoothedWallCom!.yMeters)} />)}
        {pace.bands.map(band => {
          if (band.paceMps === undefined) return null;
          const at = y(band.toMeters) + (row - thick) / 2, end = barX + barWidth(band.paceMps), slow = isSlow(band);
          const soft = rough || band.state === "partial";
          return <g key={band.fromMeters}>
            <path className={slow ? "wp-bar slow" : "wp-bar"} fill={soft ? `url(#${id}r)` : undefined} style={soft ? { fill: `url(#${id}r)` } : undefined}
              d={`M${barX} ${at}H${end - 3}q3 0 3 3V${at + thick - 3}q0 3 -3 3H${barX}z`} />
          </g>;
        })}
        {pace.typicalPaceMps !== undefined &&
          <line className="wp-typical" x1={barX + barWidth(pace.typicalPaceMps)} x2={barX + barWidth(pace.typicalPaceMps)} y1={top} y2={top + height} />}
        {gaps.map(gap => <text key={gap.from} className="wp-gap-label" x={barX + 10} y={(y(gap.from) + y(gap.to)) / 2 + 4}>Not tracked</text>)}
        {above && <text className="wp-gap-label" x={barX + 10} y={top + 20}>Above your body<tspan x={barX + 10} dy="15">at the finish</tspan></text>}
        {pace.bands.map(band => band.paceMps !== undefined && (band === slowBand || (band === pace.fastest && !rough) ||
          (cursorHeight !== undefined && cursorHeight >= band.fromMeters && cursorHeight < band.toMeters)) &&
          <text key={band.fromMeters} className="wp-value" x={barX + barWidth(band.paceMps) + 5} y={y(band.toMeters) + row / 2 + 4}>{approx}{band.paceMps.toFixed(1)}</text>)}
        {clock.map(mark => <g key={mark.second}>
          <line className="wp-clock" x1={clockX - 4} x2={clockX + 3} y1={y(mark.heightMeters)} y2={y(mark.heightMeters)} />
          <text className="wp-tick" x={clockX + 7} y={y(mark.heightMeters) + 4}>{mark.second} s</text>
        </g>)}
        {!rough && pace.stalls.map(stall => {
          const at = samples.find(frame => frame.rawTime >= stall.startRawTime);
          return at && <g key={stall.startRawTime} className="wp-stall"><circle r="8" cx={x(at.smoothedWallCom!.xMeters)} cy={y(at.smoothedWallCom!.yMeters)} />
            <path d={`M${x(at.smoothedWallCom!.xMeters) - 2} ${y(at.smoothedWallCom!.yMeters) - 3}v6m4 -6v6`} /></g>;
        })}
        {cursor?.smoothedWallCom && <g className="wp-cursor">
          <line x1={lane} x2={plotRight} y1={y(cursorHeight!)} y2={y(cursorHeight!)} />
          <rect x={clockX - 3} y={y(cursorHeight!) - 10} width="42" height="20" rx="2" />
          <text x={clockX + 18} y={y(cursorHeight!) + 4} textAnchor="middle">{Math.max(0, cursor.climbTime).toFixed(1)} s</text>
          <circle className="trajectory-current" r="6" cx={x(cursor.smoothedWallCom.xMeters)} cy={y(cursorHeight!)} />
        </g>}
      </svg>
    </div>
    <ul className="i-legend">
      <li><i className="wp-key-path" />Your body</li>
      <li><i className="wp-key-hold" />Route hold</li>
      <li><i className={rough ? "i-key wp-key-soft" : "i-key wp-key"} />{rough ? "Approximate speed" : "Your speed"}</li>
      {!rough && slowBand && <li><i className="i-key wp-key-slow" />Slowdown</li>}
      {!rough && pace.bands.some(band => band.state === "partial") && <li><i className="i-key wp-key-soft" />Partly tracked</li>}
      {gaps.length > 0 && <li><i className="i-key i-hatched" />Not tracked</li>}
      {pace.typicalPaceMps !== undefined && <li><i className="wp-key-typical" />Typical {approx}{pace.typicalPaceMps.toFixed(1)} m/s</li>}
      {!rough && pace.stalls.length > 0 && <li><i className="wp-key-stall" />Pause</li>}
    </ul>
  </figure>;
}
