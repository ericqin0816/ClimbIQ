import { describe, expect, it } from "vitest";
import type { SavedAnalysisSession, TimestampMarker } from "../types";
import { DEFAULT_ANALYSIS_SESSION_SETTINGS } from "./analysisSettings";
import { createPracticeSession } from "./practiceRecordings";
import { buildSavedAttemptRows, buildTrainingLog, searchSavedAttempts } from "./savedAttemptSearch";

function session(id: string, overrides: Partial<SavedAnalysisSession> = {}): SavedAnalysisSession {
  const marker = (markerId: TimestampMarker["id"], rawTime: number): TimestampMarker => ({ id: markerId, label: markerId,
    rawTime, climbTime: rawTime - 1, source: "Manual", confidence: "High", detectedRawTime: null, offsetApplied: 0,
    acceptanceMode: "frame-review" });
  return { id, version: 1, name: `Attempt ${id}`, climberName: "", date: "2026-09-22", location: "", attemptType: "Training", notes: "",
    createdAt: "2026-09-22T00:00:00Z", updatedAt: "2026-09-22T00:00:00Z", videoMetadata: null,
    zones: {}, startLightCalibration: {}, settings: { ...DEFAULT_ANALYSIS_SESSION_SETTINGS },
    timestamps: [marker("startSignal", 1), marker("finishPad", 7)], ...overrides };
}

describe("saved attempt access", () => {
  it("matches multiple search terms across athlete, location and notes without accents or case", () => {
    const rows = buildSavedAttemptRows([session("a", { climberName: "José", location: "North Gym", notes: "Practice on right lane" }), session("b")]);
    expect(searchSavedAttempts(rows, "JOSE right NORTH", "all", "updated").map(row => row.session.id)).toEqual(["a"]);
    expect(searchSavedAttempts(rows, "jose missing", "all", "updated")).toEqual([]);
  });
  it("treats punctuation as literal search text", () => {
    const rows = buildSavedAttemptRows([session("a", { name: "Attempt [1]" }), session("b", { name: "Attempt 11" })]);
    expect(searchSavedAttempts(rows, "[1]", "all", "updated").map(row => row.session.id)).toEqual(["a"]);
  });
  it("does not present missing or out-of-order endpoints as usable timing", () => {
    const valid = session("a");
    const reversed = session("b", { timestamps: valid.timestamps.map(marker => ({ ...marker, rawTime: marker.id === "finishPad" ? 0.5 : marker.rawTime })) });
    const rows = buildSavedAttemptRows([valid, reversed, session("c", { timestamps: [] })]);
    expect(searchSavedAttempts(rows, "", "timed", "updated").map(row => row.session.id)).toEqual(["a"]);
    expect(rows.find(row => row.session.id === "b")?.totalSeconds).toBeNull();
    expect(searchSavedAttempts(rows, "", "review", "updated")).toHaveLength(2);
  });
  it("retains low-confidence timing for inspection while marking it for review", () => {
    const value = session("a"); value.timestamps[1].confidence = "Low";
    const [row] = buildSavedAttemptRows([value]);
    expect(row.totalSeconds).toBe(6); expect(row.needsReview).toBe(true);
  });
  it("uses recording date independently of save date and does not mutate input", () => {
    const rows = buildSavedAttemptRows([
      session("a", { date: "2026-09-01", updatedAt: "2026-09-22T12:00:00Z" }),
      session("b", { date: "2026-09-20", updatedAt: "2026-09-21T12:00:00Z" }),
    ]);
    expect(searchSavedAttempts(rows, "", "all", "updated").map(row => row.session.id)).toEqual(["a", "b"]);
    expect(searchSavedAttempts(rows, "", "all", "recorded").map(row => row.session.id)).toEqual(["b", "a"]);
    expect(rows.map(row => row.session.id)).toEqual(["a", "b"]);
  });
  it("sorts invalid imported dates after valid dates with deterministic ties", () => {
    const rows = buildSavedAttemptRows([session("b", { date: "invalid" }), session("a"), session("c", { date: "" })]);
    expect(searchSavedAttempts(rows, "  ", "all", "recorded").map(row => row.session.id)).toEqual(["a", "b", "c"]);
  });
});

describe("training log", () => {
  const timed = (id: string, date: string, seconds: number, overrides: Partial<SavedAnalysisSession> = {}) => {
    const value = session(id, { date, createdAt: `${date}T00:00:00Z`, updatedAt: `${date}T00:00:00Z`, ...overrides });
    value.timestamps[1].rawTime = 1 + seconds;
    return value;
  };
  const log = (sessions: SavedAnalysisSession[], climber?: string) => buildTrainingLog(buildSavedAttemptRows(sessions), climber);

  it("orders climbs by recording date and finds the best and latest", () => {
    const result = log([timed("c", "2026-09-20", 7.2), timed("a", "2026-09-01", 8), timed("b", "2026-09-10", 6.9)]);
    expect(result.entries.map(entry => entry.row.session.id)).toEqual(["a", "b", "c"]);
    expect(result.best?.row.session.id).toBe("b");
    expect(result.latest?.row.session.id).toBe("c");
    expect(result.verdict).toMatchObject({ kind: "slower", against: { row: { session: { id: "b" } } } });
    expect(result.verdict!.gapSeconds).toBeCloseTo(.3, 6);
  });
  it("does not call a change smaller than the timing can resolve", () => {
    expect(log([timed("a", "2026-09-01", 7), timed("b", "2026-09-02", 6.95)]).verdict?.kind).toBe("level");
    expect(log([timed("a", "2026-09-01", 7), timed("b", "2026-09-02", 6.8)]).verdict?.kind).toBe("faster");
    const coarse = timed("b", "2026-09-02", 6.8);
    coarse.timestamps[1].observationIntervalSeconds = .2;
    expect(log([timed("a", "2026-09-01", 7), coarse]).verdict).toMatchObject({ kind: "level", floorSeconds: .4 });
  });
  it("keeps times that need review in the log but never as a best or latest", () => {
    const weak = timed("b", "2026-09-02", 5); weak.timestamps[1].confidence = "Low";
    const result = log([timed("a", "2026-09-01", 7), weak, session("c", { date: "2026-09-03", timestamps: [] })]);
    expect(result.entries).toHaveLength(3);
    expect(result.best?.row.session.id).toBe("a");
    expect(result.latest?.row.session.id).toBe("a");
    expect(result.verdict).toBeUndefined();
  });
  it("counts an edited copy once, using its newest save", () => {
    const original = timed("a", "2026-09-01", 7, { attemptLineageId: "run" });
    const copy = timed("a2", "2026-09-01", 6.5, { attemptLineageId: "run", updatedAt: "2026-09-05T00:00:00Z" });
    const result = log([original, copy]);
    expect(result.entries.map(entry => entry.row.session.id)).toEqual(["a2"]);
    expect(result.verdict).toBeUndefined();
  });
  it("keeps climbers apart and leaves bundled practice runs out of a personal log", () => {
    const sessions = [timed("a", "2026-09-01", 7, { climberName: "Ana" }), timed("b", "2026-09-02", 6.5, { climberName: "ana " }),
      timed("c", "2026-09-03", 5.5, { climberName: "Ben" }), createPracticeSession("a")];
    expect(log(sessions).climbers).toEqual([{ name: "Ana", attempts: 2 }, { name: "Ben", attempts: 1 }]);
    expect(log(sessions).best?.row.session.id).toBe("b");
    expect(log(sessions, "Ben").best?.row.session.id).toBe("c");
    expect(log(sessions, "Someone removed").climber).toBe("Ana");
    expect(log(sessions).practiceOnly).toBe(false);
    expect(log([createPracticeSession("a"), createPracticeSession("b")])).toMatchObject({ practiceOnly: true, entries: { length: 2 } });
  });
  it("is empty without attempts", () => {
    expect(log([])).toMatchObject({ climbers: [], entries: [], practiceOnly: false });
  });
});
