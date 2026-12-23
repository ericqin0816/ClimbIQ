import type { LaneChoice } from "../lib/laneClock/chooseLaneClock";
import type { LaneClock } from "../lib/laneClock/types";
import TimerDigits from "./TimerDigits";
import "./LanePicker.css";

const middle = ({ region }: LaneClock) => region.x + region.width / 2;
const videoTime = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/** What each climb is called: by lane in a race, by order when one lane was climbed again. */
export function laneChoiceLabels({ sameLane, clocks }: Pick<LaneChoice, "sameLane" | "clocks">): string[] {
  if (sameLane) return clocks.map((clock, index) => `Climb ${index + 1} at ${videoTime(clock.start.time)}`);
  const lanes: number[] = [];
  for (const clock of [...clocks].sort((a, b) => middle(a) - middle(b))) {
    if (!lanes.length || middle(clock) - lanes[lanes.length - 1] > clock.region.width / 2) lanes.push(middle(clock));
  }
  const names = clocks.map(clock => {
    const lane = lanes.reduce((best, value, index) => Math.abs(value - middle(clock)) < Math.abs(lanes[best] - middle(clock)) ? index : best, 0);
    return lane === 0 ? "Left lane" : lane === lanes.length - 1 ? "Right lane" : lanes.length === 3 ? "Middle lane" : `Lane ${lane + 1}`;
  });
  // Not a race, or one lane was used twice: the side alone would not say which climb.
  const needsTime = new Set(names).size < names.length || clocks.some(clock => Math.abs(clock.start.time - clocks[0].start.time) > 1);
  return names.map((name, index) => needsTime ? `${name} at ${videoTime(clocks[index].start.time)}` : name);
}

/** The board shows every time it found. Tapping one makes it the clock. */
export default function LanePicker({ choice, onChoose, keptTime, onKeep }: {
  choice: LaneChoice; onChoose: (clock: LaneClock) => void;
  /** An earlier time that stays until one of these is chosen. */
  keptTime?: number; onKeep: () => void;
}) {
  const labels = laneChoiceLabels(choice);
  return <div className="lane-picker" role="group" aria-labelledby="lane-picker-title">
    <h2 id="lane-picker-title">{choice.reason}</h2>
    <div className={choice.sameLane ? "is-repeat" : undefined}>
      {choice.clocks.map((clock, index) => <button key={`${clock.id}:${clock.start.time}`} type="button" onClick={() => onChoose(clock)}
        aria-label={`${labels[index]}, ${clock.total.toFixed(2)} seconds${clock.concerns.length ? `. ${clock.concerns[0]}` : ""}`}>
        <span>{labels[index]}</span>
        <TimerDigits value={clock.total.toFixed(2)} />
        {clock.concerns.length > 0 && <small>{clock.concerns[0]}</small>}
      </button>)}
    </div>
    {keptTime !== undefined && <p>Your last time is still set. <button type="button" className="quiet" onClick={onKeep}>Keep {keptTime.toFixed(3)} s</button></p>}
  </div>;
}
