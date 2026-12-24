import "./RecordingGuide.css";

export function RecordingGuide() {
  return (
    <details className="recording-guide">
      <summary>How to film it</summary>
      <ul>
        <li><strong>Keep the phone still.</strong> Prop it up. No zooming, no panning.</li>
        <li><strong>Fit the whole lane.</strong> Floor to pad, with the start light in view.</li>
        <li><strong>Start early, stop late.</strong> Record from before the beeps until after the pad.</li>
        <li><strong>Normal speed, sound on.</strong> Slow motion and edits change the clock, and ClimbIQ can't undo that.</li>
      </ul>
      <p>Your video never leaves this device. Times are for training and don't replace official timing.</p>
    </details>
  );
}

export default RecordingGuide;
