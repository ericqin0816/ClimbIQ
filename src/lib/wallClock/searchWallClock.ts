import { clockSeconds, EARLY, stoppedClocks, type ClockReading, type StoppedClock } from "./clockTimes";
import { cropClock } from "./cropClock";
import { findClockBoxes, type Picture } from "./findClockBoxes";
import { readDigits } from "./readDigits";

/** No climb is shorter, so the clock is still running until then. */
const SHORTEST_CLIMB = 4;
/** Seconds after the start at which no clock can show a time yet. Digits seen then are printed there. */
const TOO_EARLY = [1, 2, 3];
/** How long after the start to look, and how often: first everywhere, then closely where something looked like a time. */
const SECONDS = 40, FIRST_STEPS = [0.25, 0.5, 1], FEW_FRAMES = 20, CLOSE_STEP = 0.25, CLOSE_BY = 1.5, MOST_CLOSE_FRAMES = 60;
/** People stop filming right after they turn to the clock, so the last seconds always get a close look. */
const LAST_SECONDS = 3;
/** Edited clips show the clock for a blink. Around a clear look at a time that was not seen again: how often, how far, how many frames at most. */
const BLINK_STEP = 0.125, BLINK_BY = 0.375, MOST_BLINK_FRAMES = 36;
/** A single look this clear is worth looking around. */
const SURE = 0.5;
/** Enough agreeing frames to stop looking. A race has two clocks, and both should have been seen by then. */
const ENOUGH = 10;

/** Frames at these source seconds, in order. A frame that cannot be decoded is left out. */
export type FramesAt = (times: number[]) => AsyncIterable<Picture & { time: number }>;

export interface WallClockSearch {
  /** Source seconds at which the climb began. No clock can show more than has passed since. */
  start: number;
  end: number;
  /** Where to begin looking when the start is not known. */
  around?: number;
  onProgress?(fraction: number): void;
}

/** Everything in one frame that may be a clock. */
export function readFrame(frame: Picture & { time: number }): ClockReading[] {
  return findClockBoxes(frame).flatMap(box => {
    const reading = readDigits(cropClock(frame, box));
    return reading ? [{ ...reading, time: frame.time, x: box.x / frame.width, y: box.y / frame.height, width: box.width / frame.width, height: box.height / frame.height }] : [];
  });
}

/** Look for wall clocks that stopped after a climb. */
export function searchWallClock(framesAt: FramesAt, search: WallClockSearch): Promise<{ clocks: StoppedClock[]; frames: number }> {
  return searchReadings(async function* (times) { for await (const frame of framesAt(times)) yield readFrame(frame); }, search);
}

/** The search itself: which moments are worth a look. `readingsAt` gives what each frame seems to say. */
export async function searchReadings(readingsAt: (times: number[]) => AsyncIterable<ClockReading[]>, { start, end, around = start, onProgress }: WallClockSearch): Promise<{ clocks: StoppedClock[]; frames: number }> {
  const from = Math.max(0, around) + SHORTEST_CLIMB, last = Math.min(end - 0.05, from + SECONDS), readings: ClockReading[] = [];
  let frames = 0;
  const look = async (times: number[], done: number, share: number) => {
    let seen = 0;
    for await (const found of readingsAt(times)) {
      onProgress?.(done + share * ++seen / times.length);
      frames++;
      readings.push(...found);
      if (seen % 4 === 0 && stoppedClocks(readings, start).some(({ clocklike, readings }) => clocklike && readings >= ENOUGH)) return true;
    }
    return false;
  };
  const steps = (step: number) => Array.from({ length: Math.max(0, Math.floor((last - from) / step) + 1) }, (_, index) => from + index * step);
  // Little video after the climb is quickly looked through closely at once.
  const firstStep = FIRST_STEPS.find(step => (last - from) / step < FEW_FRAMES) ?? FIRST_STEPS[FIRST_STEPS.length - 1];
  if (Number.isFinite(start)) await look(TOO_EARLY.map(seconds => start + seconds).filter(time => time >= 0 && time <= last), 0, 0.05);
  if (!await look(steps(firstStep), 0.05, 0.55)) {
    const promising = readings.filter(({ time, texts }) => texts.some(text => (clockSeconds(text)?.seconds ?? Infinity) <= time - start + EARLY)).map(({ time }) => time);
    const close = steps(CLOSE_STEP).filter((time, index) => index % (firstStep / CLOSE_STEP) && (time > end - LAST_SECONDS || promising.some(other => Math.abs(other - time) <= CLOSE_BY)));
    // Otherwise the clock is worth most just after the climb, before the camera turns away.
    const ending = close.filter(time => time > end - LAST_SECONDS), chosen = [...close.slice(0, Math.min(close.length - ending.length, MOST_CLOSE_FRAMES - ending.length)), ...ending];
    if (chosen.length) await look(chosen, 0.6, 0.3);
    const seen = new Set(readings.map(({ time }) => time.toFixed(2))), known = stoppedClocks(readings, start);
    const sure = readings.flatMap(({ time, texts, chance }) => texts.flatMap(text => {
      const seconds = clockSeconds(text)?.seconds;
      return seconds && seconds <= time - start + EARLY && chance(text.replace(/[.:]/g, "")) >= SURE ? [{ time, seconds }] : [];
    }));
    // A clock that has moved on with the video was still running.
    const running = (one: typeof sure[number]) => sure.some(({ time, seconds }) => seconds > one.seconds && Math.abs(seconds - one.seconds - (time - one.time)) < 0.1);
    const blinks = sure.filter(one => !known.some(({ seconds }) => seconds === one.seconds) && !running(one)).flatMap(({ time }) => Array.from({ length: 2 * BLINK_BY / BLINK_STEP + 1 }, (_, index) => time - BLINK_BY + index * BLINK_STEP));
    const again = [...new Map(blinks.filter(time => time >= from && time <= last).map(time => [time.toFixed(2), time]))].filter(([key]) => !seen.has(key)).map(([, time]) => time).sort((a, b) => a - b);
    if (again.length) await look(again.slice(0, MOST_BLINK_FRAMES), 0.9, 0.1);
  }
  return { clocks: stoppedClocks(readings, start), frames };
}
