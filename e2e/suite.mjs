/**
 * Shared pieces for the real-video suites: independent phases, each in its own
 * Chrome and profile, a few at a time.
 *
 *   --only=name,name   run some phases
 *   --jobs=N           phases at once (default 4, most 4)
 */
import path from "node:path";
import { createProtocolClient } from "./cdp-client.mjs";
import { startTestBrowser } from "./test-browser.mjs";

export const argument = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
export const appUrl = process.env.CLIMBIQ_E2E_URL ?? "http://127.0.0.1:5173/";
export const videoDirectory = path.resolve(process.env.CLIMBIQ_VIDEO_DIR ?? ".private-media/private-videos");
export const recoveryVideo = path.resolve(process.env.CLIMBIQ_RECOVERY_VIDEO ?? ".private-media/robustness/IMG_9076--control-720.mp4");
export const privateVideo = name => path.resolve(videoDirectory, name);
export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/** The address that forces the search for separate start and finish cues, which walls without a lane light still use. */
export const cueSearchUrl = (() => { const url = new URL(appUrl); url.searchParams.set("timing", "cues"); return url.href; })();

/** Opens the app in its own browser. Everything it returns belongs to one phase. */
export async function openApp({ label, url = appUrl, beforeLoad, clearCache = false }) {
  const browser = await startTestBrowser({ label, args: ["--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"] });
  let socket, send;
  try {
    const response = await fetch(`http://127.0.0.1:${browser.port}/json/new?about%3Ablank`, { method: "PUT" });
    if (!response.ok) throw new Error("Could not open the test page.");
    const target = await response.json();
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
    ({ send } = createProtocolClient(socket));
    const exceptions = [], requests = [], workers = [];
    socket.addEventListener("message", event => {
      let message; try { message = JSON.parse(event.data); } catch { return; }
      if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
      if (message.method === "Network.requestWillBeSent") requests.push(message.params.request.url);
      if (message.method === "Target.targetCreated" && message.params.targetInfo.type === "worker") workers.push(message.params.targetInfo.url);
    });
    await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
    await send("Target.setDiscoverTargets", { discover: true });
    if (clearCache) await send("Network.clearBrowserCache");
    if (beforeLoad) await send("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoad });

    const evaluate = async expression => {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    };
    const statusText = "document.querySelector('.quick-analysis-box .status-message')?.textContent ?? ''";
    const until = async (expression, what, timeout = 20000) => {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) { const value = await evaluate(expression); if (value) return value; await delay(60); }
      throw new Error(`Timed out: ${what}. App status: ${await evaluate(statusText)}`);
    };
    const button = name => `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(name)})`;
    const click = name => evaluate(`(() => { const b = ${button(name)}; if (!b || b.disabled) throw new Error('Unavailable control: ' + ${JSON.stringify(name)}); b.click(); })()`);
    const setFile = async (selector, file) => {
      const input = await send("Runtime.evaluate", { expression: `document.querySelector(${JSON.stringify(selector)})` });
      if (!input.result.objectId) throw new Error(`Missing file input ${selector}.`);
      await send("DOM.setFileInputFiles", { files: [file], objectId: input.result.objectId });
    };
    const chooseVideo = file => setFile(".upload-dropzone input[type=file]", file);
    const videoReady = file => `document.querySelector('.upload-copy strong')?.textContent.trim() === ${JSON.stringify(path.basename(file))}
      && document.querySelector('.video-meta-line')?.textContent.includes('Ready') && Boolean(document.querySelector('#upload .analyze-button:not(:disabled)'))`;
    const upload = async file => { await chooseVideo(file); await until(videoReady(file), `${path.basename(file)} ready to analyze`, 25000); };
    const selectScope = async scope => {
      await evaluate(`(() => { const select = document.querySelector('select[aria-label="Analysis scope"]');
        if (!select || select.disabled) throw new Error('Analysis scope is not available.');
        select.value = ${JSON.stringify(scope)}; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await until(`document.querySelector('select[aria-label="Analysis scope"]')?.value === ${JSON.stringify(scope)}`, `${scope} selected`, 3000);
    };
    /** 5 per second is a complete tracking run in half the time, for phases about what happens around it. */
    const trackLightly = async () => {
      const select = "[...document.querySelectorAll('#center-of-mass label')].find(label => label.textContent.trim().startsWith('Sample rate'))?.querySelector('select')";
      await until(`Boolean(${select}) && !${select}.disabled`, "sample rate setting");
      await evaluate(`(() => { const select = ${select}; select.value = '5'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await until(`${select}?.value === '5'`, "sample rate chosen", 3000);
    };
    const running = "document.querySelector('[data-analysis-running]')?.dataset.analysisRunning === 'true'";
    const idle = "document.querySelector('[data-analysis-running]')?.dataset.analysisRunning === 'false' && Boolean(document.querySelector('#upload .analyze-button:not(:disabled)'))";
    // Watched in the page: a rerun that keeps both of the user's times can be over between two polls.
    const startAnalysis = async () => {
      await evaluate(`(() => { window.__analysisStarted = false; const observer = new MutationObserver(() => {
        if (${running}) { window.__analysisStarted = true; observer.disconnect(); } });
        observer.observe(document.querySelector('[data-analysis-running]'), { attributes: true, attributeFilter: ['data-analysis-running'] });
        document.querySelector('#upload .analyze-button').click(); })()`);
      await until("window.__analysisStarted", "analysis starts", 5000);
    };
    const analyze = async (timeout = 180000) => { await startAnalysis(); await until(idle, "analysis finishes", timeout); return evaluate(statusText); };
    /** The full dataset the export button would copy. */
    const dataset = () => evaluate(`(() => {
      const original = navigator.clipboard.writeText; let captured;
      Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async text => { captured = text; } });
      try {
        const button = ${button("Copy JSON")};
        if (!button || button.disabled) throw new Error('Dataset export is unavailable.');
        for (let parent = button.parentElement; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS') parent.open = true;
        button.click(); return JSON.parse(captured);
      } finally { Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: original }); }
    })()`);
    await send("Page.navigate", { url });
    await until("Boolean(document.querySelector('.upload-dropzone input[type=file]')) && document.querySelector('[data-session-storage-state]')?.dataset.sessionStorageState === 'ready'", "app and saved library");
    const build = await evaluate(`({ version: document.querySelector('[data-app-version]')?.dataset.appVersion,
      entryScripts: [...document.scripts].map(script => script.src).filter(Boolean) })`);
    return { browser, send, evaluate, until, delay, button, click, setFile, chooseVideo, upload, selectScope, trackLightly, startAnalysis, analyze, dataset,
      running, idle, statusText, exceptions, requests, workers, build,
      async close() { try { await browser.close(send); } finally { socket.close(); } } };
  } catch (error) {
    try { await browser.close(send); } finally { socket?.close(); }
    throw error;
  }
}

/**
 * Runs `{ name, run(open, result) }` phases. `open` starts a browser that is
 * closed when the phase ends. A phase fails if it throws or the page did.
 */
export async function runPhases(suite, phases) {
  const only = argument("only", "").split(",").filter(Boolean);
  const unknown = only.filter(name => !phases.some(phase => phase.name === name));
  if (unknown.length) throw new Error(`Unknown phase ${unknown.join(", ")}. Choose from: ${phases.map(phase => phase.name).join(", ")}.`);
  const queue = phases.filter(phase => !only.length || only.includes(phase.name)).map(phase => ({ phase, result: { name: phase.name, passed: false } }));
  const results = queue.map(item => item.result);
  const jobs = Math.max(1, Math.min(4, Number(argument("jobs", "4")) || 4));
  const started = performance.now();
  await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, async () => {
    for (let item; (item = queue.shift());) {
      const { phase, result } = item, begun = performance.now(), apps = [];
      const open = async options => {
        const app = await openApp({ label: `${suite}-${phase.name}`, ...options });
        apps.push(app);
        return app;
      };
      try {
        await phase.run(open, result);
        const exceptions = apps.flatMap(app => app.exceptions);
        if (exceptions.length) throw new Error(`Browser exceptions: ${exceptions.join(" | ")}`);
        const builds = new Set(apps.map(app => JSON.stringify(app.build)));
        if (builds.size > 1) throw new Error("The served app changed during this phase.");
        result.build = apps[0]?.build;
        result.passed = true;
      } catch (error) { result.error = error.stack ?? String(error); }
      for (const app of apps) try { await app.close(); } catch (error) { result.passed = false; result.error ??= `Browser cleanup: ${error.stack ?? error}`; }
      result.seconds = Number(((performance.now() - begun) / 1000).toFixed(1));
      console.log(`${result.passed ? "PASS" : "FAIL"} ${suite}/${phase.name} ${result.seconds}s${result.passed ? "" : `\n     ${result.error.split("\n")[0]}`}`);
    }
  }));
  if (new Set(results.filter(result => result.build).map(result => JSON.stringify(result.build))).size > 1) {
    for (const result of results) result.passed = false;
    console.log(`FAIL ${suite}: the served app changed between phases.`);
  }
  const passed = results.length > 0 && results.every(result => result.passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${suite}: ${results.filter(result => result.passed).length}/${results.length} phases in ${((performance.now() - started) / 1000).toFixed(1)}s`);
  if (!passed) process.exitCode = 1;
  return { passed, results };
}
