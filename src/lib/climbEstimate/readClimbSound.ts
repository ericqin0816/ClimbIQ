import { waitForAudioOperation } from "../abortableAudioOperation";
import { resampleMixedChannels } from "../detectAudioStartSignal";
import type { ClimbSound } from "./types";

const SAMPLE_RATE = 8000;
const CANCELLED = "Climb estimate cancelled.";

/** The recording's whole sound track as 8 kHz mono, or null when it has none this browser can read. Needs a page. */
export async function readClimbSound(source: Blob, signal?: AbortSignal): Promise<ClimbSound | null> {
  const Context = globalThis.AudioContext ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Context) return null;
  let context: AudioContext | undefined;
  try {
    const bytes = await waitForAudioOperation(() => source.arrayBuffer(), signal, CANCELLED);
    // Older browsers refuse such a low rate; the resampler then does the work.
    try { context = new Context({ sampleRate: SAMPLE_RATE }); } catch { context = new Context(); }
    const decoded = await waitForAudioOperation(() => context!.decodeAudioData(bytes), signal, CANCELLED);
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, index) => decoded.getChannelData(index));
    return { samples: resampleMixedChannels(channels, decoded.sampleRate, 0, decoded.length, SAMPLE_RATE), sampleRate: SAMPLE_RATE };
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  } finally {
    void context?.close().catch(() => undefined);
  }
}
