import { createHash } from "node:crypto";
import type { Crop, ItemPrompt, TestDocument } from "@/schema/content";
import { cropPage } from "@/ingest/render";
import { readAsset, writeAsset } from "@/storage/assets";
import type { PageAsset } from "./repository";

/** Every Crop inside an item prompt, so callers can render or update them in place. */
export function promptCrops(prompt: ItemPrompt): Crop[] {
  switch (prompt.type) {
    case "mcq":
      return prompt.image ? [prompt.image] : [];
    case "mcq_image":
      return prompt.options.map((o) => o.image);
    case "writing":
      return prompt.images;
    default:
      return [];
  }
}

export function documentCrops(doc: TestDocument): Crop[] {
  return doc.papers.flatMap((p) => p.parts.flatMap((pt) => pt.items.flatMap((i) => promptCrops(i.prompt))));
}

export function cropAssetPath(slug: string, c: Crop): string {
  const key = createHash("sha1").update(`${c.page}:${c.x}:${c.y}:${c.w}:${c.h}`).digest("hex").slice(0, 12);
  return `tests/${slug}/crops/p${c.page}-${key}.png`;
}

/** Render a crop from the stored page image and record its asset path on the crop. */
export async function renderCrop(slug: string, pages: PageAsset[], c: Crop): Promise<void> {
  const page = pages.find((p) => p.page === c.page);
  if (!page) throw new Error(`crop refers to page ${c.page}, which does not exist`);
  const png = await readAsset(page.path);
  const out = await cropPage({ png, width: page.width, height: page.height }, c);
  c.asset = await writeAsset(cropAssetPath(slug, c), out);
}
