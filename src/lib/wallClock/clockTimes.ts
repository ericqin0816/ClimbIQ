/**
 * Turns many looks at a wall clock into the time it stopped at. Most looks are
 * too blurred to read outright, but each still says how well a given time fits.
 * A stopped clock fits the same time again and again; a running one never does.
 */

export interface ClockReading {
  /** Source seconds of the frame. */
  time: number;
  /** What it seems to say. More than one guess is fine. */
  texts: string[];
  /** 0-1: how likely this strip shows exactly these digits. */
  chance(digits: string): number;
  /** Where in the frame, as shares of its size. */
  x: number; y: number; width: number; height: number;
}

export interface StoppedClock {
  /** The official time on the clock. */
  seconds: number;
  /** Hundredths or thousandths, as the clock shows them. */
  decimals: number;
  /** The clearest frame that shows it, and where. */
  seen: Pick<ClockReading, "time" | "x" | "y" | "width" | "height">;
  /** Frames that clearly agree. */
  readings: number;
  /** A dot, a colon or a leading zero was seen, as clocks have and logos seldom do. */
  clocklike: boolean;
}

/** Shortest and longest climb worth believing. */
const SHORTEST = 4, LONGEST = 60;
/** The start and the frame times may each be a little off. */
export const EARLY = 0.4;

/** Seconds on a clock: 6.36, 06:63, 0:05.76, 00:07.741, or the same without some of its dots. Null when it is not a stopped time. */
export function clockSeconds(text: string): { seconds: number; decimals: number } | null {
  const cleaned = text.replace(/^[.:]+|[.:]+$/g, "");
  const marked = /^(?:0{1,2}[.:]?)?(\d{1,2})[.:](\d{2,3})$/.exec(cleaned);
  let whole: string, part: string;
  if (marked) [, whole, part] = marked;
  else {
    const digits = cleaned.replace(/[.:]/g, "");
    // A mark in any other place means digits were missed.
    if (/[.:]/.test(cleaned) && !/^0{1,2}[.:]\d{4,5}$/.test(cleaned)) return null;
    if (digits.length < 3 || digits.length > 7) return null;
    const cut = lostDecimals(digits, /^0{1,2}[.:]/.test(cleaned));
    whole = digits.slice(0, -cut); part = digits.slice(-cut);
    if (whole.length > 2 && !/^0+$/.test(whole.slice(0, -2))) return null;
    whole = whole.slice(-2);
  }
  // 2024 on a banner is a year. A clock at exactly 7.00 is rare, one half hidden or still being set is not.
  // Clocks with thousandths often run in tenths: 5.200 has not stopped yet.
  if (/^0?20[1-3]\d$/.test(cleaned) || !Number(part) || /^\d00$/.test(part)) return null;
  const seconds = Number(`${whole}.${part}`);
  return seconds >= SHORTEST && seconds < LONGEST ? { seconds, decimals: part.length } : null;
}

/** Thousandths or hundredths, when the dot was not read? Nobody climbs in 1.432 s, and hardly anybody takes 51.66 s. */
function lostDecimals(digits: string, minutes: boolean): 2 | 3 {
  const quick = digits[0] >= String(SHORTEST);
  switch (digits.length) {
    case 4: return quick ? 3 : 2; // 5.166, 14.32, 06.63
    case 5: return minutes || digits.startsWith("00") || (digits[0] === "0" && digits[1] < String(SHORTEST)) ? 2 : 3; // 0:08.30 and 0:14.32, but 05.783 and 13.437
    case 6: return digits.startsWith("000") ? 2 : 3; // 00:08.30, 0:07.741
    default: return digits.length === 7 ? 3 : 2;
  }
}

/** A frame agrees clearly from this chance on. */
const CLEAR = 0.2;
/** Clear frames, the sum of all chances, and how long the digits stood still, for a time to be offered. */
const LEAST_FRAMES = 2, LEAST_CHANCE = 0.9, LEAST_SECONDS = 0.45;
/** Or fewer seconds with more looks: a running clock changes from frame to frame. */
const BLINK_FRAMES = 3, BLINK_SECONDS = 0.2;

/** A dot, a colon or a zero in front: a clock writes 6.36 or 0636, a logo or a phone number seldom does. */
const CLOCKLIKE = /[.:]|^0/;

/** Nobody wants to look through more. */
const MOST_OFFERS = 3;

/** How sure the full digits must be next to the cut ones. The edge of the case can look like a 1: 16.36 for 6.36. */
const WHOLE = 0.45;

interface Candidate { seconds: number; decimals: number; digits: string; score: number; clocklike: boolean; clear: Map<number, ClockReading> }

/**
 * The times at which a clock was seen standing still, likeliest first. With the
 * start of the climb known, a clock counts only once that much time has passed,
 * and digits that were already there before are a logo or somebody else's time.
 */
export function stoppedClocks(readings: ClockReading[], start = -Infinity): StoppedClock[] {
  const candidates = new Map<string, Candidate>();
  for (const text of readings.flatMap(({ texts }) => texts)) {
    const value = clockSeconds(text), key = value?.seconds.toFixed(value.decimals);
    if (!value) continue;
    const before = candidates.get(key!), clocklike = CLOCKLIKE.test(text);
    if (before) { before.clocklike ||= clocklike; continue; }
    const digits = key!.replace(".", ""), best = new Map<number, { reading: ClockReading; chance: number }>(), tooEarly = new Set<number>();
    for (const reading of readings) {
      const chance = spellings(digits, value.decimals).reduce((sum, spelling) => sum + reading.chance(spelling), 0);
      if (reading.time < start + value.seconds - EARLY) { if (chance >= CLEAR) tooEarly.add(reading.time); continue; }
      if (chance > (best.get(reading.time)?.chance ?? 0)) best.set(reading.time, { reading, chance });
    }
    if (tooEarly.size >= LEAST_FRAMES) best.clear();
    candidates.set(key!, { ...value, digits, clocklike, score: [...best.values()].reduce((sum, { chance }) => sum + chance, 0),
      clear: new Map([...best].filter(([, { chance }]) => chance >= CLEAR).map(([time, { reading }]) => [time, reading])) });
  }
  // A digit at the edge is easily missed: 7.74 for 7.741, or 4.32 for 14.32. A few clear looks at all of them are enough to know better.
  for (const full of candidates.values()) for (const [key, cut] of candidates) {
    if (full.clear.size < LEAST_FRAMES || full.score < cut.score * WHOLE || full.digits.length !== cut.digits.length + 1 || !(full.digits.startsWith(cut.digits) || full.digits.endsWith(cut.digits))) continue;
    full.score += cut.score;
    full.clocklike ||= cut.clocklike;
    full.clear = new Map([...cut.clear, ...full.clear]);
    candidates.delete(key);
  }
  const found: Candidate[] = [];
  for (const candidate of [...candidates.values()].sort((a, b) => b.score - a.score)) {
    const times = [...candidate.clear.keys()];
    const still = Math.max(...times) - Math.min(...times);
    if (times.length < LEAST_FRAMES || candidate.score < LEAST_CHANCE || !(still >= LEAST_SECONDS || (still >= BLINK_SECONDS && times.length >= BLINK_FRAMES))) continue;
    // One digit off is the same clock misread, unless both were seen at once in different places.
    if (found.some(other => shifted(other.digits, candidate.digits) || (alike(other.digits, candidate.digits) && !apart(other, candidate)))) continue;
    found.push(candidate);
  }
  found.sort((a, b) => Number(b.clocklike) - Number(a.clocklike));
  return found.slice(0, MOST_OFFERS).map(({ seconds, decimals, digits, clear, clocklike }) => {
    const clearest = [...clear.values()].reduce((best, reading) => reading.chance(digits) * reading.height > best.chance(digits) * best.height ? reading : best);
    return { seconds, decimals, readings: clear.size, clocklike, seen: { time: clearest.time, x: clearest.x, y: clearest.y, width: clearest.width, height: clearest.height } };
  });
}

/** 5.76 is also written 05.76, 0:05.76 and 00:05.76. */
function spellings(digits: string, decimals: number): string[] {
  const seconds = digits.padStart(decimals + 2, "0");
  return [...new Set([digits, seconds, `0${seconds}`, `00${seconds}`])];
}

/** 774 and 741 are both cut from 7741. */
const shifted = (a: string, b: string) => a.length === b.length && (a.slice(1) === b.slice(0, -1) || b.slice(1) === a.slice(0, -1));

function apart(a: Candidate, b: Candidate): boolean {
  let frames = 0;
  for (const [time, one] of a.clear) {
    const other = b.clear.get(time);
    if (other && Math.abs(one.x - other.x) > Math.max(one.width, other.width)) frames++;
  }
  return frames >= LEAST_FRAMES;
}

/** Same digits but one changed, or one missing. */
function alike(a: string, b: string): boolean {
  if (a.length === b.length) return [...a].filter((digit, at) => digit !== b[at]).length <= 1;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  if (long.length - short.length > 1) return false;
  return [...long].some((_, at) => long.slice(0, at) + long.slice(at + 1) === short);
}
