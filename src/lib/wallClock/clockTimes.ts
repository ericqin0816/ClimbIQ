/**
 * Turns many single readings of a wall clock into the time it stopped at.
 * One reading can be wrong; a stopped clock shows the same digits again and
 * again, and a running one keeps up with the video.
 */

export interface ClockReading {
  /** Source seconds of the frame. */
  time: number;
  text: string;
  confidence: number;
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
  /** Frames that agree. */
  readings: number;
}

/** Shortest and longest climb worth believing. */
const SHORTEST = 4, LONGEST = 100;
/** The start and the frame times may each be a little off. */
const EARLY = 0.4;

/** Seconds on a clock: 6.36, 06:63, 0:05.76, 00:07.741, or the same without its dots. Null when it is not a stopped time. */
export function clockSeconds(text: string): { seconds: number; decimals: number } | null {
  const cleaned = text.replace(/^[.:]+|[.:]+$/g, "");
  const marked = /^(?:0{1,2}[.:])?(\d{1,2})[.:](\d{2,3})$/.exec(cleaned);
  let whole: string, part: string;
  if (marked) [, whole, part] = marked;
  else {
    const digits = cleaned.replace(/[.:]/g, "");
    // A mark in any other place means digits were missed.
    if (/[.:]/.test(cleaned) && !/^0{1,2}[.:]\d{4,5}$/.test(cleaned)) return null;
    if (digits.length < 3 || digits.length > 7) return null;
    // 0:07.741 and 00:07.74 are both six digits: the minutes must be nothing and the seconds must make sense.
    const cut = digits.length === 7 || (digits.length === 6 && !digits.startsWith("000")) ? 3 : 2;
    whole = digits.slice(0, -cut); part = digits.slice(-cut);
    if (whole.length > 2 && !/^0+$/.test(whole.slice(0, -2))) return null;
    whole = whole.slice(-2);
  }
  const seconds = Number(`${whole}.${part}`);
  return seconds >= SHORTEST && seconds < LONGEST ? { seconds, decimals: part.length } : null;
}

/**
 * Every time at which a clock was seen standing still, clearest first. With the
 * start of the climb known, a clock counts only once that much time has passed.
 */
export function stoppedClocks(readings: ClockReading[], start = -Infinity): StoppedClock[] {
  const groups = new Map<string, { seconds: number; decimals: number; members: ClockReading[] }>();
  for (const reading of readings) {
    const value = clockSeconds(reading.text);
    if (!value || reading.time < start + value.seconds - EARLY) continue;
    const key = value.seconds.toFixed(value.decimals), group = groups.get(key) ?? { ...value, members: [] };
    // Boxes of different sizes can hold the same digits of one frame.
    const twin = group.members.findIndex(other => other.time === reading.time && Math.abs(other.x - reading.x) < 0.1 && Math.abs(other.y - reading.y) < 0.1);
    if (twin < 0) group.members.push(reading);
    else if (group.members[twin].confidence < reading.confidence) group.members[twin] = reading;
    groups.set(key, group);
  }
  // A digit at the edge is easily missed: 7.74 for 7.741, or 4.32 for 14.32. Two full readings are enough to know better.
  const ends = (long: string, short: string) => long.length === short.length + 1 && (long.startsWith(short) || long.endsWith(short));
  for (const [key, group] of groups) {
    if (group.members.length < 2) continue;
    for (const [other, cut] of groups) if (ends(key.replace(".", ""), other.replace(".", ""))) {
      group.members.push(...cut.members.filter(({ time }) => !group.members.some(member => member.time === time)).map(member => ({ ...member, confidence: member.confidence * 0.7 })));
      groups.delete(other);
    }
  }
  const weight = (group: { members: ClockReading[] }) => group.members.reduce((sum, { confidence }) => sum + confidence, 0);
  const ranked = [...groups.values()].sort((a, b) => weight(b) - weight(a)), found: StoppedClock[] = [];
  for (const group of ranked) {
    const { members, seconds, decimals } = group, times = members.map(({ time }) => time);
    if (members.length < 3 || weight(group) < 1.8 || Math.max(...times) - Math.min(...times) < 0.9) continue;
    // The same clock misread: one digit off, or a digit short.
    if (found.some(other => alike(other.seconds.toFixed(other.decimals), seconds.toFixed(decimals)))) continue;
    const best = members.reduce((clear, reading) => reading.confidence * reading.height > clear.confidence * clear.height ? reading : clear);
    found.push({ seconds, decimals, readings: members.length, seen: { time: best.time, x: best.x, y: best.y, width: best.width, height: best.height } });
  }
  return found;
}

/** Same digits but one changed, or one missing. */
function alike(a: string, b: string): boolean {
  a = a.replace(".", ""); b = b.replace(".", "");
  if (a.length === b.length) return [...a].filter((digit, at) => digit !== b[at]).length <= 1;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  if (long.length - short.length > 1) return false;
  return [...long].some((_, at) => long.slice(0, at) + long.slice(at + 1) === short);
}
