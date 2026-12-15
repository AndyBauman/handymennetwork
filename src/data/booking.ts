import { bundles, menuCategories } from "./menu";

export const PREFERRED_WINDOWS = ["Morning", "Afternoon", "Evening", "Any time"] as const;
export const MAX_BOOKING_LINES = menuCategories.reduce((total, { items }) => total + items.length, bundles.length);

export function findBookableLine(id: string, type: "item" | "bundle") {
  const entries = type === "bundle" ? bundles : menuCategories.flatMap(({ items }) => items);
  return entries.find((entry) => entry.id === id);
}
