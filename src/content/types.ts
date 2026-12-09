import type { Item, Paper, Part } from "@/schema/content";

/**
 * Pure content read-model types shared across server modules and admin UI.
 * Keeping types in a dependency-free module lets client components import them
 * without pulling in database or Drizzle modules.
 */

export type PageAsset = { page: number; path: string; width: number; height: number };

export type ItemRow = Item & { id: number };
export type PartRow = Omit<Part, "items"> & { id: number; items: ItemRow[] };
export type PaperRow = Omit<Paper, "parts"> & {
  id: number;
  status: "draft" | "published";
  publishedAt: Date | null;
  parts: PartRow[];
};
export type TestRow = {
  id: number;
  slug: string;
  title: string;
  pageCount: number;
  pages: PageAsset[];
  papers: PaperRow[];
};
export type TestSummary = { id: number; slug: string; title: string };
export type LoadedPaper = { test: TestSummary; paper: PaperRow };
