export interface VideoEdit {
  /** False when only the player can place this recording's frames in time. */
  supported: boolean;
  /** Container time at which the list starts the picture; null without a list. */
  start: number | null;
  /** Container time after which no frame is displayed; phone trims keep extra frames. */
  end: number;
}

const WHOLE_TRACK: VideoEdit = { supported: true, start: null, end: Infinity };

/**
 * The demuxer applies the start of the first edit-list segment and nothing else.
 * This reads the rest: where that segment ends, and whether the recording plays
 * several segments or changes speed, which only the player can follow.
 */
export async function readVideoEdit(source: Blob): Promise<VideoEdit> {
  let offset = 0;
  while (offset + 8 <= source.size) {
    const head = new DataView(await source.slice(offset, offset + 16).arrayBuffer());
    const { size, type } = readHeader(head, 0, source.size - offset);
    if (size < 8 || !/^[\x20-\x7e]{4}$/.test(type)) break;
    if (type === "moov") return readMovie(new DataView(await source.slice(offset, offset + size).arrayBuffer()));
    offset += size;
  }
  return WHOLE_TRACK;
}

function readHeader(view: DataView, at: number, available: number): { size: number; type: string; header: number } {
  const type = String.fromCharCode(view.getUint8(at + 4), view.getUint8(at + 5), view.getUint8(at + 6), view.getUint8(at + 7));
  const size = view.getUint32(at);
  if (size === 1 && at + 16 <= view.byteLength) return { size: Number(view.getBigUint64(at + 8)), type, header: 16 };
  return { size: size === 0 ? available : size, type, header: 8 };
}

function* boxes(view: DataView, from: number, to: number): Generator<{ type: string; start: number; end: number }> {
  let at = from;
  while (at + 8 <= to) {
    const { size, type, header } = readHeader(view, at, to - at);
    if (size < header || at + size > to) return;
    yield { type, start: at + header, end: at + size };
    at += size;
  }
}

function readMovie(view: DataView): VideoEdit {
  const moov = boxes(view, 0, view.byteLength).next().value;
  if (!moov) return WHOLE_TRACK;
  let timescale = 0;
  for (const child of boxes(view, moov.start, moov.end)) {
    if (child.type === "mvhd") timescale = view.getUint32(child.start + (view.getUint8(child.start) === 1 ? 20 : 12));
    if (child.type !== "trak") continue;
    let isVideo = false, edit = WHOLE_TRACK;
    for (const box of boxes(view, child.start, child.end)) {
      if (box.type === "mdia") {
        for (const inner of boxes(view, box.start, box.end)) {
          if (inner.type === "hdlr" && inner.end - inner.start >= 12 && view.getUint32(inner.start + 8) === 0x76696465) isVideo = true;
        }
      } else if (box.type === "edts") {
        for (const list of boxes(view, box.start, box.end)) if (list.type === "elst") edit = readEditList(view, list.start, list.end, timescale);
      }
    }
    if (isVideo) return edit;
  }
  return WHOLE_TRACK;
}

function readEditList(view: DataView, start: number, end: number, timescale: number): VideoEdit {
  if (end - start < 8) return WHOLE_TRACK;
  const wide = view.getUint8(start) === 1, entry = wide ? 20 : 12;
  const count = Math.min(view.getUint32(start + 4), Math.floor((end - start - 8) / entry));
  let segments = 0, delay = 0, shown = 0, openEnded = false;
  for (let index = 0; index < count; index++) {
    const at = start + 8 + index * entry;
    const duration = wide ? Number(view.getBigUint64(at)) : view.getUint32(at);
    const mediaTime = wide ? Number(view.getBigInt64(at + 8)) : view.getInt32(at + 4);
    // An empty edit before the picture is a plain delay; one after it is a gap.
    if (mediaTime === -1 && !segments) { delay += duration; continue; }
    if (mediaTime === -1 || view.getInt32(at + entry - 4) !== 0x10000 || ++segments > 1) return { supported: false, start: null, end: Infinity };
    shown = duration;
    // Fragmented files leave the length open.
    openEnded = duration === 0;
  }
  if (!segments || !(timescale > 0)) return WHOLE_TRACK;
  return { supported: true, start: delay / timescale, end: openEnded ? Infinity : (delay + shown) / timescale };
}
