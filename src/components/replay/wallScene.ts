import { holdOutline, holdTurn } from "../../lib/holdOutline";
import { SPEED_ROUTE_BOLTS } from "../../lib/speedRouteBoltGrid";
import type { Point3, ReplayBody, ReplayJoint, ReplayTrack } from "../../lib/climbReplay";

/** A 15 m speed lane in perspective, drawn on a plain 2D canvas. Units are metres. */
export interface SceneRunner { track: ReplayTrack; ghost?: boolean }
export interface Camera { eye: Point3; look: Point3; /** Vertical field of view, degrees. */ fov: number }
export interface SceneOptions {
  width: number; height: number; time: number; camera: Camera;
  runners: readonly SceneRunner[];
  /** Where the lane's middle sits on screen, 0 to 1. */
  centerX?: number;
  done: boolean;
  labels: boolean;
}

const LEAN = Math.tan(5 * Math.PI / 180), WIDTH = 3, HEIGHT = 15;
/** Stacked slices, wall to face: size, distance off the wall, colour, colour once passed, how lobed. */
const SLICES = ([[1.08, 0, "#5c100d", "#6e1410", 1], [1.02, .03, "#8f1913", "#a8211a", 1], [.9, .065, "#b2211a", "#cf3027", .9], [.72, .09, "#c5281f", "#ea3f33", .75], [.5, .105, "#d23228", "#f9503f", .5], [.26, .112, "#dd4538", "#ff6656", .2]] as const)
  .map(([size, z, colour, lit, lobes]) => ({ z, colour, lit, points: holdOutline(lobes).map(([x, y]) => [x * size, y * size] as const) }));
/** From, to, and half-width at each end. */
const BONES: ReadonlyArray<readonly [ReplayJoint, ReplayJoint, number, number]> = [
  ["hipL", "kneeL", .088, .058], ["hipR", "kneeR", .088, .058], ["kneeL", "ankleL", .058, .034], ["kneeR", "ankleR", .058, .034],
  ["shoulderL", "elbowL", .056, .042], ["shoulderR", "elbowR", .056, .042], ["elbowL", "wristL", .042, .028], ["elbowR", "wristR", .042, .028],
];
interface Kit { skin: string; shade: string; kit: string; kitShade: string; shoe: string; trail: string }
const LIVE: Kit = { skin: "#f4eee2", shade: "#a39c90", kit: "#2b3350", kitShade: "#12172a", shoe: "#d62a20", trail: "#8fb0ff" };
const GHOST: Kit = { skin: "#a9b6e2", shade: "#5c698f", kit: "#7183bd", kitShade: "#3d4970", shoe: "#a9b6e2", trail: "#7183bd" };

type Screen = readonly [x: number, y: number, scale: number];
const sub = (a: Point3, b: Point3): Point3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Point3, b: Point3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point3, b: Point3): Point3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Point3): Point3 => { const size = Math.hypot(...a) || 1; return [a[0] / size, a[1] / size, a[2] / size]; };

export function drawWall(ctx: CanvasRenderingContext2D, { width, height, time, camera, runners, centerX = .5, done, labels }: SceneOptions) {
  const forward = unit(sub(camera.look, camera.eye)), right = unit(cross(forward, [0, 1, 0])), up = cross(right, forward);
  const zoom = height / 2 / Math.tan(camera.fov * Math.PI / 360), NEAR = .4;
  const view = ([x, y, z]: Point3): Point3 => { const from = sub([x, y, z + y * LEAN], camera.eye); return [dot(from, right), dot(from, up), dot(from, forward)]; };
  const flat = ([x, y, z]: Point3): Screen => [width * centerX + x / z * zoom, height / 2 - y / z * zoom, zoom / z];
  /** Undefined behind the camera. */
  const at = (point: Point3): Screen | undefined => { const seen = view(point); return seen[2] > NEAR ? flat(seen) : undefined; };
  /** Fills a shape on or near the wall, cut where it passes the camera. */
  const shape = (points: readonly Point3[], close = true) => {
    const seen = points.map(view), kept: Point3[] = [];
    seen.forEach((point, index) => {
      const before = seen[(index + seen.length - 1) % seen.length];
      if ((close || index) && (before[2] > NEAR) !== (point[2] > NEAR)) {
        const share = (NEAR - before[2]) / (point[2] - before[2]);
        kept.push([before[0] + (point[0] - before[0]) * share, before[1] + (point[1] - before[1]) * share, NEAR + 1e-3]);
      }
      if (point[2] > NEAR) kept.push(point);
    });
    ctx.beginPath();
    kept.forEach((point, index) => { const [x, y] = flat(point); if (index) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    if (close) ctx.closePath();
    return kept.length > 1;
  };
  const face = (x0: number, y0: number, x1: number, y1: number, z = 0): Point3[] => [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]];

  ctx.clearRect(0, 0, width, height);
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  const lead = runners.find(runner => !runner.ghost) ?? runners[0];
  const moments = runners.map(runner => ({ runner, moment: runner.track.at(Math.min(time, runner.track.duration)) }));
  const climber = moments.find(item => item.runner === lead)?.moment.center;
  const running = time > 0 && !done;

  // Matting, lit by the lane light.
  if (shape([[-7, 0, 0], [10, 0, 0], [10, 0, 9], [-7, 0, 9]])) { ctx.fillStyle = "#161922"; ctx.fill(); }
  // The wall: a second lane either side fades into the hall.
  for (const [x0, x1, tone] of [[-3.25, -.25, "#262a35"], [3.25, 6.25, "#262a35"], [0, WIDTH, "#8b9099"]] as const) {
    if (!shape(face(x0, 0, x1, HEIGHT))) continue;
    ctx.fillStyle = tone; ctx.fill();
  }
  ctx.save();
  shape(face(0, 0, WIDTH, HEIGHT)); ctx.clip();
  const spot = at([climber?.[0] ?? WIDTH / 2, climber?.[1] ?? 2, 0]);
  if (spot) {
    // The follow spot.
    const glow = ctx.createRadialGradient(spot[0], spot[1], 0, spot[0], spot[1], Math.max(1, spot[2] * 4.2));
    glow.addColorStop(0, "rgb(255 250 238 / .5)"); glow.addColorStop(.42, "rgb(255 250 238 / .3)"); glow.addColorStop(.5, "rgb(20 23 32 / .16)"); glow.addColorStop(1, "rgb(20 23 32 / .62)");
    ctx.fillStyle = glow; ctx.fillRect(0, 0, width, height);
  }
  // Panel seams, and bolt holes once they are big enough to see.
  ctx.strokeStyle = "rgb(24 27 36 / .42)";
  for (let row = 0; row <= 10; row += 1) { const near = at([1.5, row * 1.5, 0]); ctx.lineWidth = near ? Math.max(.5, near[2] * .012) : 1; if (shape([[0, row * 1.5, 0], [WIDTH, row * 1.5, 0]], false)) ctx.stroke(); }
  if (shape([[1.5, 0, 0], [1.5, HEIGHT, 0]], false)) { ctx.lineWidth = 1; ctx.stroke(); }
  ctx.fillStyle = "rgb(24 27 36 / .5)";
  for (let row = 0; row < 10; row += 1) {
    const middle = at([1.5, row * 1.5 + .75, 0]);
    if (!middle || middle[2] < 46 || middle[1] < -height || middle[1] > height * 2) continue;
    for (let line = 0; line < 10; line += 1) for (let column = 0; column < 22; column += 1) {
      const hole = at([(column >= 11 ? 1.5 : 0) + .125 + (column % 11) * .125, row * 1.5 + .1875 + line * .125, 0]);
      if (!hole || hole[1] < 0 || hole[1] > height) continue;
      const size = hole[2] * .016; ctx.fillRect(hole[0] - size / 2, hole[1] - size / 2, size, size);
    }
  }
  ctx.restore();
  if (width > 720) {
    ctx.globalAlpha = .34;
    for (const side of [-3.25, 3.25]) for (const hold of SPEED_ROUTE_BOLTS) {
      const middle = at([hold.wall.xMeters + side, hold.wall.yMeters, 0]);
      if (middle && middle[0] > -40 && middle[0] < width + 40 && middle[1] > -40 && middle[1] < height + 40) drawHold(hold.wall.xMeters + side, hold.wall.yMeters, hold.id, false, 0);
    }
    ctx.globalAlpha = 1;
  }

  // The pad and the lane light change together, as they do in the gym.
  const lamp = running ? "#4a78ff" : "#2bdc74";
  shape(face(1.2, 14.45, 1.8, 14.85, .05)); ctx.fillStyle = done ? "#2bdc74" : "#f3f1ea"; ctx.fill();
  ctx.save(); ctx.shadowColor = lamp; ctx.shadowBlur = 28; ctx.fillStyle = lamp;
  if (shape([[.1, 0, .9], [2.9, 0, .9], [2.9, 0, 1.05], [.1, 0, 1.05]])) ctx.fill();
  if (done && shape(face(1.2, 14.45, 1.8, 14.85, .05))) ctx.fill();
  ctx.restore();

  if (labels) for (const metres of [5, 10, 15]) {
    const edge = at([WIDTH, metres, 0]);
    if (!edge || edge[1] < 14 || edge[1] > height) continue;
    ctx.fillStyle = "#c3c8d6"; ctx.font = "600 14px 'Big Shoulders', sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
    if (edge[0] + 52 > width) { ctx.fillStyle = "#14161c"; ctx.textAlign = "right"; ctx.fillText(`${metres} m`, Math.min(width, edge[0]) - 8, edge[1]); continue; }
    ctx.fillRect(edge[0] + 4, edge[1] - .75, 14, 1.5); ctx.fillText(`${metres} m`, edge[0] + 23, edge[1]);
  }

  // Shadows fall on the wall, a little low and to the side.
  for (const { runner, moment } of moments) {
    if (!moment.body) continue;
    const cast: ReplayBody = {};
    for (const [name, [x, y, z]] of Object.entries(moment.body) as Array<[ReplayJoint, Point3]>) cast[name] = [x + z * .55, y - z * .5, .01];
    ctx.save(); ctx.globalAlpha = runner.ghost ? .16 : .34; drawBody(cast, "#0c0e14"); ctx.restore();
  }

  for (const hold of SPEED_ROUTE_BOLTS) {
    const { xMeters: x, yMeters: y } = hold.wall, middle = at([x, y, 0]);
    if (!middle || middle[1] < -60 || middle[1] > height + 60) continue;
    const since = time - (lead?.track.passed.get(hold.id) ?? Infinity), on = since >= 0;
    drawHold(x, y, hold.id, on, on && since < .7 ? 1 - since / .7 : 0);
    if (labels && hold.id === 10) {
      ctx.fillStyle = "#fff"; ctx.font = `700 ${Math.max(10, Math.min(18, middle[2] * .17))}px 'Big Shoulders', sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      const label = at([x, y, .11])!; ctx.fillText("10", label[0], label[1]);
    }
  }

  for (const { runner } of moments) drawTrail(runner);
  for (const { runner, moment } of [...moments].sort((a, b) => Number(!a.runner.ghost) - Number(!b.runner.ghost))) {
    ctx.save();
    if (runner.ghost) ctx.globalAlpha = .72;
    if (moment.body && Object.keys(moment.body).length >= 6) drawBody(moment.body, undefined, runner.ghost);
    else if (moment.center) {
      const middle = at(moment.center);
      if (middle) { ctx.fillStyle = (runner.ghost ? GHOST : LIVE).skin; ctx.beginPath(); ctx.arc(middle[0], middle[1], Math.max(5, middle[2] * .14), 0, 7); ctx.fill(); }
    }
    ctx.restore();
  }

  function drawHold(x: number, y: number, id: number, on: boolean, flash: number) {
    const turn = holdTurn(id) * Math.PI / 180, cos = Math.cos(turn), sin = Math.sin(turn);
    for (const { z, colour, lit, points } of SLICES) {
      if (!shape(points.map(([dx, dy]) => [x + dx * cos - dy * sin, y + dx * sin + dy * cos, z]))) return;
      ctx.save();
      if (flash && !z) { ctx.shadowColor = "#ff5a48"; ctx.shadowBlur = 38 * flash; }
      ctx.fillStyle = on ? lit : colour; ctx.fill(); ctx.restore();
    }
  }

  function drawTrail({ track, ghost }: SceneRunner) {
    const colours = ghost ? GHOST : LIVE;
    for (let index = 1; index < track.path.length; index += 1) {
      const a = track.path[index - 1], b = track.path[index];
      if (b.time > time) break;
      const from = at([a.x, a.y, .05]), to = at([b.x, b.y, .05]);
      if (!b.joined || !from || !to) continue;
      ctx.globalAlpha = Math.max(.28, 1 - (time - b.time) / 2.4) * (ghost ? .6 : 1);
      ctx.strokeStyle = colours.trail; ctx.lineWidth = Math.max(1.5, to[2] * .035);
      ctx.beginPath(); ctx.moveTo(from[0], from[1]); ctx.lineTo(to[0], to[1]); ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function drawBody(body: ReplayBody, plain?: string, ghost = false) {
    const kit = ghost ? GHOST : LIVE;
    /** A tapered limb, lit from the upper left. */
    const taper = (a: Screen, b: Screen, from: number, to: number, light: string, dark: string) => {
      const wideA = Math.max(1, from * a[2]), wideB = Math.max(.8, to * b[2]), angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
      ctx.beginPath(); ctx.arc(a[0], a[1], wideA, angle + Math.PI / 2, angle - Math.PI / 2); ctx.arc(b[0], b[1], wideB, angle - Math.PI / 2, angle + Math.PI / 2); ctx.closePath();
      if (plain) { ctx.fillStyle = plain; ctx.fill(); return; }
      const side = Math.cos(angle) - Math.sin(angle) > 0 ? 1 : -1, nx = Math.sin(angle) * wideA * side, ny = -Math.cos(angle) * wideA * side;
      const volume = ctx.createLinearGradient(a[0] + nx, a[1] + ny, a[0] - nx, a[1] - ny);
      volume.addColorStop(.15, light); volume.addColorStop(1, dark); ctx.fillStyle = volume; ctx.fill();
    };
    const between = (a: Screen, b: Screen, share: number): Screen => [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share, a[2] + (b[2] - a[2]) * share];
    const limb = ([from, to, thickA, thickB]: typeof BONES[number]) => {
      const a = body[from] && at(body[from]), b = body[to] && at(body[to]);
      if (!a || !b) return;
      taper(a, b, thickA, thickB, kit.skin, kit.shade);
      if (from.startsWith("hip")) taper(a, between(a, b, .5), thickA * 1.12, thickA * .98, kit.kit, kit.kitShade);
      // Hands and shoes carry on a little past the last tracked joint.
      if (to.startsWith("wrist")) taper(between(a, b, 1.06), between(a, b, 1.34), .036, .024, kit.skin, kit.shade);
      if (to.startsWith("ankle")) { const toe = to === "ankleL" ? -.1 : .1, end = body[to]!, tip = at([end[0] + toe, end[1] - .07, end[2]]); if (tip) taper(b, tip, .042, .03, kit.shoe, plain ?? "#5c100d"); }
    };
    BONES.slice(0, 4).forEach(limb);
    const { shoulderL: l, shoulderR: r, hipL, hipR } = body;
    if (l && r && hipL && hipR) {
      const corners = [l, r, hipR, hipL].map(at);
      if (corners.every(Boolean)) {
        const [a, b, c, d] = corners as Screen[], size = a[2] * .09;
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
        const waist = (from: Screen, to: Screen, inward: Screen): [number, number] => [(from[0] + to[0]) / 2 * .86 + inward[0] * .14, (from[1] + to[1]) / 2 * .86 + inward[1] * .14];
        const middle: Screen = [(a[0] + b[0] + c[0] + d[0]) / 4, (a[1] + b[1] + c[1] + d[1]) / 4, a[2]];
        ctx.quadraticCurveTo(...waist(b, c, middle), c[0], c[1]); ctx.lineTo(d[0], d[1]); ctx.quadraticCurveTo(...waist(d, a, middle), a[0], a[1]); ctx.closePath();
        const left = Math.min(a[0], d[0]) - size, right = Math.max(b[0], c[0]) + size, cloth = ctx.createLinearGradient(left, a[1], Math.max(right, left + 1), c[1]);
        cloth.addColorStop(0, plain ?? kit.kit); cloth.addColorStop(1, plain ?? kit.kitShade);
        ctx.fillStyle = ctx.strokeStyle = cloth; ctx.lineWidth = size; ctx.fill(); ctx.stroke();
      }
      // The face is hidden for most of a climb, so the head sits above the shoulders.
      const neck: Point3 = [(l[0] + r[0]) / 2, (l[1] + r[1]) / 2, (l[2] + r[2]) / 2], hips: Point3 = [(hipL[0] + hipR[0]) / 2, (hipL[1] + hipR[1]) / 2, 0];
      const lean = Math.hypot(neck[0] - hips[0], neck[1] - hips[1]) || 1;
      const above = (far: number) => at([neck[0] + (neck[0] - hips[0]) / lean * far, neck[1] + (neck[1] - hips[1]) / lean * far, neck[2]]);
      const base = above(.02), head = above(.24), crown = above(.28);
      if (base && head && crown) {
        taper(base, head, .048, .044, kit.skin, kit.shade);
        // Seen from behind: hair, not a face.
        taper(head, crown, .088, .094, ghost ? kit.shade : "#3a3230", ghost ? kit.kitShade : "#15110f");
      }
    }
    BONES.slice(4).forEach(limb);
  }
}

/** Behind and below the climber, rising with them. */
export function followCamera(center: Point3 | undefined, wide: boolean): Camera {
  const y = Math.max(1.6, Math.min(13.2, center?.[1] ?? 1.6)), x = center?.[0] ?? 1.5;
  return { eye: [1.5 + (x - 1.5) * .3 - (wide ? 1.5 : .7), Math.max(.7, y - 1.7), wide ? 5.4 : 6.6], look: [1.5 + (x - 1.5) * .25, y + .35, 0], fov: wide ? 46 : 44 };
}
export const wholeWallCamera: Camera = { eye: [-2.6, 5.4, 19], look: [1.5, 7.3, 0], fov: 46 };
