/** Carries a pair chosen in the training log to the comparison panel, which loads lazily. */
export interface ComparisonPick { baselineId: string; candidateId: string }

let current: ComparisonPick | null = null;
const listeners = new Set<() => void>();

export function pickComparison(pick: ComparisonPick) {
  current = { ...pick };
  for (const listener of listeners) listener();
}
export function subscribeComparisonPick(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const getComparisonPick = () => current;
