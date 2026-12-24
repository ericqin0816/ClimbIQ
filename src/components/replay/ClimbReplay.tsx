import { useEffect, useMemo, useRef, useState } from "react";
import type { BiomechanicsResult, SavedAnalysisSession, WallCalibration } from "../../types";
import { buildReplayTrack, type Point3 } from "../../lib/climbReplay";
import { TimerDigits } from "../TimerDigits";
import { reducedMotion, useWallCanvas } from "./useWallCanvas";
import { drawWall, followCamera, wholeWallCamera, type Camera } from "./wallScene";
import "./replay.css";

const SPEEDS = [1, .5, .25] as const;
const blend = (a: number, b: number, share: number) => a + (b - a) * share;
const blendPoint = (a: Point3, b: Point3, share: number): Point3 => [blend(a[0], b[0], share), blend(a[1], b[1], share), blend(a[2], b[2], share)];

/** The tracked climb, played back on a drawn wall, with an earlier run beside it if you want one. */
export default function ClimbReplay({ result, calibration, total, rivals, onShowInVideo }: {
  result: BiomechanicsResult; calibration: WallCalibration | undefined;
  /** The accepted climb time, when there is one. */
  total: number | null;
  rivals: readonly SavedAnalysisSession[];
  onShowInVideo?: (rawTime: number) => void;
}) {
  const track = useMemo(() => buildReplayTrack(result, calibration), [result, calibration]);
  const runs = useMemo(() => rivals.flatMap(session => {
    const other = buildReplayTrack(session.biomechanics?.result, session.biomechanics?.calibration);
    if (!other) return [];
    const marked = (id: string) => session.timestamps.find(item => item.id === id)?.rawTime ?? null;
    const start = marked("startSignal"), finish = marked("finishPad");
    return [{ id: session.id, name: session.name, track: other, total: start !== null && finish !== null ? finish - start : null }];
  }), [rivals]);
  const [rivalId, setRivalId] = useState("");
  const rival = runs.find(run => run.id === rivalId);
  const end = Math.max(track?.duration ?? 0, rival?.track.duration ?? 0);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(1);
  const [whole, setWhole] = useState(false);
  const clock = useRef(0), camera = useRef<Camera | null>(null), section = useRef<HTMLElement>(null), greeted = useRef(false);
  const seek = (next: number) => {
    // A slider rounds its own maximum, so the last few thousandths count as the end.
    clock.current = next > end - .005 ? end : Math.max(0, next); setTime(clock.current); };

  // Plays once, the first time it is scrolled to.
  useEffect(() => {
    if (!section.current || !track || reducedMotion()) return;
    const seen = new IntersectionObserver(([entry]) => { if (entry.isIntersecting && !greeted.current) { greeted.current = true; setPlaying(true); } }, { threshold: .45 });
    seen.observe(section.current);
    return () => seen.disconnect();
  }, [track]);

  const canvas = useWallCanvas((ctx, width, height, elapsed) => {
    if (!track) return false;
    if (playing && elapsed) {
      clock.current = Math.min(end, clock.current + elapsed * speed);
      setTime(clock.current);
      if (clock.current >= end) setPlaying(false);
    }
    const now = clock.current, wide = width > height * .9;
    let center = track.at(Math.min(now, track.duration)).center;
    if (!center) {
      // Between tracked parts the camera drifts on; the climber is not drawn.
      const next = track.path.find(point => point.time >= now) ?? track.path[track.path.length - 1];
      center = [next.x, next.y, 0];
    }
    const wanted = whole ? wholeWallCamera : followCamera(center, wide);
    const from = camera.current, share = !from || !elapsed && !playing && !whole && reducedMotion() ? 1 : 1 - Math.exp(-(elapsed || .016) * 7);
    const next = from ? { eye: blendPoint(from.eye, wanted.eye, share), look: blendPoint(from.look, wanted.look, share), fov: blend(from.fov, wanted.fov, share) } : wanted;
    camera.current = next;
    drawWall(ctx, { width, height, time: now, camera: next, done: now >= track.duration, labels: true,
      runners: [...(rival ? [{ track: rival.track, ghost: true }] : []), { track }] });
    return playing || Math.hypot(next.eye[0] - wanted.eye[0], next.eye[1] - wanted.eye[1], next.eye[2] - wanted.eye[2]) > .01;
  });

  if (!track) return null;
  const moment = track.at(Math.min(time, track.duration)), done = time >= track.duration;
  // The accepted time is the official one. Tracking can stop a few thousandths away from it.
  const shown = done ? total ?? track.duration : time;
  const won = done && rival?.total != null && total !== null ? rival.total - total : undefined;
  const lead = rival && moment.center ? rival.track.at(Math.min(time, rival.track.duration)).center : undefined;
  const gap = lead && moment.center ? moment.center[1] - lead[1] : undefined;
  return <section ref={section} id="replay" className="replay" aria-label="Replay" data-playing={playing}>
    <canvas ref={canvas} className="replay-canvas" role="img"
      aria-label={`Your tracked climb on a drawn wall, at ${time.toFixed(1)} seconds${moment.center ? `, ${moment.center[1].toFixed(1)} metres up` : ", not tracked here"}.`} />
    <div className="replay-panel">
      <h2>Your climb, replayed</h2>
      <TimerDigits value={shown.toFixed(done ? 3 : 2)} tone="solid" />
      <dl className="replay-stats">
        <div><dt>Height</dt><dd>{moment.center ? <>{moment.center[1].toFixed(1)}<small> m</small></> : "–"}</dd></div>
        <div><dt>Speed</dt><dd>{moment.speedMps === undefined ? "–" : <>{moment.speedMps.toFixed(1)}<small> m/s</small></>}</dd></div>
        {rival && <div><dt>Against {rival.name}</dt><dd>{won !== undefined ? <>{Math.abs(won).toFixed(2)}<small> s {won >= 0 ? "faster" : "slower"}</small></> : gap === undefined ? "–" : <>{Math.abs(gap).toFixed(1)}<small> m {gap >= 0 ? "ahead" : "behind"}</small></>}</dd></div>}
      </dl>
      <div className="replay-transport">
        <button type="button" className="primary" onClick={() => { if (!playing && time >= end) seek(0); greeted.current = true; setPlaying(!playing); }}>
          {playing ? "Pause" : time >= end ? "Play again" : "Play"}</button>
        <input type="range" min={0} max={end} step="any" value={time} aria-label="Replay position" aria-valuetext={`${time.toFixed(1)} seconds`}
          style={{ backgroundSize: `${time / end * 100}% 100%` }}
          onChange={event => { greeted.current = true; setPlaying(false); seek(Number(event.target.value)); }} />
      </div>
      <div className="replay-options">
        <fieldset><legend>Speed</legend>{SPEEDS.map(value =>
          <button key={value} type="button" aria-pressed={speed === value} onClick={() => setSpeed(value)}>{value === 1 ? "1×" : value === .5 ? "½×" : "¼×"}</button>)}</fieldset>
        <fieldset><legend>View</legend>
          <button type="button" aria-pressed={!whole} onClick={() => setWhole(false)}>Follow</button>
          <button type="button" aria-pressed={whole} onClick={() => setWhole(true)}>Whole wall</button></fieldset>
      </div>
      {runs.length > 0 && <label className="replay-rival">Race a saved climb
        <select value={rivalId} onChange={event => { setRivalId(event.target.value); seek(0); setPlaying(event.target.value !== ""); }}>
          <option value="">Just this one</option>
          {runs.map(run => <option key={run.id} value={run.id}>{run.name}, {(run.total ?? run.track.duration).toFixed(2)} s</option>)}
        </select></label>}
      {onShowInVideo && <button type="button" className="quiet" onClick={() => { setPlaying(false); onShowInVideo(result.startRawTime + Math.min(time, track.duration)); }}>See this moment in the video</button>}
      <p className="replay-note">{moment.center ? "Drawn from your body tracking. Depth off the wall is a guess." : "You weren't tracked here, so nothing is drawn."}</p>
    </div>
  </section>;
}
