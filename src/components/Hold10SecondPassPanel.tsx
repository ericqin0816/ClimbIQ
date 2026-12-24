import type { Hold10SecondPassResult } from "../lib/hold10SecondPass";
import { focusReviewOpener } from "../lib/reviewFocus";
import "./Hold10SecondPassPanel.css";

export default function Hold10SecondPassPanel({ result, disabled, onReview }: {
  result: Hold10SecondPassResult; disabled: boolean; onReview: (rawTime: number) => void;
}) {
  const { evidence, previews } = result;
  return <section className="hold10-second-pass" aria-label="Hold 10 second-pass evidence"
    data-target-source={evidence.targetSource} data-evidence-kind={evidence.kind}
    data-coarse-time={evidence.coarseRawTime} data-dense-time={evidence.diagnostics?.candidateRawTime}>
    <div className="hold10-second-pass-heading">
      <div><h3>Hold 10 close-up</h3>
        <small>Second pass · {evidence.selectedFrames}/{evidence.requestedFrames} tracked samples · 15 samples/s</small></div>
      <span>{evidence.kind === "contact-candidate" ? "Possible contact" : evidence.kind === "height-passage" ? "Height estimate" : "Needs review"}</span>
    </div>
    <p>{evidence.kind === "contact-candidate"
      ? `The ${evidence.hand ?? "tracked"} hand stayed near the identified Hold 10. Check the frames, then confirm it in the video.`
      : evidence.kind === "height-passage"
        ? "The hand passed Hold 10 height. That is a hint, not confirmed contact with the hold."
        : "The closer scan could not confirm Hold 10. Both estimates are here to check; no contact or split was accepted."}</p>
    <details className="hold10-detection-details">
      <summary>How this was found</summary><p>{evidence.reason}</p>
    </details>
    <p className="muted">Broad pass: {evidence.coarseRawTime.toFixed(3)}s · Review cursor: {evidence.candidateRawTime.toFixed(3)}s
      {evidence.diagnostics?.candidateRawTime !== undefined && ` · Closer estimate: ${evidence.diagnostics.candidateRawTime.toFixed(3)}s`}
      {evidence.shiftSeconds !== undefined && ` · Shift: ${evidence.shiftSeconds >= 0 ? "+" : ""}${evidence.shiftSeconds.toFixed(3)}s`}
      {evidence.sampleBracket && ` · Adjacent tracked samples: ${evidence.sampleBracket.startRawTime.toFixed(3)}–${evidence.sampleBracket.endRawTime.toFixed(3)}s`}
    </p>
    <p className="hold10-filmstrip-explanation">Pick a frame to open it in the video. Nothing is accepted until you say so.</p>
    <div className="hold10-evidence-frames" role="group" aria-label="Scrollable Hold 10 context filmstrip">
      {previews.map(frame => <button type="button" key={frame.rawTime} onClickCapture={focusReviewOpener} onClick={() => onReview(frame.rawTime)} disabled={disabled}
        data-raw-time={frame.rawTime} data-timestamp-method={frame.timestampMethod ?? "seek-cursor"}
        aria-label={`Review Hold 10 ${frame.label.toLowerCase()} at ${frame.rawTime.toFixed(3)} seconds`}>
        <img src={frame.imageUrl} alt={`${frame.label} near Hold 10 at ${frame.rawTime.toFixed(3)} seconds`} />
        <span>{frame.label} <strong>{frame.rawTime.toFixed(3)}s</strong></span>
      </button>)}
    </div>
    <small>Yellow ring: estimated hold location, when available. {evidence.kind === "contact-candidate"
      ? "Blue ring: nearby tracked hand estimate, not proof of contact. "
      : "Unconfirmed hand rings are hidden. "}Previews stay on this device. {previews.every(frame=>frame.timestampMethod === "video-frame")
        ? "Times identify decoded source frames. " : "Some times are approximate seek cursors. "}No split is accepted by viewing a frame.</small>
  </section>;
}
