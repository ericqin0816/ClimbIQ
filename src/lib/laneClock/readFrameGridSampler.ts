/** Area-averages upright video frames into a packed RGB grid on a 2D canvas. */

type Surface = OffscreenCanvas | HTMLCanvasElement;
type Context = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

export interface UprightFrame {
  /** Displayed size: square pixels, after rotation. */
  width: number;
  height: number;
  /** Clockwise degrees to turn the decoded image, then an optional mirror. */
  rotation?: number;
  flip?: boolean;
}

const DEFAULT_COLUMNS = 96;
const MINIMUM_COLUMNS = 48;
/** Long high-frame-rate clips lose grid cells before they lose frames. */
const PREFERRED_GRID_BYTES = 192 * 1024 * 1024;
const MAXIMUM_GRID_BYTES = 512 * 1024 * 1024;
const TILES_ACROSS = 8;
const TILES = 32;

export function chooseGridSize(frame: UprightFrame, frameCount: number, requestedColumns?: number): { columns: number; rows: number } {
  if (!(frame.width > 0) || !(frame.height > 0)) throw new Error("The recording has no usable picture size.");
  const rowsFor = (columns: number) => Math.max(1, Math.round(columns * frame.height / frame.width));
  let columns = requestedColumns ?? DEFAULT_COLUMNS;
  if (!Number.isInteger(columns) || columns < 1) throw new Error("Grid columns must be a positive whole number.");
  if (requestedColumns === undefined) {
    const affordable = Math.floor(Math.sqrt(PREFERRED_GRID_BYTES / 3 / Math.max(1, frameCount) * frame.width / frame.height));
    columns = Math.max(MINIMUM_COLUMNS, Math.min(columns, affordable));
  }
  const rows = rowsFor(columns);
  if (columns * rows * 3 * frameCount > MAXIMUM_GRID_BYTES) throw new Error("This recording is too long to time in one pass. Trim it to the climb and try again.");
  return { columns, rows };
}

/** Halvings before the grid. A bilinear draw reads every source pixel only while
 *  it shrinks by at most two; exact halvings after that are true box averages. */
export function halvingsFor(sourceWidth: number, columns: number): number {
  return Math.max(0, Math.ceil(Math.log2(sourceWidth / (2 * columns)) - 1e-9));
}

/** Copy one RGBA tile of an atlas into a tightly packed RGB frame. */
export function copyTile(rgba: Uint8ClampedArray | Uint8Array, atlasWidth: number, left: number, top: number,
  columns: number, rows: number, rgb: Uint8Array, offset: number): void {
  let to = offset;
  for (let row = 0; row < rows; row++) {
    let from = ((top + row) * atlasWidth + left) * 4;
    for (let column = 0; column < columns; column++, from += 4, to += 3) {
      rgb[to] = rgba[from];
      rgb[to + 1] = rgba[from + 1];
      rgb[to + 2] = rgba[from + 2];
    }
  }
}

function createSurface(width: number, height: number, willReadFrequently = false): { canvas: Surface; context: Context } {
  let canvas: Surface;
  if (typeof OffscreenCanvas === "function") canvas = new OffscreenCanvas(width, height);
  else {
    if (typeof document === "undefined") throw new Error("Canvas is unavailable in this background task.");
    canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
  }
  const context = canvas.getContext("2d", { alpha: false, willReadFrequently }) as Context | null;
  if (!context) throw new Error("Canvas is unavailable in this browser.");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "low";
  return { canvas, context };
}

export class GridSampler {
  private readonly levels: Array<{ canvas: Surface; context: Context }> = [];
  private readonly atlas: { canvas: Surface; context: Context };
  private readonly waiting: number[] = [];

  constructor(private readonly frame: UprightFrame, private readonly columns: number, private readonly rows: number,
    private readonly rgb: Uint8Array) {
    for (let scale = 2 ** halvingsFor(frame.width, columns); scale > 1; scale /= 2) this.levels.push(createSurface(columns * scale, rows * scale));
    // Explicitly not "read frequently": that would keep every GPU frame draw on the CPU.
    this.atlas = createSurface(columns * TILES_ACROSS, rows * Math.ceil(TILES / TILES_ACROSS));
  }

  /** Draws synchronously, so the caller may close a VideoFrame straight away. */
  add(image: CanvasImageSource, index: number): void {
    const tile = this.waiting.length;
    const left = (tile % TILES_ACROSS) * this.columns, top = Math.floor(tile / TILES_ACROSS) * this.rows;
    const targets = [...this.levels.map(level => ({ context: level.context, x: 0, y: 0, width: level.canvas.width, height: level.canvas.height })),
      { context: this.atlas.context, x: left, y: top, width: this.columns, height: this.rows }];
    const first = targets[0], quarterTurn = (this.frame.rotation ?? 0) % 180 !== 0;
    first.context.save();
    first.context.translate(first.x + first.width / 2, first.y + first.height / 2);
    if (this.frame.flip) first.context.scale(-1, 1);
    first.context.rotate((this.frame.rotation ?? 0) * Math.PI / 180);
    const width = quarterTurn ? first.height : first.width, height = quarterTurn ? first.width : first.height;
    first.context.drawImage(image, -width / 2, -height / 2, width, height);
    first.context.restore();
    for (let step = 1; step < targets.length; step++) {
      const from = this.levels[step - 1].canvas, to = targets[step];
      to.context.drawImage(from, 0, 0, from.width, from.height, to.x, to.y, to.width, to.height);
    }
    this.waiting.push(index);
    if (this.waiting.length === TILES) this.flush();
  }

  flush(): void {
    if (!this.waiting.length) return;
    const width = this.columns * TILES_ACROSS;
    const { data } = this.atlas.context.getImageData(0, 0, width, this.rows * Math.ceil(this.waiting.length / TILES_ACROSS));
    const frameBytes = this.columns * this.rows * 3;
    this.waiting.forEach((index, tile) => copyTile(data, width, (tile % TILES_ACROSS) * this.columns,
      Math.floor(tile / TILES_ACROSS) * this.rows, this.columns, this.rows, this.rgb, index * frameBytes));
    this.waiting.length = 0;
  }

  /** WebKit keeps canvas memory until the backing store is resized. */
  dispose(): void {
    this.waiting.length = 0;
    for (const { canvas } of [...this.levels, this.atlas]) canvas.width = canvas.height = 0;
  }
}
