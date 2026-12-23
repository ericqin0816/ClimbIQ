import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import type { SavedAnalysisSession } from "../types";
import { buildCoachingEvidence, coachingBaselineOptions, coachingEvidenceFingerprint, type CoachingEvidence } from "../lib/coachingEvidence";
import { buildCoachingCatalog, parseCoachingPacket, validateCoachingPlan, type CoachingGoal, type CoachingPlan } from "../lib/coachingPolicy";
import { readCoachingResponse } from "../lib/coachingRequest";
import { createUUID } from "../lib/createUUID";
import { formatDay } from "./insights/formatDay";
import "./insights/insights.css";
import "./CoachingReviewPanel.css";

const LOCAL_APP = Capacitor.isNativePlatform();

export default function CoachingReviewPanel({ getCurrentSession, sessions, onJump, disabled, canSeek = true }: {
  getCurrentSession: () => SavedAnalysisSession; sessions: SavedAnalysisSession[];
  onJump: (time: number) => void; disabled: boolean; canSeek?: boolean;
}) {
  const [goal, setGoal] = useState<CoachingGoal>("overview");
  const [currentSnapshot, setCurrentSnapshot] = useState(getCurrentSession);
  const [baselineId, setBaselineId] = useState("");
  const [comparableFingerprint, setComparableFingerprint] = useState("");
  const [distinctAttemptFingerprint, setDistinctAttemptFingerprint] = useState("");
  const [evidence, setEvidence] = useState<CoachingEvidence | null>(null);
  const [plan, setPlan] = useState<CoachingPlan | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [localAccess, setLocalAccess] = useState(false);
  const [connection, setConnection] = useState<"checking" | "ready" | "error">("checking");
  const [consent, setConsent] = useState(false);
  const [accessCode, setAccessCode] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [ai, setAi] = useState(false);
  const [archived, setArchived] = useState(false);
  const [reviewId, setReviewId] = useState(() => new URLSearchParams(location.search).get("coachingReview") ?? "");
  const request = useRef<AbortController | null>(null);
  const requestId = useRef("");
  const headline = useRef<HTMLHeadingElement>(null);
  const revealReview = useRef(false);
  const evidenceBaselineId = useRef("");
  const latestSources = useRef({ getCurrentSession, sessions });
  useEffect(() => { latestSources.current = { getCurrentSession, sessions }; }, [getCurrentSession, sessions]);
  const baselineOptions = useMemo(() => coachingBaselineOptions(currentSnapshot, sessions), [currentSnapshot, sessions]);
  const selectedBaseline = baselineOptions.find(option => option.id === baselineId);
  const selectedIdentityFingerprint = useMemo(() => {
    const baseline = sessions.find(session => session.id === baselineId);
    return baseline ? coachingEvidenceFingerprint(currentSnapshot, baseline) : "";
  }, [baselineId, currentSnapshot, sessions]);
  const distinctAttemptsConfirmed = selectedIdentityFingerprint !== "" && distinctAttemptFingerprint === selectedIdentityFingerprint;
  const comparable = selectedIdentityFingerprint !== "" && comparableFingerprint === selectedIdentityFingerprint;
  const connectionRequest = useRef<AbortController | null>(null);
  const checkConnection = useCallback(async () => {
    if (LOCAL_APP) return;
    connectionRequest.current?.abort();
    const controller = new AbortController();
    connectionRequest.current = controller; setConnection("checking");
    try {
      const response = await fetch("/api/coaching?status=1", { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (typeof data?.enabled !== "boolean") throw new Error();
      if (controller.signal.aborted) return;
      setEnabled(data.enabled); setLocalAccess(data.enabled && data.localAccess === true); setConnection("ready");
    } catch {
      if (!controller.signal.aborted) { setEnabled(false); setLocalAccess(false); setConnection("error"); }
    }
  }, []);
  useEffect(() => {
    void checkConnection();
    const refresh = () => { void checkConnection(); };
    window.addEventListener("focus", refresh);
    return () => { connectionRequest.current?.abort(); request.current?.abort(); window.removeEventListener("focus", refresh); };
  }, [checkConnection]);
  function invalidate() {
    request.current?.abort(); request.current = null; setBusy(false); setEvidence(null); setPlan(null); setAi(false); setArchived(false); setMessage(""); requestId.current = "";
  }
  function stopWaiting() {
    request.current?.abort(); request.current = null; setBusy(false);
    setMessage("Stopped waiting. Your local review is unchanged. The server may still finish; retry checks the same request.");
  }
  function evidenceStillMatches(): boolean {
    if (!evidence || archived) return false;
    const current = latestSources.current.getCurrentSession();
    const baseline = evidenceBaselineId.current ? latestSources.current.sessions.find(item => item.id === evidenceBaselineId.current) : undefined;
    return (!evidenceBaselineId.current || !!baseline) && evidence.sourceFingerprint === coachingEvidenceFingerprint(current, baseline);
  }
  function rejectStaleReview() {
    invalidate();
    setCurrentSnapshot(latestSources.current.getCurrentSession());
    setMessage("The attempt or baseline changed. Review the current measurements again before using these points.");
  }
  useEffect(() => {
    // A save updates the library without changing the evidence. Keep its pending
    // request alive; only an actual source/baseline change invalidates the review.
    if (evidence && !archived && !evidenceStillMatches()) { rejectStaleReview(); return; }
    setCurrentSnapshot(latestSources.current.getCurrentSession());
  }, [sessions, evidence, archived]);
  function localReview() {
    invalidate();
    try {
      const current = getCurrentSession();
      setCurrentSnapshot(current);
      const baseline = comparable ? sessions.find(s => s.id === baselineId) : undefined;
      if (baselineId && (!comparable || !baseline || comparableFingerprint !== coachingEvidenceFingerprint(current, baseline) || !coachingBaselineOptions(current, [baseline])[0].eligible)) {
        setMessage("Choose a different timed attempt and check the climber, route, normal-speed video clocks, and physical marker events before comparing.");
        return;
      }
      const next = buildCoachingEvidence(current, goal, baseline, {
        comparisonContextConfirmed: comparable,
        distinctAttemptsConfirmed: !!baseline && distinctAttemptFingerprint === coachingEvidenceFingerprint(current, baseline),
      });
      evidenceBaselineId.current = baseline?.id ?? "";
      setEvidence(next); setPlan(next.catalog.defaultPlan);
      revealReview.current = true;
    } catch (error) { setMessage(error instanceof Error ? error.message : "This analysis does not yet contain usable evidence. Review the timing markers first."); }
  }
  async function hostedReview(loadSaved = false) {
    if (accessCode.trim().toLowerCase().startsWith("nvapi")) { setMessage("Do not enter your NVIDIA API key here. It belongs in server settings. This field takes a separate workspace access code."); return; }
    if (!enabled || (!localAccess && !accessCode) || (!loadSaved && (!evidence || !consent))) return;
    if (!loadSaved && !evidenceStillMatches()) { rejectStaleReview(); return; }
    request.current?.abort(); const controller = new AbortController(); request.current = controller;
    const requestedReviewId = reviewId;
    setBusy(true); setMessage("");
    try {
      // Local evidence review needs no secure browser API. Reserve a stable ID
      // only when an online generation is requested, retaining it for retries.
      if (!loadSaved && !requestId.current) requestId.current = createUUID();
      const { data, ...response } = await readCoachingResponse(loadSaved ? `/api/coaching?id=${encodeURIComponent(requestedReviewId)}` : "/api/coaching", {
        method: loadSaved ? "GET" : "POST", signal: controller.signal,
        headers: { ...(localAccess ? { "X-Climbiq-Local": "1" } : { Authorization: `Bearer ${accessCode}` }), ...(loadSaved ? {} : { "Content-Type": "application/json" }) },
        ...(loadSaved ? {} : { body: JSON.stringify({ consent: true, requestId: requestId.current, packet: evidence!.packet }) }),
      });
      if (controller.signal.aborted) return;
      if (!loadSaved && !evidenceStillMatches()) { rejectStaleReview(); return; }
      if (loadSaved && response.ok && data.id !== requestedReviewId) throw new Error("The response does not match the requested saved review. Try loading it again.");
      if (typeof data.id === "string" && /^[\w-]{21}$/.test(data.id)) setReviewId(data.id);
      if (response.status === 202) { setMessage("This review is reserved or still running. Keep its ID and load it later; retrying will not start a duplicate generation."); return; }
      if (!response.ok || data.status !== "complete") throw new Error(typeof data.error === "string" ? data.error : "NIM returned no supported review. Use the local evidence review.");
      const packet = parseCoachingPacket(data.packet); const catalog = buildCoachingCatalog(packet);
      const selected = validateCoachingPlan(data.plan, catalog);
      if (!loadSaved && JSON.stringify(packet) !== JSON.stringify(evidence!.packet)) throw new Error("The response does not match this analysis.");
      // Archived records cannot prove which local video is loaded: never attach seek links.
      if (loadSaved) { setEvidence({ packet, catalog, links: {}, currentName: "Saved numeric review", baselineName: undefined, sourceFingerprint: "", sectionReview: { items: [], note: "Load the original analysis to inspect video sections." } }); setArchived(true); }
      setPlan(selected); setAi(true);
      setMessage(loadSaved ? "Saved AI review loaded. Video links are withheld because this record does not identify your local video." : "NIM selected these points from the approved evidence. No model-written measurements or technique claims are shown.");
    } catch (error) {
      if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "Hosted review unavailable. Your local review is unchanged.");
    } finally { if (request.current === controller) { request.current = null; setBusy(false); } }
  }
  // Only a review the user just asked for takes focus. AI and archived results update in place.
  useEffect(() => {
    if (!revealReview.current) return;
    revealReview.current = false;
    headline.current?.focus();
  }, [evidence]);
  const visible = evidence && plan ? plan.observationIds.map(id => evidence.catalog.observations.find(o => o.id === id)!) : [];
  const focus = evidence?.catalog.focuses.find(f => f.id === plan?.focusId);
  function links(id: string) {
    if (!canSeek || archived) return null;
    return evidence?.links[id]?.map(link => <button key={`${id}-${link.label}`} onClick={() => {
      if (!evidenceStillMatches()) { rejectStaleReview(); return; }
      onJump(link.rawTime);
    }} disabled={disabled}>{link.label}</button>);
  }
  const otherTasks = evidence?.catalog.reviewTasks.filter(task => task.id !== focus?.id) ?? [];
  const seekable = canSeek && !archived;
  const setupReady = !baselineId || (comparable && !!selectedBaseline?.eligible && (!selectedBaseline.requiresDistinctAttemptConfirmation || distinctAttemptsConfirmed));
  return <div className="coaching-panel insight">
    {!(evidence && plan) && <div className="coaching-intro">
      <p className="i-lead">Find the next thing to look at.</p>
      <p>Your review picks one place to go back to, then shows the times behind it. It reads your measurements and never guesses at technique.</p>
    </div>}
    <div className="coaching-controls">
      <label>Look at<select value={goal} onChange={e => { invalidate(); setGoal(e.target.value as CoachingGoal); }}>
        <option value="overview">The whole run</option><option value="start">The start</option><option value="halves">Before and after Hold 10</option><option value="consistency">Repeatability</option>
      </select></label>
      <label>Compare with<select value={baselineId} onChange={e => { invalidate(); setBaselineId(e.target.value); setComparableFingerprint(""); setDistinctAttemptFingerprint(""); }}>
        <option value="">Nothing, just this run</option>{baselineOptions.map(option => <option key={option.id} value={option.id} disabled={!option.eligible}>
          {option.name}{option.date ? ` · ${formatDay(option.date)}` : ""}{option.totalSeconds !== null ? ` · ${option.totalSeconds.toFixed(3)}s` : ""}{option.reason ? ` (${option.reason})` : ""}
        </option>)}
      </select></label>
    </div>
    {!baselineId && !baselineOptions.some(option => option.eligible) && <p className="coaching-baseline-note i-note">Save another timed run to compare against it here.</p>}
    {baselineId && <><label className="coaching-check i-check"><input type="checkbox" checked={comparable} onChange={e => { invalidate(); setComparableFingerprint(e.target.checked ? selectedIdentityFingerprint : ""); }} /><span>I checked both recordings: two different climbs, same climber, same route, comparable normal-speed video clocks, and markers on the same physical events.</span></label>
      <p className="coaching-baseline-note i-note">This is your own check, not independent verification or a timing-accuracy guarantee. If you are not sure, choose “just this run”.</p></>}
    {selectedBaseline?.requiresDistinctAttemptConfirmation && <div className="coaching-identity-check">
      <p>{selectedBaseline.warning}</p><label className="coaching-check i-check"><input type="checkbox" checked={distinctAttemptsConfirmed}
        onChange={e => { invalidate(); setDistinctAttemptFingerprint(e.target.checked ? selectedIdentityFingerprint : ""); }} /><span>Their recording details overlap, but these are different climbs, not edited copies of one.</span></label>
    </div>}
    <div className="coaching-go">
      <button className="primary" disabled={disabled || !setupReady} onClick={localReview}>Review my run</button>
      <p className="coaching-privacy-note i-note">Runs on this device. No upload, no account.</p>
    </div>
    {evidence && plan && <section className="coaching-result" aria-label="Evidence review">
      <p className="coaching-mode"><strong>{ai ? "AI-prioritized review · NVIDIA NIM" : "Local evidence review"}</strong> <span>{evidence.currentName}{evidence.baselineName ? ` against ${evidence.baselineName}` : ""}</span></p>
      <div className={`coaching-headline ${evidence.catalog.headline.state}`}><h3 ref={headline} tabIndex={-1} className="i-lead">{evidence.catalog.headline.title}</h3><p>{evidence.catalog.headline.detail}</p></div>
      {focus && <article className="coaching-focus"><h3><span>Next</span> {focus.title}</h3><p>{focus.text}</p>{focus.id === "record-comparable" && !evidence.baselineName && !archived && baselineOptions.some(option => option.eligible) && <p>You already have saved runs to choose from under Compare with.</p>}<div className="button-row">{focus.evidenceIds.map(links)}</div></article>}
      {!canSeek && !archived && <p className="coaching-reattach-note i-note">Your saved measurements are available offline. Attach the original recording to jump to these moments.</p>}

      {evidence.catalog.comparisonRows.length > 0 && <div className="i-scroll"><table className="coaching-comparison">
        <caption><strong>Section times</strong> Minus means this run was shorter.</caption>
        <thead><tr><th scope="col">Section</th><th scope="col">Before</th><th scope="col">This run</th><th scope="col">Difference</th></tr></thead>
        <tbody>{evidence.catalog.comparisonRows.map(row => <tr key={row.id}>
          <th scope="row">{row.label}</th><td>{row.baselineSeconds.toFixed(3)}s</td><td>{row.currentSeconds.toFixed(3)}s</td>
          <td className={`coaching-delta ${row.outcome}`}><strong>{row.deltaSeconds > 0 ? "+" : row.deltaSeconds < 0 ? "−" : ""}{Math.abs(row.deltaSeconds).toFixed(3)}s</strong>
            <small>{row.outcome === "similar" ? "Too close to call" : row.outcome === "shorter" ? "Shorter" : "Longer"}. Rule: {row.thresholdSeconds.toFixed(3)}s</small></td>
        </tr>)}</tbody>
      </table></div>}

      <div className="coaching-observations"><h3>What the measurements show</h3>
        {visible.length === 0 ? <p>Nothing about this run is supported yet. Do the timing check first.</p>
          : visible.map(o => <article key={o.id}><h4>{o.title}</h4><p>{o.text}</p><div className="button-row">{links(o.id)}</div></article>)}
      </div>

      {(evidence.sectionReview.items.length > 0 || evidence.sectionReview.note) && <details className="coaching-sections i-fold" open={evidence.catalog.comparisonRows.length === 0}>
        <summary>Sections worth a replay</summary>
        {evidence.sectionReview.items.map(section => <article key={section.id}>
          <h4>{section.label} <span>{section.seconds.toFixed(3)}s{section.baselineSeconds !== undefined ? `, was ${section.baselineSeconds.toFixed(3)}s` : ""}</span></h4>
          <p>{section.text} <small>{section.evidence === "COM wall estimate" ? "Estimated from body tracking" : section.evidence === "Accepted timing" ? "From your markers" : section.evidence}.</small></p>
          {seekable && <div className="button-row">
            <button disabled={disabled} onClick={() => onJump(section.startRawTime)}>View {section.label} entry</button>
            <button disabled={disabled} onClick={() => onJump(section.endRawTime)}>View {section.label} exit</button>
          </div>}
        </article>)}
        <p className="i-note">{evidence.sectionReview.note}</p>
      </details>}

      {otherTasks.length > 0 && <section className="coaching-review-tasks" aria-label="Evidence checks still needed">
        <h3>Still to check</h3>
        <p className="i-note">These would make the review stronger. They are not faults in your climbing.</p>
        <ul>{otherTasks.map(task => <li key={task.id}>
          <h4>{task.title}</h4><p>{task.text}</p><div className="button-row">{task.evidenceIds.map(links)}</div>
        </li>)}</ul>
      </section>}

      <details className="coaching-limits i-fold" open><summary>Limits of this review</summary><div className="i-fold-body">{evidence.catalog.limitations.map(l => <p key={l.id}><strong>{l.title}.</strong> {l.text}</p>)}</div></details>
    </section>}
    {!LOCAL_APP && <section className="coaching-hosted" aria-label="AI review">
      <h3>AI review <small>Optional</small></h3>
      <p>{connection === "checking" ? "Checking AI connection…" : connection === "error" ? "Could not reach the AI server. Your review here still works. Refresh to try again." : localAccess ? "Connected on this computer. No access code needed." : enabled ? "Connected. Enter your workspace access code to use it." : "Not set up at this address, and you do not need it. If you set it up on your own computer, open http://127.0.0.1:5173/ there."}</p>
      <button disabled={connection === "checking"} onClick={() => void checkConnection()}>Refresh AI connection</button>
      {enabled && <>
        {!localAccess && <label>Workspace access code (not your NVIDIA API key)<input type="password" autoComplete="off" disabled={busy} value={accessCode} onChange={e => setAccessCode(e.target.value)} /></label>}
        <label className="coaching-check i-check"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} /><span>Send this numeric evidence to NVIDIA and save the review on the server. No video, file names, names, or notes are sent. Records remain until the workspace owner deletes them.</span></label>
      </>}
      <button className="primary" disabled={!enabled || connection !== "ready" || disabled || busy || ai || !evidence || !consent || (!localAccess && !accessCode)} onClick={() => void hostedReview()}>{busy ? "Getting AI review…" : "Get AI review"}</button>
      <p className="coaching-status" role="status" aria-live="polite">{message}</p>
      {enabled && !evidence && <p className="i-note">Press Review my run first. That prepares the numbers.</p>}
      {enabled && evidence && !consent && <p className="i-note">Tick the box above to allow sending.</p>}
      {busy && <button onClick={stopWaiting}>Stop waiting</button>}
      {enabled && <details className="i-fold"><summary>Open a saved AI review</summary>
        <label>Saved review ID<input disabled={busy} value={reviewId} onChange={e => setReviewId(e.target.value)} /></label>
        <button disabled={busy || (!localAccess && !accessCode) || !/^[\w-]{21}$/.test(reviewId)} onClick={() => void hostedReview(true)}>Load saved review</button>
        {/^[\w-]{21}$/.test(reviewId) && <p><a href={`?coachingReview=${encodeURIComponent(reviewId)}#coaching-review`}>Saved review link</a>{!localAccess && " · workspace access code required"}</p>}
      </details>}
    </section>}
    {LOCAL_APP && <p className="coaching-status" role="status" aria-live="polite">{message}</p>}
  </div>;
}
