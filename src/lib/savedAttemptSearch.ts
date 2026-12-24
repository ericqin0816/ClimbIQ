import type { SavedAnalysisSession } from "../types";
import { summarizeAttemptTiming } from "./attemptComparison";
import { resolveAttemptLineageId } from "./attemptIdentity";
import { practiceIdForLineage } from "./practiceRecordings";
import { sanitizeTimestampSequence } from "./timestampIntegrity";
import { timingConfidence } from "./timingEvidence";

export type SavedAttemptFilter = "all" | "timed" | "review";
export type SavedAttemptSort = "updated" | "recorded";
export interface SavedAttemptRow {
  session: SavedAnalysisSession;
  totalSeconds: number | null;
  needsReview: boolean;
  searchText: string;
}

export function buildSavedAttemptRows(sessions: SavedAnalysisSession[]): SavedAttemptRow[] {
  return sessions.map(session => {
    const markers = sanitizeTimestampSequence(session.timestamps, session.videoMetadata?.duration);
    const start = markers.find(marker => marker.id === "startSignal");
    const finish = markers.find(marker => marker.id === "finishPad");
    const totalSeconds = typeof start?.rawTime === "number" && typeof finish?.rawTime === "number" && finish.rawTime > start.rawTime
      ? finish.rawTime - start.rawTime : null;
    const confidence = start && finish ? timingConfidence(start, finish) : "None";
    return {
      session,
      totalSeconds,
      needsReview: totalSeconds === null || confidence === "Low" || confidence === "None",
      searchText: normalizeSearch([session.name, session.climberName, session.location, session.date, session.attemptType, session.videoFileName, session.notes].filter(Boolean).join(" ")),
    };
  });
}

export function searchSavedAttempts(rows: SavedAttemptRow[], query: string, filter: SavedAttemptFilter, sort: SavedAttemptSort): SavedAttemptRow[] {
  const terms = normalizeSearch(query).split(/\s+/).filter(Boolean);
  return rows.filter(row => terms.every(term => row.searchText.includes(term)) &&
    (filter === "all" || (filter === "review" ? row.needsReview : !row.needsReview)))
    .sort((a, b) => {
      const primary = sort === "recorded" ? compareDates(b.session.date, a.session.date) : compareDates(b.session.updatedAt, a.session.updatedAt);
      return primary || compareDates(b.session.updatedAt, a.session.updatedAt) || a.session.name.localeCompare(b.session.name) || a.session.id.localeCompare(b.session.id);
    });
}

export interface TrainingLogEntry { row: SavedAttemptRow; lineage: string; floorSeconds: number }
export interface TrainingLog {
  /** Everyone with saved attempts, most attempts first. "" means no name was saved. */
  climbers: { name: string; attempts: number }[];
  climber: string;
  /** One entry per climb, oldest first. Edited copies of a climb never count twice. */
  entries: TrainingLogEntry[];
  best?: TrainingLogEntry;
  latest?: TrainingLogEntry;
  /** The latest timed climb against the best of the others. */
  verdict?: { kind: "faster" | "level" | "slower"; against: TrainingLogEntry; gapSeconds: number; floorSeconds: number };
  practiceOnly: boolean;
}

/** Best, latest and trend for one climber. Times that still need review never set a best. */
export function buildTrainingLog(rows: SavedAttemptRow[], climber?: string): TrainingLog {
  const personal = rows.filter(row => practiceIdForLineage(row.session.attemptLineageId ?? null) === null);
  const practiceOnly = personal.length === 0 && rows.length > 0;
  const newest = new Map<string, SavedAttemptRow>();
  for (const row of practiceOnly ? rows : personal) {
    const lineage = resolveAttemptLineageId(row.session), held = newest.get(lineage);
    if (!held || compareDates(row.session.updatedAt, held.session.updatedAt) > 0) newest.set(lineage, row);
  }
  const nameOf = (row: SavedAttemptRow) => (row.session.climberName ?? "").trim();
  const counts = new Map<string, { name: string; attempts: number }>();
  for (const row of newest.values()) {
    const key = normalizeSearch(nameOf(row)), held = counts.get(key);
    if (held) held.attempts += 1; else counts.set(key, { name: nameOf(row), attempts: 1 });
  }
  const climbers = [...counts.values()].sort((a, b) => b.attempts - a.attempts || a.name.localeCompare(b.name));
  const chosen = climbers.find(item => climber !== undefined && normalizeSearch(item.name) === normalizeSearch(climber)) ?? climbers[0];
  const entries = [...newest].filter(([, row]) => chosen && normalizeSearch(nameOf(row)) === normalizeSearch(chosen.name))
    .map(([lineage, row]) => ({ row, lineage,
      floorSeconds: summarizeAttemptTiming(row.session).metrics.find(metric => metric.id === "total")?.comparisonFloorSeconds ?? 0.1 }))
    .sort((a, b) => compareDates(a.row.session.date, b.row.session.date) || compareDates(a.row.session.createdAt, b.row.session.createdAt) || a.lineage.localeCompare(b.lineage));

  const timed = entries.filter(entry => !entry.row.needsReview);
  const quickest = (list: TrainingLogEntry[]) => list.reduce<TrainingLogEntry | undefined>((best, entry) =>
    !best || entry.row.totalSeconds! < best.row.totalSeconds! ? entry : best, undefined);
  const latest = timed.at(-1), against = quickest(timed.slice(0, -1));
  let verdict: TrainingLog["verdict"];
  if (latest && against) {
    const difference = latest.row.totalSeconds! - against.row.totalSeconds!;
    const floorSeconds = Math.max(latest.floorSeconds, against.floorSeconds);
    verdict = { against, floorSeconds, gapSeconds: Math.abs(difference),
      kind: Math.abs(difference) <= floorSeconds + 1e-9 ? "level" : difference < 0 ? "faster" : "slower" };
  }
  return { climbers, climber: chosen?.name ?? "", entries, best: quickest(timed), latest, verdict, practiceOnly };
}

function normalizeSearch(value: string): string {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase().trim();
}

function compareDates(left: string | undefined, right: string | undefined): number {
  const stamp = (value: string | undefined) => {
    const parsed = value ? Date.parse(value) : NaN;
    return Number.isFinite(parsed) ? parsed : 0;
  };
  return stamp(left) - stamp(right);
}
