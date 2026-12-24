import { SPEED_ROUTE_BOLTS } from "./speedRouteBoltGrid";
import { trackFromSamples, type Point3, type ReplayBody, type ReplayTrack } from "./climbReplay";

/** The drawn climber on the opening screen. Invented movement, not anyone's climb. */
export const DEMO_SECONDS = 5.6;
const REACTION = 0.25, PAD: Point3 = [1.5, 14.7, 0.06];

interface Contact { time: number; at: Point3 }
const ease = (value: number) => { const t = Math.max(0, Math.min(1, value)); return t * t * (3 - 2 * t); };

/** Where a hand or foot is: planted, or swinging out from the wall to its next hold. */
function limb(contacts: Contact[], time: number, swing: number): Point3 {
  let index = 0;
  while (index + 1 < contacts.length && contacts[index + 1].time <= time) index += 1;
  const from = contacts[index], to = contacts[index + 1];
  if (!to || to.time - time > swing) return from.at;
  const share = ease(1 - (to.time - time) / swing);
  return [from.at[0] + (to.at[0] - from.at[0]) * share, from.at[1] + (to.at[1] - from.at[1]) * share,
    from.at[2] + Math.sin(share * Math.PI) * 0.22];
}

/** The joint between two bones, bent towards `side` and away from the wall. */
function bend(a: Point3, b: Point3, bone: number, side: number): Point3 {
  const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy) || 1e-6;
  const out = Math.sqrt(Math.max(0, bone * bone - (length / 2) ** 2));
  return [(a[0] + b[0]) / 2 + side * Math.abs(dy) / length * out * 0.8, (a[1] + b[1]) / 2 - Math.abs(dx) / length * out * 0.5,
    (a[2] + b[2]) / 2 + out * 0.6];
}

export function buildDemoClimb(): ReplayTrack {
  const holds = SPEED_ROUTE_BOLTS.map((hold): Point3 => [hold.wall.xMeters, hold.wall.yMeters, 0.1]);
  const targets = [...holds.slice(3), PAD];
  const step = (DEMO_SECONDS - REACTION) / targets.length;
  const hands: [Contact[], Contact[]] = [[{ time: 0, at: holds[2] }], [{ time: 0, at: [holds[2][0] + 0.28, holds[2][1] - 0.1, 0.1] }]];
  targets.forEach((at, index) => hands[index % 2].push({ time: REACTION + step * (index + 1), at }));
  const handAt = (side: 0 | 1, time: number) => limb(hands[side], time, step * 1.25);
  // The body follows the hands a beat late, the way a real climber is pulled up between them.
  const centerAt = (time: number): Point3 => {
    let x = 0, y = 0, count = 0;
    for (let lag = -0.3; lag <= 0.3001; lag += 0.05) {
      const at = Math.max(0, Math.min(DEMO_SECONDS, time + lag)), left = handAt(0, at), right = handAt(1, at);
      x += (left[0] + right[0]) / 2; y += (left[1] + right[1]) / 2; count += 1;
    }
    return [x / count * 0.75 + 1.5 * 0.25, y / count - 0.84, 0.34];
  };
  const feet: [Contact[], Contact[]] = [[], []];
  for (const side of [0, 1] as const) {
    const start = centerAt(0);
    feet[side].push({ time: 0, at: [start[0] + (side ? 0.2 : -0.2), start[1] - 0.68, 0.1] });
  }
  targets.forEach((_, index) => {
    const side = (index + 1) % 2 as 0 | 1, time = REACTION + step * (index + 0.75), next = centerAt(time + step * 0.8);
    feet[side].push({ time, at: [next[0] + (side ? 0.24 : -0.24), next[1] - 0.6, 0.1] });
  });
  const samples = Array.from({ length: Math.round(DEMO_SECONDS * 30) + 1 }, (_, index) => {
    const time = index / 30, center = centerAt(time);
    const wristL = handAt(0, time), wristR = handAt(1, time), ankleL = limb(feet[0], time, step), ankleR = limb(feet[1], time, step);
    const lean = (wristR[1] - wristL[1]) * 0.12, twist = (wristL[0] + wristR[0]) / 2 - center[0];
    const at = (x: number, y: number, z: number): Point3 => [center[0] + x + twist * (y > 0.2 ? 0.3 : 0), center[1] + y, z];
    const shoulderL = at(-0.19, 0.4 - lean, 0.36), shoulderR = at(0.19, 0.4 + lean, 0.36), hipL = at(-0.12, -0.06, 0.34), hipR = at(0.12, -0.06, 0.34);
    const body: ReplayBody = { wristL, wristR, ankleL, ankleR, shoulderL, shoulderR, hipL, hipR, nose: at(0, 0.64, 0.34),
      elbowL: bend(shoulderL, wristL, 0.3, -1), elbowR: bend(shoulderR, wristR, 0.3, 1),
      kneeL: bend(hipL, ankleL, 0.4, -1), kneeR: bend(hipR, ankleR, 0.4, 1) };
    const before = centerAt(Math.max(0, time - 0.05));
    return { time, center, body, speedMps: time ? Math.hypot(center[0] - before[0], center[1] - before[1]) / 0.05 : 0 };
  });
  return trackFromSamples(samples, DEMO_SECONDS);
}
