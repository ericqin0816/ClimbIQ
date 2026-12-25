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

/** Look for wall clocks that stopped after a climb. */
export async function searchWallClock(framesAt: FramesAt, { start, end, around = start, onProgress }: WallClockSearch): Promise<{ clocks: StoppedClock[]; frames: number }> {
  const from = Math.max(0, around) + SHORTEST_CLIMB, last = Math.min(end - 0.05, from + SECONDS), readings: ClockReading[] = [];
  let frames = 0;
  const look = async (times: number[], done: number, share: number) => {
    let seen = 0;
    for await (const frame of framesAt(times)) {
      onProgress?.(done + share * ++seen / times.length);
      frames++;
      for (const box of findClockBoxes(frame)) {
        const reading = readDigits(cropClock(frame, box));
        if (reading) readings.push({ ...reading, time: frame.time, x: box.x / frame.width, y: box.y / frame.height, width: box.width / frame.width, height: box.height / frame.height });
      }
      if (seen % 4 === 0 && (stoppedClocks(readings, start)[0]?.readings ?? 0) >= ENOUGH) return true;
    }
    return false;
  };
  const steps = (step: number) => Array.from({ length: Math.max(0, Math.floor((last - from) / step) + 1) }, (_, index) => from + index * step);
  // Little video after the climb is quickly looked through closely at once.
  const firstStep = FIRST_STEPS.find(step => (last - from) / step < FEW_FRAMES) ?? FIRST_STEPS[FIRST_STEPS.length - 1];
  if (Number.isFinite(start)) await look(TOO_EARLY.map(seconds => start + seconds).filter(time => time >= 0 && time <= last), 0, 0.05);
  if (!await look(steps(firstStep), 0.05, 0.55)) {
    const promising = readings.filter(({ time, texts }) => texts.some(text => (clockSeconds(text)?.seconds ?? Infinity) <= time - start + EARLY)).map(({ time }) => time);
    const close = steps(CLOSE_STEP).filter((time, index) => index % (firstStep / CLOSE_STEP) && promising.some(other => Math.abs(other - time) <= CLOSE_BY));
    // The clock is worth most just after the climb, before the camera turns away.
    if (close.length) await look(close.slice(0, MOST_CLOSE_FRAMES), 0.6, 0.4);
  }
  return { clocks: stoppedClocks(readings, start), frames };
}
