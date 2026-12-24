import type { FrameGrid } from "../laneClock/types";
import { findStartTones, type StartTone } from "./findStartTones";
import { bodyHeight, nearestFrame, readScene, trackClimbers, type Ascent, type Scene } from "./trackClimbers";
import type { ClimbEstimate, ClimbEstimateOptions, ClimbSound, EstimatedStart } from "./types";

/** First-beep pitches of the timing systems in use. Beeps at any other pitch have been music, or another signal. */
const COUNTDOWN_PITCHES = [[546, 568], [868, 893]];
const COUNTDOWN_MINIMUM = 0.6, HORN_MINIMUM = 0.85;
/** How clearly a climber must stand out along the whole path. Allowing less for very clear tones let half of all wrong moments through. */
const CLEAR = 0.8;
/** A tone this clear is a start even when its climber could not be seen. */
const UNMISTAKABLE = 0.9;
/** Sound reaches the phone late, and recordings run it a little behind the picture. */
const SOUND_DELAY = 0.03;
/** The largest error on labelled clips was 0.06 s. */
const MARGIN = 0.08;
/** The video needed around a tone: enough before it to see a cut, enough after it to see a launch. */
const SECONDS_BEFORE = 3, SECONDS_AFTER = 6;

export const NO_START_SOUND = "No start beeps or start horn could be heard, so there is nothing to time from.";
const declined = (reason: string): ClimbEstimate => ({ start: null, reason });

/** Sounds that could have started a climb, best first. */
export function startSounds(sound: ClimbSound | null, { startWindow }: ClimbEstimateOptions = {}): StartTone[] {
  if (!sound) return [];
  return findStartTones(sound.samples, sound.sampleRate).filter(({ kind, time, score, hz }) => (kind === "horn" ? score >= HORN_MINIMUM
    : score >= COUNTDOWN_MINIMUM && COUNTDOWN_PITCHES.some(([low, high]) => hz >= low && hz <= high))
    && (!startWindow || (time >= startWindow.start && time <= startWindow.end))).slice(0, 4);
}

/** The part of the video needed to check these sounds. */
export const videoWindow = (tones: StartTone[]) => ({
  start: Math.max(0, Math.min(...tones.map(({ time }) => time)) - SECONDS_BEFORE),
  end: Math.max(...tones.map(({ time }) => time)) + SECONDS_AFTER,
});

/** Accept a start sound only when the picture shows a climb beginning right after it. */
export function estimateClimb(grid: FrameGrid, tones: StartTone[]): ClimbEstimate {
  if (!tones.length) return declined(NO_START_SOUND);
  const scene = readScene(grid), checks = tones.map(tone => launchAfter(scene, tone));
  const good = tones.filter((_, index) => !("doubt" in checks[index]));
  if (!good.length) return declined(checks.flatMap(check => "doubt" in check ? [check.doubt] : [])[0]);
  if (tones.some(tone => tone !== good[0] && (good.includes(tone) || tone.score >= UNMISTAKABLE))) {
    return declined("This video has more than one climb start. Choose the part with yours, then run again.");
  }
  const [{ kind, time }] = good, climber = launchArea(grid, checks[tones.indexOf(good[0])], time);
  return {
    start: { time: Math.max(0, time - SOUND_DELAY), plusOrMinus: MARGIN, confidence: "Medium", cue: kind === "horn" ? "horn" : "beeps", ...climber && { climber } },
    reason: `The start is the ${kind === "horn" ? "start horn" : "third start beep"}, and a climber leaves the ground right after it.`,
  };
}

/** Everyone who left the ground right after this sound, or why it may not be the start of a climb in view. */
function launchAfter(scene: Scene, tone: StartTone): { launches: Ascent[] } | { doubt: string } {
  const { times } = scene.grid, frame = nearestFrame(times, tone.time), last = times.length - 1;
  if (times[last] - tone.time < 3) return { doubt: "The video ends too soon after the start sound." };
  const whole = scene.shots.find(({ from, to }) => from <= frame && to >= frame);
  // Edited footage can carry sound from another moment than the picture.
  if (!whole || (whole.from > 0 && tone.time - times[whole.from] < 2.5) || (whole.to < last && times[whole.to] - tone.time < 5)) {
    return { doubt: "The picture cuts to another view around the start sound, so the two may not belong together." };
  }
  const shot = { from: Math.max(whole.from, nearestFrame(times, tone.time - 2)), to: Math.min(whole.to, nearestFrame(times, tone.time + SECONDS_AFTER)) };
  const height = bodyHeight(scene.grid);
  const launches = trackClimbers(scene, shot, 5).filter(({ points, climbed }) => {
    const rise = (from: number, to: number) => (heightAt(points, to) - heightAt(points, from)) / height;
    return climbed >= 3 && points.reduce((sum, { energy }) => sum + energy, 0) >= CLEAR * points.length
      && rise(points[0].time, tone.time) < 1 && rise(tone.time, tone.time + 2.5) >= 1;
  });
  return launches.length ? { launches } : { doubt: "A start sound was heard, but nobody could be seen leaving the ground right after it." };
}

/** A box around the one climber who launched. Two climbers leave the choice to the user. */
function launchArea(grid: FrameGrid, check: { launches: Ascent[] } | { doubt: string }, time: number): EstimatedStart["climber"] {
  if ("doubt" in check) return undefined;
  const height = bodyHeight(grid), most = Math.max(...check.launches.map(({ climbed }) => climbed));
  // Racers climb together. Somebody walking about below gains far less height.
  const places = check.launches.filter(({ climbed }) => climbed >= most / 2).map(({ points }) => points.reduce((best, point) => Math.abs(point.time - time) < Math.abs(best.time - time) ? point : best));
  const [{ x, y }] = places;
  if (places.some(other => Math.abs(other.x - x) > height)) return undefined;
  const share = (cells: number, size: number) => Math.max(0, Math.min(1, cells / size));
  const area = { x1: share(x - height * 1.2, grid.columns), x2: share(x + height * 1.2, grid.columns), y1: share(y - height * 1.4, grid.rows), y2: share(y + height, grid.rows) };
  return area.x2 > area.x1 && area.y2 > area.y1 ? area : undefined;
}

/** Height on the wall, growing upwards. */
function heightAt(points: Ascent["points"], time: number): number {
  let { y } = points[0];
  for (const point of points) { if (point.time > time) break; y = point.y; }
  return -y;
}
