# ClimbIQ

Video analysis for speed climbing, running in your browser.

[Open the app](https://climbiq-detection-lab.vercel.app) · [How it works](docs/analysis-reference.md) · [Evaluation](REAL_VIDEO_BENCHMARK.md)

[![CI](https://github.com/ericqin0816/ClimbIQ/actions/workflows/ci.yml/badge.svg)](https://github.com/ericqin0816/ClimbIQ/actions/workflows/ci.yml)

Compare two attempts and see which section changed. Check timing against the
recording, save the attempt, then compare totals and reviewed phases. Attach the
original recordings for synchronized section replay, or try the included CC0
synthetic practice recordings to learn the workflow.

The video stays on your device. ClimbIQ has no video-upload backend or account
requirement. It is an experimental analysis tool, not a replacement for a race
timing system.

The optional [coaching review](docs/coaching.md) starts with an on-device evidence
summary. NVIDIA NIM can prioritize approved review points when a private server
workspace is configured. That opt-in sends numeric evidence, never the video;
hosted AI is disabled by default.

## iPhone beta source

The repository includes an experimental iPhone app using Capacitor, with the
analysis assets bundled locally, native saved-attempt storage, and the iOS share
sheet. Source and web verification do not establish native readiness. Follow
the [Mac/Xcode and TestFlight handoff](docs/ios-beta.md).
Native signing and real-iPhone testing are still required. The
[beta evaluation plan](docs/beta-validation.md) includes an empty label worksheet
and proposed readiness gates; it contains no new accuracy measurements.

## Try a recording

For a short walkthrough, choose **Open practice A**, inspect its reference timing,
review Hold 10, and save it. Repeat with practice B, then compare and replay the
saved sections. These geometric animations have authored reference transitions;
they are not real-climber recordings or independent accuracy labels.

1. Open the app and choose a local MOV or MP4 that your browser can decode.
2. Use one unedited attempt with a fixed camera and the complete lane visible.
3. Keep **Full analysis** for timing and motion, or choose **Start & finish only**
   when you just need the timing. Both use the same Start/Finish acceptance checks.
   Review uncertain markers in the video; you can run full analysis later.
4. Save the attempt or export its data. Saved attempts stay on that device;
   export the library to keep a backup or move them to another device.

The default start search covers the first 12 seconds. For a longer recording,
set the race's time window in **Review & advanced tools**.

If cues point to different climbers, automatic Finish pauses. Choose **Select
climber** to open a frame at the accepted Start. Draw a **Start Body Zone** around
your climber, or enter its four edges with the keyboard, then rerun analysis.
You can also review that climber's Finish manually and save the completed timing.
Changing the climber selection clears movement, Hold 10, Finish, and tracking; the shared
Start clock stays. Reopened automatic light regions need a fresh analysis before
they can generate a new automatic Finish.

Use **Saved** to search by name, climber, gym, date, or notes and reopen measurements
without the video. Keep original recordings separately for frame review. When an
app cannot establish that a selected file belongs to an open attempt, choose
**Attach to this attempt** only for the original recording, or start a new attempt.
Matching filenames alone do not establish that they are the same climb.

Personal comparison recordings require an explicit association on each side.
For the included practice pair, **Prepare practice replay** verifies and attaches
both bundled synthetic recordings together. Replay remains a separate action.
Playback uses equal elapsed time from each section's entry and stops each attempt
at its own endpoint. Recent history groups annotation copies by attempt identity;
correcting a marker cannot turn one climb into two performances.

## What it measures

| Result | Evidence and limits |
| --- | --- |
| Start and finish | The lane's own floor light, read from every frame of the video. Without one, the start comes from the start beeps or horn plus a visible launch, and you set the finish yourself. Failing that, countdown audio and light changes checked against athlete motion. Weak evidence stays available for review. |
| First movement | Pixel motion near the selected climber. This is not an electronic reaction-time measurement. |
| Start → Hold 10 → Finish | Contact-defined phases, shown after the Hold 10 frame has been reviewed and accepted. A halfway height crossing is a separate estimate. |
| Replay | The tracked body placed on a drawn wall, with a saved climb as a ghost if you choose one. Its distance off the wall is a fixed guess, not a measurement. |
| Motion and wall sections | MediaPipe pose tracking projected onto a calibrated wall plane. Camera movement, occlusion, and uncertain geometry can make these results unavailable. |

You can inspect and correct individual markers. Exports retain their evidence
source and distinguish automatic results, manual entries, and frame reviews.

## Inside the analyzer

Timing and pose tracking are separate. Missing a wrist landmark cannot silently
move an accepted start or finish. A lane clock reads every frame and fits the
whole climb at once: the floor light changes at the start signal, holds while the
climber is on the wall, and changes back when they hit the pad. If a video shows
more than one climb, ClimbIQ asks which one is yours. If it shows no clear lane
light, an older search combines light changes with audio cues and checks that the
selected athlete launches after the proposed start. Pose analysis runs within the
accepted climb interval.

Running the analysis again keeps any time you set or checked yourself.

The implementation uses React, TypeScript, and Vite; Canvas and Web Audio handle
local media; MediaPipe Pose Landmarker runs on-device through WebAssembly. The
repository includes deterministic detector tests and real-browser video replay
tools.

## Validation

The test set includes six private phone recordings and eight public broadcast
crops. Controlled copies test compression, resizing, exposure, frame rate,
missing audio, and trimming. The copies are stress tests of the same recordings,
not additional independent climbs. Broadcasts test rejection of misleading
cues; they are not evidence that the app times edited race footage accurately.

The lane clock was checked against eight phone recordings of real climbs. Three
have an official total; for the other five, the total was read by eye from the
wall's timer display in the video.

| Recording | Known total | Source | ClimbIQ |
| --- | ---: | --- | ---: |
| 12.24 | 12.24 s | Official | 12.241 s |
| 12.42 | 12.42 s | Official | 12.449 s |
| 12.96 | 12.96 s | Official | 12.965 s |
| IMG_8903 | 11.53 s | Wall timer | 11.538 s |
| IMG_9075 | 11.31 s | Wall timer | 11.304 s |
| IMG_9076 | 11.31 s | Wall timer | 11.337 s |
| IMG_9077 | 10.96 s | Wall timer | 10.968 s |
| IMG_9199 | 10.41 s | Wall timer | 10.403 s |

Every total is within 0.03 s, about one frame at 30 fps. All eight were filmed on
one wall and were used while building the lane clock, so this shows it works
there, not how it does at another gym. `npm run benchmark:lane-clock` repeats the
comparison if you have the recordings, which are private and not in this
repository.

Without a lane light, ClimbIQ listens for the start beeps or horn, checks that a
climber leaves the ground, and then looks for a stopped clock on the wall. It asks
you to confirm the time it read. On public videos with a stated or visible time:

| Sealed test, scored once | New gyms | Races it knew from other footage |
| --- | ---: | ---: |
| Right time offered | 8 of 18 | 4 of 4 |

"Sealed" means the clips came from YouTube channels that gave the reader nothing to
learn from, and their clocks were read by eye before any version saw them. The
version before scored exactly the same, so at a new gym expect it to miss a
clock about as often as it finds one. An earlier sealed test of 54 clips gave 37. Many of the misses are
clocks only 10 to 15 pixels tall, washed out by light, or in view for under a second.
On 152 other clips without a stopped clock it made 28 offers. In a later look at
similar offers, nearly all were real digits that were no wall clock, such as a news
ticker or a date stamp. The app always asks you to confirm. Labels were read from
frames by an AI agent. The last seconds of a clip get a closer look since that test,
which has not been scored on fresh clips.
`npm run benchmark:wall-clock` repeats the comparison if you
have the recordings. The digit reader is a small network trained on
[drawn and real clocks](scripts/clock-reader/README.md), and it runs on your device.

General timing accuracy has not been established. The next evaluation needs
independently reviewed start, Hold 10, and finish labels across more cameras and
gyms. [Read the benchmark methodology and known limitations](REAL_VIDEO_BENCHMARK.md).
The [independent study workflow](docs/independent-study.md) now includes a private
manifest, a blinded label worksheet, and reporting for endpoint error, false
acceptances, automatic coverage, correction time, and voluntary return. The
study still needs real participants and independent labels.

The [three practical video reviews](docs/practical-video-review-2026-10-22.md)
separately report new online-video workflows, automatic coverage, manual recovery,
and actual comparison playback. They include failed and unsupported cases; their
workflow scores are not timing-accuracy estimates.

The [latest ten detection rounds](docs/detection-refinement-cycles-2026-10-23.md)
record Start verification changes, ambiguous-lane rejection, source-bound athlete
selection, and actual keyboard recovery. Six existing phone recordings remain
development data; two fresh public clips from one event group returned **0/4**
automatic endpoints. Independent timing accuracy remains unavailable.

## Run locally

Use Node.js 22, matching [.nvmrc](.nvmrc).

```bash
git clone https://github.com/ericqin0816/ClimbIQ.git
cd ClimbIQ
npm ci
npm run dev
```

```bash
npm run check       # Typecheck, unit tests, production build
npm run test:workflow # Build, then test import/review/save/compare in browsers
```

Install the test browsers once with `npx playwright install chromium webkit`.
Production workflow CI runs Chromium on Linux and WebKit on macOS. The Windows
Playwright WebKit build in the implementation environment rejects video media;
local WebKit checks cover saved JSON workflows, while macOS CI runs the media
workflows. Phone viewport emulation is not actual iPhone testing.

Real-video tests need a running dev server, Chrome, and local recordings.
Private videos are deliberately excluded from Git. See the
[testing instructions](CONTRIBUTING.md#testing-with-recordings) for setup.

## Documentation

- [Changelog](CHANGELOG.md): release changes and remaining limitations.
- [October 22 iteration evidence](docs/iteration-2026-10-22.md): implementation, verification, agent ratings, and field work still required.
- [Three subsequent review rounds](docs/review-cycles-2026-10-22.md): fixed scoring rubrics, findings, fixes, and verification.
- [Ten detection refinement rounds](docs/detection-refinement-cycles-2026-10-23.md): per-round scores, real-video outcomes, rejected experiments, and remaining evidence gaps.
- [Analysis reference](docs/analysis-reference.md): detector behavior, calibration, review tools, saved sessions, and exports.
- [Benchmark methodology](REAL_VIDEO_BENCHMARK.md): regression observations, label provenance, and known failures.
- [Demo guide](COLLEGE_DEMO.md): a short walkthrough with results and limitations to discuss.
- [Contributing](CONTRIBUTING.md): development setup, reproducible bug reports, and test expectations.
