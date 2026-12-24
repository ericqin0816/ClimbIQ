/**
 * Finds the sounds that start a speed climb: two equal beeps and a higher one a
 * second apart, or the single long horn of older timing systems.
 */

export interface StartTone {
  kind: "countdown" | "horn";
  /** When the start tone begins, in seconds from the start of the samples. */
  time: number;
  /** 0-1: how clearly the tones stand out and how silent their pitch is between them. */
  score: number;
  /** Pitch of the first beep, or of the horn. */
  hz: number;
}

const SIZE = 512;
const HOP_SECONDS = 0.01;
/** A tone this far above its surroundings is fully "on". */
const ON_DECIBELS = 16, OFF_DECIBELS = 5;
/** The horn is a square wave: a base pitch and its third harmonic. */
const HORN_HZ = 646;
const HORN_SECONDS = 0.5;
const COUNTDOWN_MINIMUM = 0.42, HORN_MINIMUM = 0.55;

/** Every separate start sound, best first. Samples are mono, ideally 8 kHz. */
export function findStartTones(samples: Float32Array, sampleRate: number): StartTone[] {
  if (samples.length < sampleRate || sampleRate < 5000) return [];
  const map = toneMap(samples, sampleRate);
  const found = [...countdowns(map), ...horns(map)].sort((a, b) => b.score - a.score);
  const kept: Found[] = [];
  for (const tone of found) if (!kept.some(other => Math.abs(other.time - tone.time) < 0.6)) kept.push(tone);
  return kept.slice(0, 8).map(({ kind, time, score, tones }) => ({
    kind, score, time: refineOnset(samples, sampleRate, { kind, time, score, tones }),
    hz: tunePitch(samples, sampleRate, time - tones[0].before, tones[0].hz),
  }));
}

interface ToneMap {
  frames: number;
  bins: number;
  binHz: number;
  /** Running sums over time of each bin's 0-1 tone strength, so means are instant. */
  sums: Float32Array;
}
type Found = Omit<StartTone, "hz"> & { tones: { hz: number; before: number }[] };

function toneMap(samples: Float32Array, sampleRate: number): ToneMap {
  const hop = Math.round(sampleRate * HOP_SECONDS), frames = Math.floor((samples.length - SIZE) / hop) + 1;
  const binHz = sampleRate / SIZE, bins = Math.min(SIZE / 2, Math.ceil(2500 / binHz));
  const sums = new Float32Array((frames + 1) * bins);
  const real = new Float32Array(SIZE), imaginary = new Float32Array(SIZE), level = new Float32Array(bins);
  const window = Float32Array.from({ length: SIZE }, (_, index) => 0.5 - 0.5 * Math.cos(2 * Math.PI * index / SIZE));
  const reach = Math.round(250 / binHz), near = Math.ceil(45 / binHz), around: number[] = [];
  for (let frame = 0; frame < frames; frame++) {
    for (let index = 0; index < SIZE; index++) { real[index] = samples[frame * hop + index] * window[index]; imaginary[index] = 0; }
    fft(real, imaginary);
    for (let bin = 0; bin < bins; bin++) level[bin] = 10 * Math.log10(real[bin] ** 2 + imaginary[bin] ** 2 + 1e-7);
    for (let bin = 0; bin < bins; bin++) {
      let on = 0;
      // Only the middle of a spectral peak counts, so noise cannot fill a band.
      if (bin > 1 && bin < bins - 1 && level[bin] >= level[bin - 1] - 1 && level[bin] >= level[bin + 1] - 1) {
        around.length = 0;
        for (let other = Math.max(2, bin - reach); other <= Math.min(bins - 1, bin + reach); other++) if (Math.abs(other - bin) > near) around.push(level[other]);
        around.sort((a, b) => a - b);
        // The upper quartile, because music fills a band with peaks of its own.
        on = Math.min(1, Math.max(0, (level[bin] - around[Math.floor(around.length * 0.75)] - OFF_DECIBELS) / (ON_DECIBELS - OFF_DECIBELS)));
      }
      sums[(frame + 1) * bins + bin] = sums[frame * bins + bin] + on;
    }
  }
  return { frames, bins, binHz, sums };
}

/** Mean strength of a pitch between two times, allowing one bin either way. */
function strength(map: ToneMap, bin: number, from: number, to: number): number {
  const first = Math.max(0, Math.round(from)), last = Math.min(map.frames, Math.round(to));
  if (last <= first) return 0;
  let total = 0;
  for (let other = bin - 1; other <= bin + 1; other++) total += map.sums[last * map.bins + other] - map.sums[first * map.bins + other];
  return Math.min(1, total / (last - first));
}

function countdowns(map: ToneMap): Found[] {
  const found: Found[] = [];
  const low = Math.round(430 / map.binHz), high = Math.round(1000 / map.binHz);
  for (let frame = 180; frame < map.frames - 15; frame++) {
    let best: Found | undefined;
    for (let bin = low; bin <= high; bin++) {
      // Cheap test first: the second beep must be there at all.
      if (strength(map, bin, frame - 98, frame - 84) < 0.35) continue;
      for (let gap = 94; gap <= 106; gap += 2) {
        const second = strength(map, bin, frame - gap, frame - gap + 14);
        const first = strength(map, bin, frame - 2 * gap, frame - 2 * gap + 14);
        if (Math.min(first, second) < 0.35) continue;
        const between = (strength(map, bin, frame - gap - 45, frame - gap - 8) + strength(map, bin, frame - 45, frame - 8)) / 2;
        for (let top = Math.round(bin * 1.76); top <= Math.min(map.bins - 2, Math.round(bin * 2.06)); top++) {
          const last = strength(map, top, frame, frame + 14);
          if (last < 0.35) continue;
          const before = strength(map, top, frame - 30, frame - 8);
          const score = Math.min(first, second, last) * 0.5 + (first + second + last) / 6 - (between + before) * 0.5;
          if (score > (best?.score ?? COUNTDOWN_MINIMUM)) best = { kind: "countdown", time: frame * HOP_SECONDS + SIZE / 2 / 8000, score,
            tones: [{ hz: bin * map.binHz, before: 2 * gap * HOP_SECONDS }, { hz: bin * map.binHz, before: gap * HOP_SECONDS }, { hz: top * map.binHz, before: 0 }] };
        }
      }
    }
    if (best) found.push(best);
  }
  return found;
}

function horns(map: ToneMap): Found[] {
  const found: Found[] = [], length = HORN_SECONDS / HOP_SECONDS;
  const base = Math.round(HORN_HZ / map.binHz), third = Math.round(HORN_HZ * 3 / map.binHz);
  for (let frame = 5; frame < map.frames - length; frame++) {
    const low = strength(map, base, frame, frame + length), high = strength(map, third, frame, frame + length);
    const before = Math.max(strength(map, base, frame - 40, frame - 8), strength(map, third, frame - 40, frame - 8));
    const score = (low + high) / 2 - before * 0.5;
    if (Math.min(low, high) > 0.4 && score > HORN_MINIMUM) found.push({ kind: "horn", time: frame * HOP_SECONDS + SIZE / 2 / 8000, score,
      tones: [{ hz: HORN_HZ, before: 0 }, { hz: HORN_HZ * 3, before: 0 }] });
  }
  return found;
}

/**
 * Fine onset: the moment whose next 120 ms are louder at the tone's own pitch
 * than the 120 ms before it. A countdown compares all three beeps at once, so an
 * echo or a shout over one of them cannot move the result far.
 */
function refineOnset(samples: Float32Array, sampleRate: number, { time, tones: rough }: Found): number {
  const tones = rough.map(tone => ({ ...tone, hz: tunePitch(samples, sampleRate, time - tone.before, tone.hz) }));
  const step = 0.004, half = 30, slack = 60;
  const curves = tones.map(({ hz, before }) => {
    const curve: number[] = [];
    for (let index = -half - slack; index <= half + slack; index++) curve.push(loudness(samples, sampleRate, time - before + index * step, hz, 0.02));
    const loud = [...curve].sort((a, b) => a - b)[Math.floor(curve.length * 0.75)] || 1;
    const sums = [0];
    for (const value of curve) sums.push(sums[sums.length - 1] + Math.min(1, value / loud));
    return (shift: number) => { const at = shift + slack + half; return at < half || at + half >= sums.length ? -Infinity : (sums[at + half] - 2 * sums[at] + sums[at - half]) / half; };
  });
  const gaps = rough.length === 3 ? [-10, -8, -6, -4, -2, 0, 2, 4, 6, 8, 10] : [0];
  let best = 0, bestScore = -Infinity;
  for (let shift = -35; shift <= 35; shift++) for (const stretch of gaps) {
    // The start tone itself counts double; the beeps before it may sit slightly closer or further apart.
    const score = curves.reduce((sum, curve, index) => {
      const beeps = Math.round(tones[index].before);
      return sum + curve(shift - beeps * stretch + Math.round((tones[index].before - beeps) / step)) * (beeps ? 1 : 2);
    }, 0);
    if (score > bestScore) { bestScore = score; best = shift; }
  }
  return time + best * step;
}

/** The spectrum's cells are 16 Hz wide; an onset needs the pitch closer than that. */
function tunePitch(samples: Float32Array, sampleRate: number, time: number, hz: number): number {
  let best = hz, loudest = 0;
  for (let candidate = hz - 24; candidate <= hz + 24; candidate += 3) {
    const level = loudness(samples, sampleRate, time + 0.07, candidate, 0.12);
    if (level > loudest) { loudest = level; best = candidate; }
  }
  return best;
}

/** How much of one pitch is in a short window around a moment. */
function loudness(samples: Float32Array, sampleRate: number, center: number, hz: number, seconds: number): number {
  const size = Math.round(sampleRate * seconds), from = Math.round(center * sampleRate - size / 2);
  let real = 0, imaginary = 0;
  for (let index = 0; index < size; index++) {
    const value = (samples[from + index] ?? 0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * index / size)), phase = 2 * Math.PI * hz * index / sampleRate;
    real += value * Math.cos(phase); imaginary -= value * Math.sin(phase);
  }
  return Math.hypot(real, imaginary);
}

function fft(real: Float32Array, imaginary: Float32Array): void {
  const size = real.length;
  for (let index = 1, swap = 0; index < size; index++) {
    let bit = size >> 1;
    for (; swap & bit; bit >>= 1) swap ^= bit;
    swap ^= bit;
    if (index < swap) {
      [real[index], real[swap]] = [real[swap], real[index]];
      [imaginary[index], imaginary[swap]] = [imaginary[swap], imaginary[index]];
    }
  }
  for (let length = 2; length <= size; length <<= 1) {
    const angle = -2 * Math.PI / length, half = length >> 1;
    for (let offset = 0; offset < half; offset++) {
      const cosine = Math.cos(angle * offset), sine = Math.sin(angle * offset);
      for (let start = offset; start < size; start += length) {
        const other = start + half;
        const r = real[other] * cosine - imaginary[other] * sine, i = real[other] * sine + imaginary[other] * cosine;
        real[other] = real[start] - r; imaginary[other] = imaginary[start] - i;
        real[start] += r; imaginary[start] += i;
      }
    }
  }
}
