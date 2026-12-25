import type { FrameGrid } from "../laneClock/types";
import { findStartTones, type StartTone } from "./findStartTones";
import { nearestFrame, readScene, seenFrom, trackClimbers, type Ascent, type Scene } from "./trackClimbers";
import type { ClimbEstimate, ClimbEstimateOptions, ClimbSound, EstimatedStart } from "./types";

/** First-beep pitches of the timing systems in use. Beeps at any other pitch have been music, or another signal. */
const COUNTDOWN_PITCHES = [[546, 568], [868, 893]];
const COUNTDOWN_MINIMUM = 0.6, HORN_MINIMUM = 0.75;
/** How clearly a climber must stand out along the whole path. Allowing less for very clear tones let half of all wrong moments through. */
const CLEAR = 0.85;
/** A camera near the wall shows climbers two or three times larger than one that sees all of it. */
const SIZES = [1, 2, 3];
/** A tone this clear is a start even when its climber could not be seen. */
const UNMISTAKABLE = 0.9;
/** Nobody starts again this soon after launching. A sound in between is the crowd. */
const SHORTEST_CLIMB = 8;
/**
 * Body heights gained before the sound times how clearly that was seen. Swaying and
 * reaching for the first holds stayed below 3.5 at 29 true starts; a climb that
 * was already going for 2.6 seconds mostly scored more than 4.5.
 */
const UNDERWAY = 4.2;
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
  const crowd = ({ time }: StartTone) => good[0].score >= UNMISTAKABLE && time > good[0].time && time - good[0].time < SHORTEST_CLIMB;
  if (good.length > 1 || tones.some(tone => tone !== good[0] && tone.score >= UNMISTAKABLE && !crowd(tone))) {
    return declined("This video has more than one climb start. Choose the part with yours, then run again.");
  }
  const [{ kind, time }] = good, launch = checks[tones.indexOf(good[0])], climber = "doubt" in launch ? undefined : launchArea(scene, launch, time);
  return {
    start: { time: Math.max(0, time - SOUND_DELAY), plusOrMinus: MARGIN, confidence: "Medium", cue: kind === "horn" ? "horn" : "beeps", ...climber && { climber } },
    reason: `The start is the ${kind === "horn" ? "start horn" : "third start beep"}, and a climber leaves the ground right after it.`,
  };
}

/** The climber who stands out most, and everything else that went up around that moment. */
interface Launch { climber: Ascent; everyone: Ascent[] }

/** Who left the ground right after this sound, or why it may not be the start of a climb in view. */
function launchAfter(scene: Scene, tone: StartTone): Launch | { doubt: string } {
  const { times } = scene.grid, frame = nearestFrame(times, tone.time), last = times.length - 1;
  if (times[last] - tone.time < 3) return { doubt: "The video ends too soon after the start sound." };
  const whole = scene.shots.find(({ from, to }) => from <= frame && to >= frame);
  // Edited footage can carry sound from another moment than the picture.
  if (!whole || (whole.from > 0 && tone.time - times[whole.from] < 2.5) || (whole.to < last && times[whole.to] - tone.time < 5)) {
    return { doubt: "The picture cuts to another view around the start sound, so the two may not belong together." };
  }
  if (underway(scene, { from: Math.max(whole.from, nearestFrame(times, tone.time - SECONDS_BEFORE)), to: frame })) {
    return { doubt: "Somebody was already climbing at the start sound, so the sound and the picture may not belong together." };
  }
  const shot = { from: Math.max(whole.from, nearestFrame(times, tone.time - 2)), to: Math.min(whole.to, nearestFrame(times, tone.time + SECONDS_AFTER)) };
  const everyone = SIZES.flatMap(size => trackClimbers(scene, shot, size === 1 ? 5 : 3, size)).filter(({ climbed }) => climbed >= 3);
  const launches = everyone.filter(ascent => {
    // A climber stretching for the first holds seems to rise a little too, so what counts is the change at the tone.
    const { before, after } = risesAround(ascent, tone.time);
    return clearness(ascent) >= CLEAR && after >= 1 && (before < 1 || (before < 3 && after >= 2 * before));
  });
  if (!launches.length) return { doubt: "A start sound was heard, but nobody could be seen leaving the ground right after it." };
  // The size that fits the climber stands out most.
  return { climber: launches.reduce((best, some) => clearness(some) > clearness(best) ? some : best), everyone };
}

/** Somebody was going up, about until the end of this part. */
function underway(scene: Scene, before: Scene["shots"][number]): boolean {
  const end = scene.grid.times[before.to];
  return trackClimbers(scene, before, 2, 2).some(ascent => ascent.climbed * clearness(ascent) >= UNDERWAY && end - ascent.points[ascent.points.length - 1].time < 1.2);
}

/** Height gained up to a moment and in the 2.5 seconds after it, in body heights. */
function risesAround({ points, height }: Ascent, time: number) {
  const now = heightAt(points, time);
  return { before: (now - heightAt(points, points[0].time)) / height, after: (heightAt(points, time + 2.5) - now) / height };
}
const clearness = ({ points }: Ascent) => points.reduce((sum, { energy }) => sum + energy, 0) / points.length;

/** A box around the one climber who launched. Two climbers leave the choice to the user. */
function launchArea({ grid, camera }: Scene, { climber, everyone }: Launch, time: number): EstimatedStart["climber"] {
  const { height } = climber, gained = ({ climbed, height }: Ascent) => climbed * height;
  // At the sound a path may still sit on a bystander below. A second later only the climber is on the wall.
  const onWall = ({ points }: Ascent) => points.find(point => point.time >= time + 1) ?? points[points.length - 1];
  const { x: wallX, y: wallY } = onWall(climber);
  // A racer in the other lane may be harder to see, but climbs about as far and leaves at the same moment.
  const racer = everyone.some(other => gained(other) >= gained(climber) * 0.4 && other.points[0].time < time + 0.7
    && risesAround(other, time).after * other.height >= height && Math.abs(onWall(other).x - wallX) > height * 1.2);
  if (racer) return undefined;
  const [x, y] = seenFrom(camera, nearestFrame(grid.times, time), wallX, wallY);
  const share = (cells: number, size: number) => Math.max(0, Math.min(1, cells / size));
  // The standard route goes up and to the left first, so the climber began lower and further right.
  const area = { x1: share(x - height * 0.7, grid.columns), x2: share(x + height * 1.8, grid.columns), y1: share(y + height * 0.2, grid.rows), y2: share(y + height * 3, grid.rows) };
  return area.x2 > area.x1 && area.y2 > area.y1 ? area : undefined;
}

/** Height on the wall, growing upwards. */
function heightAt(points: Ascent["points"], time: number): number {
  let { y } = points[0];
  for (const point of points) { if (point.time > time) break; y = point.y; }
  return -y;
}
