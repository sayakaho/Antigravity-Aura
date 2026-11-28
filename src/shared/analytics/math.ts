/**
 * Pure statistical and chart-scaling math utilities shared across all frontends.
 */

export function computeNiceYScale(
  rawMax: number,
  minBaseline = 1000,
  segments = 4
): { yMax: number; yTicks: number[] } {
  const safeMax = Math.max(Number(rawMax) || 0, minBaseline);
  const magnitude = Math.pow(10, Math.floor(Math.log10(safeMax)));
  const normalized = safeMax / magnitude;

  let tickStep = magnitude;
  if (normalized <= 2) tickStep = 0.5 * magnitude;
  else if (normalized <= 5) tickStep = 1 * magnitude;
  else tickStep = 2 * magnitude;

  const stepBlock = tickStep * segments;
  const yMax = Math.ceil(safeMax / stepBlock) * stepBlock || stepBlock;
  const yTicks: number[] = [];
  for (let i = 0; i <= segments; i++) {
    yTicks.push((yMax * i) / segments);
  }
  return { yMax, yTicks };
}

export function computePercentile(arr: number[], p: number): number {
  if (!arr || arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const index = (sorted.length - 1) * p;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const weight = index - lower;
  if (upper >= sorted.length) return sorted[lower];
  return sorted[lower] * (1 - weight) + sorted[upper] * weight;
}
