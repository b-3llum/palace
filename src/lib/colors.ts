// Stable per-goal colors for block cards and drawer swatches.

const PALETTE = [
  "#8aa4ff", // periwinkle
  "#5fd39a", // mint
  "#f2c14e", // amber
  "#f28b6d", // coral
  "#c58aff", // violet
  "#5cc8e0", // cyan
  "#e07fb4", // pink
  "#a3c76a", // olive
];

export const UNASSIGNED_COLOR = "#6b6b78";

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function goalColor(goalId: string | null | undefined): string {
  if (!goalId) return UNASSIGNED_COLOR;
  return PALETTE[hash(goalId) % PALETTE.length];
}

/** Hex color with alpha, e.g. withAlpha("#8aa4ff", 0.2). */
export function withAlpha(hex: string, alpha: number): string {
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255)
    .toString(16)
    .padStart(2, "0");
  return `${hex}${a}`;
}

const CATEGORY_COLORS: Record<string, string> = {
  systems: "#06b6d4",
  coding: "#8b5cf6",
  analytics: "#f59e0b",
  "deep work": "#f43f5e",
  reading: "#10b981",
};

export const GENERAL_CATEGORY_COLOR = "#71717a";

/** Category accent color (case-insensitive; "deep-work"/"deepwork"/"deep_work" accepted). */
export function categoryColor(category: string | null | undefined): string {
  const key = (category ?? "").trim().toLowerCase().replace(/[-_]/g, " ");
  if (key === "deepwork") return CATEGORY_COLORS["deep work"];
  return CATEGORY_COLORS[key] ?? GENERAL_CATEGORY_COLOR;
}
