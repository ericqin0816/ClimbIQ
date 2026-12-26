# Changelog

User-facing changes and their limits. Detailed experiments and regression
observations are recorded in [benchmarks](benchmarks).

## Read wall clocks faster — 2026-12-25 (0.36.0)

- Looking for the wall clock takes about 40 percent less time per frame.
- Clips that end right after the clock comes into view get a close look at their last
  three seconds.
- Two clocks that hang side by side, one for each lane, are read one by one.
  Timers that write out the hours, like 00:00:06.658, are understood too.
- The reader learned from many more real clocks, in climbing and other sports. This did
  not show on new gyms: in a sealed test it found the right time in 8 of 18 clips, the
  same as the version before. On 152 clips without a stopped clock it offered a time 28
  times, against 23 before. Compare the digits with the picture.

## Read wall clocks in more gyms — 2026-12-25 (0.35.0)

- The clock reader has now learned from 2,133 real clock pictures in 126 public
  climbing videos, next to better drawn ones. On 54 clips from other channels it
  finds the right time in 37. The version before found 19 of the same 54.
- It understands clocks whose dot cannot be made out: 5166 is 5.166 and 05783 is
  5.783. It no longer offers years, round times such as 7.00, or digits that were
  on the wall before the climb could have ended.
- It offers three times at most, clocks before other digits. It still misreads:
  on those 54 clips it also offered 39 other times. About a third were real times
  of another run or a personal best on screen. Compare the digits with the picture.
- Reading one frame takes less time than before.

## Read your time from the wall clock — 2026-12-25 (0.34.0)

- When there is no lane light but the start is known, look for a lit clock on the
  wall that has stopped. The app shows the clock, cut from your video, next to the
  digits it read. Confirm it and the finish is set from it; nothing is used until
  you do. In a race it can offer both clocks.
- This also works after you set the start by hand: run the analysis again.
- It reads seven-segment clocks. It found the right time in 13 of the 18 labelled
  clips it was built with, but only in 3 of 7 clips it had never seen, and there it
  offered a wrong time for three clocks. Compare it with the picture. Dot-matrix
  boards and printed graphics are often misread.
- Find more starts from beeps or a horn, including climbers filmed from close by.
  27 of 37 labelled starts in clips from other places are now timed, each within
  0.06 s of its label. Most of those labels were placed with the same sound finder
  and then checked in frames, so they show that the right moment is chosen rather
  than how exact it is.
- Refuse a start sound that comes while somebody is already climbing, which happens
  in edited clips whose sound belongs to another moment.

## Find the start in gyms without a lane light — 2026-12-23 (0.33.0)

- When there is no lane light, listen for the start beeps or start horn and check
  that a climber leaves the ground right after it. On clips from other gyms the
  app used to suggest a wrong moment after about half a minute; it now accepts
  the start in seconds. If either part is missing it says so and falls back to
  the older search for you to review.
- Of 13 outside clips with one labelled start, it timed 4, each within 0.05 s. The
  other 9 were declined. Only two beep pitches and one horn are recognised.
  Labels were read from frames and sound by an AI agent, not by timing equipment.
- The finish is not automatic there. Set it by hand on the pad frame.
- With a still camera and one climber, a full analysis after that can also track
  the body and replay the climb, as long as the holds are clear enough to measure
  the wall. This worked on one of the two such clips tried.

## Replay your climb on a drawn wall — 2026-12-23 (0.32.0)

- Replay a tracked climb on a drawn speed wall. Play it at full, half or quarter
  speed, scrub it, follow the climber or see the whole wall, and jump to the same
  moment in the video.
- Race a saved climb. It climbs beside you as a ghost and the gap shows who is
  ahead. The video is not needed for a saved climb to replay.
- Save the body joints a replay needs. Climbs saved before this version kept only
  the hands, so they show as a dot instead of a body.
- Leave a gap where tracking lost the climber rather than drawing invented
  movement. Distance off the wall is not measured; the drawing uses a fixed guess.
- Give the whole app one dark look, a climbing wall on the opening screen and a
  display typeface served from the app itself.
- Say the Hold 10 result in one line and keep the scan numbers under
  **How this was found**.

## Lane clock, better tracking and a new look — 2026-12-23 (0.31.0)

- Time climbs from the wall's own lane light. ClimbIQ now reads every frame and
  fits the whole climb at once instead of searching for separate start and finish
  flashes. On the eight private phone recordings with a known total, every result
  is within 0.03 s. The previous version timed two of the eight without help. All
  eight were filmed on one wall and used during development.
- Ask which climb is yours when a video shows two climbers or several climbs.
- Keep times you set or checked yourself when you run the analysis again.
- Stop and say so when an official time you entered disagrees with the lane light.
- Follow the climber with crops that move with them, and smooth the result over
  the whole climb. Tracking now works on all eight recordings and gives a usable
  position on 84% to 100% of the sampled frames. Default sampling is 10 frames per second instead of 5.
- Measure the wall from the 20 known hold positions, so metres and speeds no
  longer rely on the lane lights. The old estimate remains as the fallback.
- Redesign the timer, results, comparison and training log.
- Move to Vite 8, Vitest 5, TypeScript 7 and React 19.3.

## Detection and climber selection — 2026-10-23

- Require chromatic support throughout Start verification and observed support
  for the preceding color state. Controlled tests improve; real-world endpoint
  accuracy remains unestablished.
- Pause automatic Finish, movement, and tracking when discovered cues point to
  incompatible climber regions. Bind lane evidence to the current recording,
  accepted Start, and selected body region. Changing climbers clears dependent
  annotations while preserving the shared Start and attempt identity.
- Add a direct **Select climber** action with source-frame capture, cancellation,
  keyboard region entry, and manual Finish recovery that leads to Save.
- Add an original CC0 dual-lane workflow fixture and production browser checks.
  The [ten-round report](docs/detection-refinement-cycles-2026-10-23.md) publishes
  per-round ratings, rejected approaches, automatic coverage, and evidence gaps.

## Review refinements — 2026-10-22

- Fixed keyboard wall-corner editing, malformed imported session fields, and
  local attempt dates. Phone frame-review evidence and acceptance controls remain
  above fixed navigation, and closing review restores its opener.
- Made practice visible on the first screen, linked meaningful reviewed phase
  changes directly to replay, and added one verified preparation action for the
  bundled synthetic pair. Personal recordings retain explicit confirmation.
- Made save guidance reflect unsaved content, extracted dataset/report
  serialization, and retained the accepted Start build separately from the
  exporter through save, import, correction, and reload.
- Applied production headers to browser verification, added provenance workflows,
  and tightened independent-study evidence and adjudication checks. Details and
  evidence limits are in the [three-round review](docs/review-cycles-2026-10-22.md).

## 0.30.0 — 2026-10-22

- Integrated the saved-library concurrency, staged replacement-video decoding,
  explicit attachment, attempt identity, timing-only mode, recording guide, and
  Saved-screen work with current main's coaching improvements.
- Added original CC0 practice recordings and a guided inspect → review → save →
  compare walkthrough. Their authored references are synthetic, not independent
  real-climber labels. Hold 10 phases require an explicit frame review.
- Added section replay with two explicitly attached originals, elapsed-time
  synchronization, per-attempt stopping, and grouped recent-attempt history.
  A pending Start correction now takes priority over an older open result.
- Extracted decoder preparation, analysis queue/restoration, library state, and
  session decoding from App. Late work cannot restore a replacement recording.
- Added blinded study reporting with hash/build matching, grouped splits,
  two-reviewer adjudication, and separate error, false acceptance, coverage,
  correction effort, and return-use counts. No new participants were observed.
- Updated Vite to 7.3.7, source-map-js to 1.2.2, and Vitest to 4.1.12. Added
  production workflow checks in Chromium and macOS WebKit, including phone
  viewports. Native compilation and actual iPhone checks remain outstanding.

## Earlier iPhone beta foundation

- Manual center-of-mass and calibration controls now honor video preparation,
  attachment, review, and library-save activity. Their own analysis still supports
  cancellation and publishes completed results.
- Native exports use secure random bytes when the browser's UUID helper is
  unavailable. Local coaching works without UUID generation; online request IDs
  are created only when an online review is requested.
- Saved comparison and coaching selectors use accepted timing directly instead
  of processing every stored motion trace. Full tracking summaries are still
  calculated for the selected attempts.
- Online coaching waits have a timeout and a Stop waiting action. Local evidence
  stays available after interrupted or unreadable responses, and retries keep
  the same request ID to avoid starting a duplicate generation. Saved-review
  responses must match the requested ID before they can replace the display.
  Saving unchanged evidence preserves a pending review; changes to its selected
  baseline invalidate the review and reject late responses.
- Improved phone focus and layout for video attachment, saved-attempt search,
  and comparison, including long attempt names and accessible headings.
- Added an optional Start & finish only scope using the same timing acceptance
  checks while skipping movement results, pose tracking, and hold splits. Full
  analysis remains the default; a reviewed Start resumes the scope that requested
  it even if the selector changes while review is pending.
- A rerun that finds no confirmed Start or needs review preserves the prior
  accepted analysis. Discovered lane calibration becomes active only after a
  replacement Start is accepted; new suggestions remain separate from old timing.
- Pose inference now uses a background worker on supported browsers, keeping the
  interface responsive during model processing. Unsupported or blocked workers
  fall back before processing; native remains on the existing path pending device
  tests. Paired desktop crop/output checks matched; overall throughput is similar.
- Pose crops prefer software rendering to reduce repeated-run variation observed
  in desktop Chrome. Full app repeats matched exactly on two tested recordings;
  the change has a small processing cost and does not establish pose accuracy or
  repeatability on an iPhone.
- Opening a replacement video waits for a decoded frame before changing the
  current analysis. Damaged or cancelled selections preserve unsaved work. Unknown
  associations between a recording and saved timing require an explicit choice;
  matching filenames alone no longer attach old measurements to new footage.
- Made the total time more readable on phones, clarified timing status, and made
  Duplicate include the current unsaved edits while preserving the original.
- Added searchable saved attempts, timing filters, offline saved-run editing and
  review, and undo for the most recent deletion. Visual and keyboard workflow
  order now agree, with the saved library after the current analysis.
- Protected browser saves against stale tabs: a conflicting write preserves the
  newer library, while the open analysis can be exported or saved as a separate
  copy after reloading. Migration and first saves use the same transaction guard.
- Copied analyses retain the original attempt identity through save, duplication,
  import, and export. Editing their markers cannot become a performance gain;
  ambiguous legacy recordings require confirmation that they are distinct runs.
- Coaching comparisons now use separate timing thresholds for the total and each
  reviewed phase, so a coarse Hold 10 marker does not hide a supported total-time
  difference. Existing version-one hosted reviews remain readable.
- Coaching now leads with supported overall/section changes, explains offsetting
  phases, and keeps unresolved evidence checks visible. Source fingerprints
  reject stale review links and responses; native review remains local.
- Refined upper electronic finish cues using actual source frames, including
  distinct low-frame-rate observations. Failed fine verification cannot retain
  a High-confidence coarse finish. Motion scans now honor cancellation promptly.
- Reused one integrity-verified pose model while retaining a fresh tracker for
  each analysis. Three-pass fetches fell from three to one; measured warm setup
  savings were small, and no general analysis speedup is claimed.
- Added elapsed analysis feedback and best-effort screen-awake handling while
  automatic analysis is active, with release on completion or backgrounding.
- Added a Capacitor iPhone project with bundled analysis assets, official App,
  Filesystem and Share plugins, privacy metadata, and portable setup/check commands.
- Added a phone workflow with larger touch controls, safe-area spacing, recording
  guidance, and quick navigation between analysis, review, and saved attempts.
- Moved the saved library to IndexedDB on the web and private filesystem snapshots
  on iOS. Existing localStorage records are retained during migration; failed
  loads or writes are surfaced without claiming the library was saved.
- Added native Share / Save to Files exports and explicit cancelled-export handling.
- Cancelled automatic analysis and cancellable frame-review passes when the native app becomes inactive, and disabled
  hosted coaching in the native shell until its backend is configured separately.
- Fixed model/WASM URLs for Capacitor's custom scheme and patched Vitest to 4.1.11.
- Added the [iPhone handoff](docs/ios-beta.md), [beta study plan](docs/beta-validation.md),
  and empty reviewer worksheet. These are preparation, not newly measured accuracy.

The bundle ID and native icon/launch artwork remain placeholders. Xcode compilation,
signing, permission prompts, and real-device performance have not been verified on
Windows. Three moderate development-only Capacitor CLI dependency advisories remain
documented in the handoff; production dependencies pass the setup-time npm audit.

## 0.29.0 — 2026-09-08

- Added a local evidence-review panel with accepted timing, frame-reviewed
  Hold 10 phase gates, optional comparable baseline, and source-video links.
- Added optional NVIDIA NIM prioritization of approved evidence IDs. Model-written
  measurements, technique causes, and training prescriptions are never displayed.
- Hosted review requires explicit consent, server-only credentials, a private
  workspace access code, durable Redis records and an atomic daily request limit.
  Repeated requests reuse the saved reservation; archived reviews omit video links.
- Added policy, provider-adapter, persistence-boundary and responsive-browser tests.

Hosted AI is disabled until configured. Live NIM/Redis operation is not yet
verified. This does not improve detector accuracy or establish coaching validity.
See [setup, privacy and limits](docs/coaching.md).

## 0.28.13 — 2026-09-08

- Hold 10 review now shows a bounded, scrollable source-frame strip covering
  both available estimates and an additional 0.6-second visual lead-in. A
  disputed earlier estimate no longer disappears behind the retained cursor.
- Kept the crop centered on the estimated hold and hid hand rings on
  inconclusive/height-only results. Thumbnail navigation does not accept a split.
- Corrected the wall chart to equal horizontal/vertical metre scales. Speed
  charts show unavailable intervals and continuous-trace coverage explicitly,
  and do not connect invalid/unselected samples or fill gaps with guessed values.

These are review and presentation fixes. Pose coordinates, calculated speeds,
contact acceptance thresholds, and accepted Start/Finish timing are unchanged.

## 0.28.12 — 2026-09-06

- Added a bounded native-decoder readiness check after video seeks. A delayed
  decoder must not supply an old frame for calibration at a new cursor.
- Preserved small variable-frame-rate boundary gaps for the native walker to
  resolve, without counting a repeated frame as fresh timing evidence.
- Enabled CI on `codex/` preview branches so cross-platform changes can be
  verified before moving production. Encoded-fixture failures now include
  calibration and source-sample diagnostics.

## 0.28.11 — 2026-09-06

- Replaced rounded seek grids with bounded native-frame traversal for short
  calibrated Start refinement and dense Finish refinement. Duplicate frames no
  longer count as independent observations; source duration drives the next
  seek when available.
- Added elapsed blue-state support for high-frame-rate Start refinement and
  prevented an early glitch from borrowing a later blue confirmation after a
  return to green.
- Made camera-cut failures apply across nearby cues in the same fused event.
  Another colored patch can no longer bypass a failed full-frame scene check.
- Added a consistency check for three or more native-refined visual Start
  cues: an isolated blue-confirmation outlier cannot shift the accepted clock
  or re-enter Finish lane selection. Exact protocol audio retains priority.
- Preserved source/cursor timing metadata and propagated observation intervals
  when every clock-defining visual cue has native timing. Audio-defined clocks
  do not inherit a light's precision.
- Added encoded 10/30/60 fps video tests, including low-fps glitches and a brief
  first Finish flash. CI now runs those tests in Chrome using generated media;
  private recordings are not needed or uploaded.

Native frame timestamps describe the observed pixels, not the physical timing
system's latency or a measured accuracy guarantee. Missing native metadata has
an explicit cursor fallback; a native scan that loses timing or exceeds its
budget cannot be silently treated as verified.

## 0.28.10 — 2026-09-06

- Added automatic upper-target localization when the ordinary Finish checks
  remain unresolved. It follows the selected lane through perspective shifts
  and looks for a persistent compact green/blue target.
- Added a bounded first-approach review strip, with source-frame close-ups.
  The strip includes the whole approach instead of centering only on a later
  strongest change or highest belay position.
- Kept automatic target suggestions separate from user-marked pad areas,
  accepted timing, saved labels, and exports. Private preview frames remain
  transient. Saving the current session keeps its on-screen review strip;
  changing the video, Start, or loading a session clears it.

This reduces setup for reviewing some angled recordings; it does not establish
automatic pad contact. In the inspected footage, the reaching hand can be
occluded at the target. Hand-proximity research remains diagnostic only, and
Start/Finish acceptance thresholds are unchanged.

## 0.28.9 — 2026-09-06

- Added a bounded higher-detail light search for uncertain Starts. It uses more
  source pixels and preserves existing confidence and launch thresholds.
- Prevented weak reflections from pulling a stronger start-evidence group away
  from its visual cue.
- Added a chromaticity check to the recovery pass so neutral darkening does not
  backdate a later blue transition.
- Excluded weak Finish fallbacks in a recovered pass when stronger visual lane evidence is present.
  A reproduced late reflection-based false Finish is now a rejection test.
- Replaced the promotional README banner with a concise project overview,
  measurement limits, and links to the technical reference. Added contributor
  guidance and issue/pull-request templates.

Recovered Starts do not guarantee an automatic Finish. Low-frame-rate and
ambiguous recordings can still require review. These changes improve observed
availability on specific recordings; they do not establish general accuracy.

## 0.28.8 — 2026-09-05

- Separated protocol-shaped audio search hints from confidence in the start
  clock. Stronger preparation-beep checks no longer change the visual search
  window solely by demoting audio confidence.
- Retained per-patch lane evidence and calibration through the Start-to-Finish
  handoff, with diagnostics in the current analysis export.
- Made Finish retries respect an explicitly chosen body lane.
- Added cancellation and video-replacement tests for lane-evidence cleanup.

Two compressed copies moved to Start review under the stronger audio rule.
Accepted timing on the six original recordings stayed unchanged in that release.
