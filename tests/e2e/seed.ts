/**
 * Seeds an isolated database for end-to-end tests with a synthetic test
 * (no copyrighted content). Run with PGLITE_DIR / ASSETS_DIR pointing at
 * a throwaway location — see playwright.config.ts.
 */
import fs from "node:fs";
import sharp from "sharp";
import { getDb } from "@/db";
import { KET_LAYOUT } from "@/content/checks";
import { documentCrops, renderCrop } from "@/content/crops";
import { insertTestDocument, type PageAsset } from "@/content/repository";
import { TestDocument, type TestDocumentInput } from "@/schema/content";
import { assetsDir, writeAsset } from "@/storage/assets";

for (const dir of [process.env.PGLITE_DIR, process.env.ASSETS_DIR]) {
  if (!dir || !dir.includes("e2e")) throw new Error("refusing to seed: PGLITE_DIR/ASSETS_DIR must be e2e paths");
  fs.rmSync(dir, { recursive: true, force: true });
}

const input: TestDocumentInput = {
  slug: "e2e-sample",
  title: "E2E Sample Test",
  source: { file: "sample.pdf", pageCount: 2 },
  papers: [
    {
      kind: "reading_writing",
      durationMin: 60,
      parts: KET_LAYOUT.reading_writing.map((spec) => ({
        number: spec.part,
        instructions: spec.part >= 6 ? "Write." : "Choose the correct answer.",
        sourcePages: [spec.part === 1 ? 1 : 2],
        items: Array.from({ length: spec.to - spec.from + 1 }, (_, i) => {
          const number = spec.from + i;
          if (spec.part >= 6) {
            return { number, points: 0, prompt: { type: "writing" as const, task: `Writing task ${number}`, minWords: 25 } };
          }
          return {
            number,
            sourcePage: spec.part === 1 ? 1 : 2,
            prompt: {
              type: "mcq" as const,
              stem: `Sample question ${number}?`,
              image: number === 1 ? { page: 1, x: 0.1, y: 0.1, w: 0.3, h: 0.2 } : null,
              options: [
                { key: "A", text: `alpha ${number}` },
                { key: "B", text: `beta ${number}` },
                { key: "C", text: `gamma ${number}` },
              ],
            },
            answer: { kind: "choice" as const, correct: "A" },
            answerSource: "ai_suggested" as const,
          };
        }),
      })),
    },
  ],
};

const doc = TestDocument.parse(input);
const pages: PageAsset[] = [];
for (const page of [1, 2]) {
  const png = await sharp({ create: { width: 600, height: 800, channels: 3, background: page === 1 ? "#eef" : "#efe" } })
    .png()
    .toBuffer();
  pages.push({ page, path: await writeAsset(`tests/${doc.slug}/pages/p${page}.png`, png), width: 600, height: 800 });
}
for (const c of documentCrops(doc)) await renderCrop(doc.slug, pages, c);
const db = await getDb();
const id = await insertTestDocument(db, doc, pages);
console.log(`seeded test ${id} into ${process.env.PGLITE_DIR} (assets: ${assetsDir()})`);
process.exit(0);
