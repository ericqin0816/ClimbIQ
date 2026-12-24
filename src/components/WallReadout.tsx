import type { ReactNode } from "react";
import { holdOutline, holdTurn } from "../lib/holdOutline";
import { SPEED_ROUTE_BOLTS } from "../lib/speedRouteBoltGrid";
import "./WallReadout.css";

export interface WallStation {
  id: "start" | "move" | "hold10" | "finish";
  label: string;
  /** Seconds after the start signal. */
  climbTime: number | null;
  rawTime: number | null;
  /** Low-confidence time: shown in amber and named so, never as settled. */
  unsure?: boolean;
  /** Shown instead of a time while the event is missing. */
  action?: ReactNode;
}

export interface WallReadoutProps {
  stations: WallStation[];
  phases?: { bottom: number; top: number; slower: "bottom" | "top" | null };
  /** 0 to 1 while an analysis is running. Height on the wall is progress, not the climber. */
  progress?: number;
  canShow: boolean;
  onShow: (rawTime: number) => void;
  /** Replaces the time list, for example with analysis steps. */
  children?: ReactNode;
}

const WALL_WIDTH = 60;
const WALL_HEIGHT = 300;
/** Twenty units to the metre, drawn a little large so the holds read at this size. */
const HOLD_PATH = `M${holdOutline().map(([x, y]) => `${(x * 26).toFixed(1)} ${(-y * 26).toFixed(1)}`).join("L")}Z`;
const hold10Height = SPEED_ROUTE_BOLTS[9].wall.yMeters / 15;

/** The 15 m lane drawn to scale, bottom to top, with each time at its height. */
export default function WallReadout({ stations, phases, progress, canShow, onShow, children }: WallReadoutProps) {
  const at = (id: WallStation["id"]) => stations.find(station => station.id === id);
  const running = progress !== undefined;
  const reached = running ? progress
    : at("finish")?.climbTime != null ? 1 : at("hold10")?.climbTime != null ? hold10Height : 0;
  const lit = reached * WALL_HEIGHT;
  return <div className={`wall-readout${running ? " is-running" : ""}`}>
    <svg className="wall-lane" viewBox={`0 0 ${WALL_WIDTH} ${WALL_HEIGHT}`} aria-hidden="true" focusable="false">
      <rect className="wall-panel" width={WALL_WIDTH} height={WALL_HEIGHT} />
      {[1, 2, 3, 4, 5, 6, 7, 8, 9].map(row => <line key={row} className="wall-seam" x1="0" x2={WALL_WIDTH} y1={row * 30} y2={row * 30} />)}
      <line className="wall-seam" x1={WALL_WIDTH / 2} x2={WALL_WIDTH / 2} y1="0" y2={WALL_HEIGHT} />
      <rect className="wall-lit" x="0" width={WALL_WIDTH} y="0" height={WALL_HEIGHT} style={{ transform: `scaleY(${reached})` }} />
      <rect className="wall-pad" x={WALL_WIDTH * .38} y="3" width={WALL_WIDTH * .24} height="7" />
      {SPEED_ROUTE_BOLTS.map(hold => {
        const y = (1 - hold.wall.yMeters / 15) * WALL_HEIGHT;
        const x = hold.wall.xMeters / 3 * WALL_WIDTH;
        const passed = WALL_HEIGHT - y <= lit && reached > 0;
        return <path key={hold.id} className={`wall-hold${passed ? " is-lit" : ""}${hold.id === 10 ? " is-ten" : ""}`}
          d={HOLD_PATH}
          transform={`translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${-holdTurn(hold.id)})`} />;
      })}
    </svg>
    {children ?? <ol className="wall-stations">
      {(["finish", "hold10", "move", "start"] as const).map(id => {
        const station = at(id);
        if (!station) return null;
        const time = station.climbTime === null ? "–.–––" : station.climbTime.toFixed(3);
        const contents = <><span className="wall-station-name">{station.label}{station.unsure && <small>Low confidence</small>}</span>
          <span className="wall-station-time">{time}</span></>;
        return <li key={id} className={`wall-station at-${id}${station.climbTime === null ? " is-empty" : ""}${station.unsure ? " is-unsure" : ""}`}>
          {station.climbTime !== null && station.rawTime !== null && canShow
            ? <button type="button" className="wall-station-row" title="Show this frame in the video" onClick={() => onShow(station.rawTime!)}
                aria-label={`${station.label}, ${time} seconds${station.unsure ? ", low confidence" : ""}. Show in video`}>
                {contents}<svg className="wall-station-play" viewBox="0 0 10 12" aria-hidden="true"><path d="M1 1v10l8-5z" /></svg>
              </button>
            : <div className="wall-station-row">{contents}</div>}
          {station.action}
        </li>;
      })}
      {phases && <>
        <li className={`wall-phase at-top${phases.slower === "top" ? " is-slower" : ""}`}>
          <span>Top{phases.slower === "top" ? ", slower" : ""}</span><strong>{phases.top.toFixed(3)}</strong></li>
        <li className={`wall-phase at-bottom${phases.slower === "bottom" ? " is-slower" : ""}`}>
          <span>Bottom{phases.slower === "bottom" ? ", slower" : ""}</span><strong>{phases.bottom.toFixed(3)}</strong></li>
      </>}
    </ol>}
  </div>;
}
