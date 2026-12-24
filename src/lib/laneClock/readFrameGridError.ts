/** One message a climber can act on; the technical reasons stay in `cause`. */
export function unreadableVideo(decodeFailure: unknown, playerFailure: unknown): Error {
  const text = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);
  return new Error("This browser could not read the recording's frames. Export it as an H.264 MP4 (on iPhone: Settings, Camera, Formats, Most Compatible) and try again.",
    { cause: `Decoder: ${text(decodeFailure)} Player: ${text(playerFailure)}` });
}
