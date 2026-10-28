export type WalletScoreSignals = {
  lifetimeOutgoing: number;
  successfulTransactions: number;
  activeDays: number;
  spanDays: number;
  uniqueContracts: number;
  uniqueSelectors: number;
  emittedLogs: number;
  recencyDays: number | null;
  dominantPatternRatio: number;
};

export function scoreWalletSignals(signals: WalletScoreSignals) {
  const parts = [
    Math.min(25, Math.max(signals.successfulTransactions, signals.lifetimeOutgoing) * 2.5),
    Math.min(25, signals.activeDays * 4 + Math.min(5, signals.spanDays / 3)),
    Math.min(20, signals.uniqueContracts * 4),
    Math.min(20, signals.uniqueSelectors * 3 + Math.min(8, signals.emittedLogs)),
    signals.recencyDays === null ? 0 : signals.recencyDays <= 1 ? 10 : signals.recencyDays <= 7 ? 7 : signals.recencyDays <= 30 ? 4 : 1,
  ];
  const farmingPenalty = signals.successfulTransactions >= 10 && signals.dominantPatternRatio >= 0.8
    ? Math.min(10, Math.round(signals.dominantPatternRatio * 10))
    : 0;
  const total = Math.max(0, Math.min(100, Math.round(parts.reduce((sum, value) => sum + value, 0) - farmingPenalty)));
  const grade = total >= 85 ? "A" : total >= 70 ? "B" : total >= 55 ? "C" : total >= 40 ? "D" : total >= 25 ? "E" : "F";
  return { parts, farmingPenalty, total, grade };
}
