import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { appUrl, argument, cueSearchUrl, delay, privateVideo, recoveryVideo, runPhases } from "./suite.mjs";
import { readSessionLibraryJson, saveCurrentSession } from "./session-library.mjs";

// The manual finish review in a real browser: marking the pad, rescanning,
// accepting a frame, and everything that must not change along the way.
// Set CLIMBIQ_E2E_DISABLE_VIDEO_FRAME=1 to test browsers without frame timing.
const disableNative = process.env.CLIMBIQ_E2E_DISABLE_VIDEO_FRAME === "1";
const beforeLoad = disableNative ? "Object.defineProperty(window, 'VideoFrame', { value: undefined, configurable: true });" : undefined;
const recording = privateVideo("IMG_9199.MOV"), otherRecording = privateVideo("IMG_9076.MOV");
const screenshots = [];
await mkdir("test-results", { recursive: true });

const markers = "JSON.stringify([...document.querySelectorAll('#timing-markers tbody tr, #results tbody tr')].map(r => [...r.querySelectorAll('td')].slice(0,5).map(c => c.textContent)))";
const enabled = (app, name) => `${app.button(name)} && !${app.button(name)}.disabled`;
const rescanReady = app => app.until(enabled(app, "Rescan near current frame"), "finish rescan available", 30000);
const openReview = async app => {
  await app.until(enabled(app, "Review finish / mark pad"), "finish review available", 60000);
  await app.click("Review finish / mark pad");
};
const nextFrame = app => app.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
const resize = async (app, width, height) => {
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await nextFrame(app);
};
const screenshot = async (app, name) => {
  const file = path.resolve("test-results", name);
  await writeFile(file, Buffer.from((await app.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  screenshots.push(file);
};
const acceptShownFrame = async app => {
  const primary = "document.querySelector('.timestamp-review-actions .primary')";
  await app.until(`Boolean(${primary}) && !${primary}.disabled`, "accept finish available");
  await app.evaluate(`${primary}.click()`);
};
/** Arbitrary small test area: this exercises geometry and workflow, not pad labels. */
const usePadArea = async app => {
  await app.evaluate(`(() => { const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
    const values = ['45','3','60','12']; [...document.querySelectorAll('.finish-pad-coordinates input')].forEach((input,i) => {
      setter.call(input,values[i]); input.dispatchEvent(new Event('input',{bubbles:true})); }); })()`);
  await app.click("Use this pad area");
  await rescanReady(app);
};

const { passed, results } = await runPhases("finish-review", [
  { name: "automatic-target", async run(open, result) {
    // The real unresolved-Finish path. No imported Start, official total, or hand
    // label is supplied: the cue search must localize its own review area.
    const app = await open({ url: cueSearchUrl, beforeLoad });
    await app.upload(recoveryVideo);
    await app.analyze();
    const unresolved = await app.evaluate(markers);
    if (!(await app.evaluate("[...document.querySelectorAll('#timing-markers tbody tr, #results tbody tr')].find(r=>r.textContent.includes('Finish Pad'))?.textContent.includes('Not set')"))) throw new Error("Automatic target review must not accept Finish.");
    await openReview(app);
    await app.until("document.querySelectorAll('.finish-review-filmstrip img').length >= 7", "automatic approach filmstrip");
    await app.until("document.querySelector('.finish-closeup figcaption')?.textContent.includes('automatic target · unverified')", "automatic close-up provenance");
    result.reason = await app.evaluate("document.querySelector('[data-automatic-finish-review]')?.textContent");
    if (!result.reason?.includes("Approach window:")) throw new Error("Automatic approach window was not shown.");
    await app.evaluate("document.querySelector('.finish-review-filmstrip button').click()");
    if (await app.evaluate(markers) !== unresolved) throw new Error("Automatic review thumbnail changed timing.");
    const saved = JSON.parse(await saveCurrentSession(app.evaluate))[0];
    if (saved.zones.finishPad || JSON.stringify(saved).includes("data:image/")) throw new Error("Automatic target or private frames leaked into persisted user labels.");
    if (!(await app.evaluate("Boolean(document.querySelector('[data-automatic-finish-review]'))"))) throw new Error("Saving the current session cleared its automatic review strip.");
    await app.until("!document.querySelector('video').seeking && Boolean(document.querySelector('.finish-closeup img')?.naturalWidth)", "automatic thumbnail settles");
    await resize(app, 390, 844);
    await app.evaluate("document.querySelector('.finish-review-tools').scrollIntoView({block:'center',behavior:'instant'})");
    await nextFrame(app);
    if (await app.evaluate("document.documentElement.scrollWidth > innerWidth + 1")) throw new Error("Automatic filmstrip overflows on mobile.");
    await screenshot(app, "automatic-finish-review-mobile.png");
    await app.upload(recording);
    if (await app.evaluate("Boolean(document.querySelector('[data-automatic-finish-review]'))")) throw new Error("Automatic target evidence leaked to a replacement video.");
    Object.assign(result, { finishAccepted: false, preservesUserPadProvenance: true, replacementClearsAutomaticTarget: true });
  } },

  { name: "pad-review", async run(open, result) {
    const app = await open({ beforeLoad });
    await app.upload(recording);
    await app.trackLightly();
    await app.analyze();
    const before = await app.evaluate(markers);
    if (JSON.parse(before).filter(row => /Start Signal|Finish Pad/.test(row[0]) && row[1] !== "Not set").length < 2) throw new Error("The recording did not produce the accepted timing this review must leave alone.");
    await openReview(app);
    await app.until("Boolean(document.querySelector('.finish-closeup img')?.naturalWidth)", "synchronized close-up");
    await app.click("Mark finish pad");
    const tap = (x, y) => app.evaluate(`(() => { const image = document.querySelector('.finish-pad-image'); const r = image.getBoundingClientRect();
      image.dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1,clientX:r.left+${x}*r.width,clientY:r.top+${y}*r.height})); })()`);
    await tap(.45, .075);
    await app.until("document.querySelector('.finish-pad-selection [role=status]')?.textContent.includes('First corner set')", "first corner");
    await tap(.60, .30);
    await app.until("!document.querySelector('.finish-pad-corner')", "two-corner marking");
    const drawn = await app.evaluate("[...document.querySelectorAll('.finish-pad-coordinates input')].map(i => Number(i.value))");
    // MouseEvent screen coordinates may be rounded to whole CSS pixels.
    if (drawn.some((value, index) => Math.abs(value - [45, 3, 60, 12][index]) > 0.3)) throw new Error(`Upper-wall selection mapped to wrong source coordinates: ${drawn}`);
    result.zoomedMarkingCoordinates = true;

    await usePadArea(app);
    const priorCursor = await app.evaluate("document.querySelector('video').currentTime");
    await app.click("Rescan near current frame");
    await app.until("document.querySelectorAll('.finish-review-filmstrip img').length >= 3", "finish filmstrip", 40000);
    await rescanReady(app);
    if (await app.evaluate(markers) !== before) throw new Error("Rescan changed accepted timing.");
    if (Math.abs(await app.evaluate("document.querySelector('video').currentTime") - priorCursor) > 0.002) throw new Error("Rescan failed to restore the cursor.");
    if (!(await app.evaluate("[...document.querySelectorAll('.finish-review-filmstrip img')].every(img => img.complete && img.naturalWidth)"))) throw new Error("Filmstrip images did not load.");
    await app.evaluate("document.querySelector('.finish-review-filmstrip button').click()");
    await app.until("Boolean(document.querySelector('.finish-closeup img')?.naturalWidth) && !document.querySelector('video').seeking", "thumbnail navigation");
    if (await app.evaluate(markers) !== before) throw new Error("Thumbnail navigation accepted a finish.");
    result.rescanAndThumbnailKeptTiming = true;

    for (const [layout, width, height] of [["desktop", 1280, 900], ["mobile", 390, 844]]) {
      await resize(app, width, height);
      await app.evaluate(layout === "desktop" ? "document.getElementById('video-review').scrollIntoView({block:'start',behavior:'instant'})"
        : "document.querySelector('.finish-review-tools').scrollIntoView({block:'center',behavior:'instant'})");
      await nextFrame(app);
      if (await app.evaluate("document.documentElement.scrollWidth > innerWidth + 1")) throw new Error(`${layout}: finish review overflows horizontally.`);
      if (!(await app.evaluate("(() => { const b = document.querySelector('.finish-review-filmstrip button'); const img = b.querySelector('img').getBoundingClientRect(); const label = b.querySelector('span').getBoundingClientRect(); return label.top >= img.bottom - 1 && label.right <= b.getBoundingClientRect().right + 1; })()"))) throw new Error(`${layout}: filmstrip time labels must remain below images and inside their buttons.`);
      await screenshot(app, `guided-finish-${app.build.version}-${disableNative ? "fallback" : "native"}-${layout}.png`);
    }

    await app.click("Rescan near current frame");
    await app.until(`Boolean(${app.button("Cancel finish rescan")})`, "cancellation control");
    if (!(await app.evaluate("document.querySelector('.timestamp-review-actions .primary').disabled"))) throw new Error("Acceptance was enabled during a scan.");
    await app.click("Close review");
    await app.until(enabled(app, "Review finish / mark pad"), "close cancels scan");
    await delay(1000);
    if (await app.evaluate("Boolean(document.querySelector('[data-finish-review-tools]'))") || await app.evaluate(markers) !== before) throw new Error("Closed scan published stale results or altered markers.");
    result.closeCancelsWithoutStaleResults = true;

    const saved = JSON.parse(await saveCurrentSession(app.evaluate))[0];
    if (saved.zones.finishPad?.x1 !== 0.45 || saved.zones.finishPad?.y2 !== 0.12) throw new Error("Pad area was not saved separately.");
    await app.evaluate("window.__finishReviewReload = true");
    await app.send("Page.reload");
    await app.until("!window.__finishReviewReload && Boolean(document.querySelector('input[accept=\"video/*\"]')) && document.querySelector('[data-session-storage-state]')?.dataset.sessionStorageState === 'ready'", "reload");
    await app.upload(recording);
    await app.until("Boolean(document.querySelector('.session-load-row select:not(:disabled)'))", "saved attempts loaded");
    await app.evaluate(`(() => { const s = document.querySelector('.session-load-row select'); s.value = ${JSON.stringify(saved.id)}; s.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    await app.until("Boolean(document.querySelector('[data-video-attachment-choice]'))", "saved recording confirmation");
    await app.click("Attach to this attempt");
    await openReview(app);
    await rescanReady(app);
    result.padAreaSurvivesReload = true;

    await app.evaluate(`(() => { const create = URL.createObjectURL; URL.createObjectURL = function(blob) {
      if (blob.type === 'application/json') window.__finishDataset = blob.text(); return create.call(this, blob); }; })()`);
    await app.click("Download data");
    const exported = await app.evaluate("(async () => JSON.parse(await window.__finishDataset))()");
    if (exported.zones.finishPadZone?.x1 !== 0.45 || exported.zones.finishPadZone?.y2 !== 0.12) throw new Error("Dataset export lost the separate pad area.");
    result.datasetPadAreaPreserved = true;
    await app.evaluate(`(() => { const input = document.querySelector('input[accept="application/json,.json"]'); const files = new DataTransfer();
      files.items.add(new File([${JSON.stringify(JSON.stringify(exported))}], 'finish-review.json', {type:'application/json'}));
      input.files = files.files; input.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    await app.until(`!document.querySelector('[data-finish-review-tools]') && ${enabled(app, "Review finish / mark pad")}`, "dataset import");
    await openReview(app);
    await rescanReady(app);
    result.datasetPadAreaImported = true;
    await acceptShownFrame(app);
    const reviewed = JSON.parse(await saveCurrentSession(app.evaluate))[0].timestamps.find(m => m.id === "finishPad");
    if (reviewed.acceptanceMode !== "frame-review" || !reviewed.note.includes("user-marked finish-pad area")) throw new Error("Manual acceptance lost pad-review provenance.");
    result.explicitAcceptanceProvenance = true;
  } },

  { name: "other-lane", async run(open, result) {
    // A deliberately unrelated manual body region must not reuse the old lane
    // light. This is a negative routing test, not an athlete-location label. The
    // cue search is used because it learns the light's colours, which is what a
    // careless retry would reuse.
    const app = await open({ url: cueSearchUrl, beforeLoad });
    await app.upload(recording);
    await app.selectScope("timing-only");
    await app.analyze();
    await openReview(app);
    await app.until("Boolean(document.querySelector('.finish-closeup img')?.naturalWidth)", "synchronized close-up");
    await app.click("Mark finish pad");
    await app.until("document.querySelectorAll('.finish-pad-coordinates input').length === 4", "pad coordinates");
    await usePadArea(app);
    await acceptShownFrame(app);
    await saveCurrentSession(app.evaluate);
    await resize(app, 1280, 900);
    await app.evaluate("document.querySelector('#review-tools').open = true; document.querySelector('#zones details').open = true");
    await app.click("Capture Current Frame for Zone Setup");
    await app.until("Boolean(document.querySelector('.zone-frame')?.naturalWidth)", "manual lane frame");
    await app.evaluate("(() => { const s = document.querySelector('#zones select'); s.value = 'startBody'; s.dispatchEvent(new Event('change', {bubbles:true})); document.querySelector('.zone-overlay').scrollIntoView({block:'center',behavior:'instant'}); })()");
    const light = JSON.parse(await readSessionLibraryJson(app.evaluate))[0].zones.startLight;
    if (!light) throw new Error("Missing original light for lane exclusion test.");
    const region = await app.evaluate(`(() => { const x = ${(light.x1 + light.x2) / 2 > .5 ? .02 : .9};
      const r = document.querySelector('.zone-overlay').getBoundingClientRect();
      return {x1:r.left+x*r.width,x2:r.left+(x+.06)*r.width,y1:r.top+.6*r.height,y2:r.top+.85*r.height}; })()`);
    await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: region.x1, y: region.y1, button: "left", clickCount: 1 });
    await nextFrame(app);
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: region.x2, y: region.y2, button: "left", buttons: 1 });
    await nextFrame(app);
    await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: region.x2, y: region.y2, button: "left", clickCount: 1 });
    const body = JSON.parse(await saveCurrentSession(app.evaluate))[0].zones.startBody;
    if (!body || body.label.startsWith("Automatic lane") || body.x2 - body.x1 > .08) throw new Error("Manual lane test failed to replace the body region.");
    // Another climber shares the Start but nothing else, so the old Finish goes too.
    const before = await app.evaluate(markers);
    const row = name => JSON.parse(before).find(cells => cells[0] === name)?.[1];
    if (row("Start Signal") === "Not set" || row("Finish Pad") !== "Not set") throw new Error(`Changing the climber must keep Start and clear Finish: ${before}`);
    await app.click("Find finish automatically");
    result.refusal = await app.until("document.querySelector('#review-tools').textContent.match(/Automatic Finish needs a new lane check[^.]*\\./)?.[0]", "excluded lane refusal");
    await delay(1000);
    if (await app.evaluate(markers) !== before) throw new Error("The excluded lane's light still set a time.");
    if (await app.evaluate("Boolean(document.querySelector('[data-finish-evidence]'))")) throw new Error("The excluded lane's light was offered as finish evidence.");
    result.manualBodyLaneExcludesStaleLight = true;

    if (!JSON.parse(await readSessionLibraryJson(app.evaluate))[0].zones.finishPad) throw new Error("No pad area was set to leak.");
    await app.upload(otherRecording);
    if (await app.evaluate("Boolean(document.querySelector('[data-finish-review-tools]'))")) throw new Error("Old finish review leaked to a replacement video.");
    if (JSON.parse(await saveCurrentSession(app.evaluate))[0].zones.finishPad) throw new Error("Pad area leaked to a different video.");
    result.replacementClearsPadArea = true;
  } },
]);
await writeFile(path.resolve(argument("report", "test-results/finish-review.json")),
  JSON.stringify({ appUrl, isGroundTruthLabel: false, disableNative, passed, screenshots, phases: results }, null, 2) + "\n");
