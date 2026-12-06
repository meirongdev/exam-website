import * as mupdf from "mupdf";
import sharp from "sharp";
import type { Crop } from "@/schema/content";

export type RenderedPage = { page: number; png: Buffer; width: number; height: number };

/** Render every PDF page to PNG. 150 dpi is enough to read and to crop pictures. */
export function renderPdf(pdf: Buffer, dpi = 150): RenderedPage[] {
  const doc = mupdf.Document.openDocument(pdf, "application/pdf");
  const scale = dpi / 72;
  const out: RenderedPage[] = [];
  for (let i = 0; i < doc.countPages(); i++) {
    const pix = doc.loadPage(i).toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
    out.push({ page: i + 1, png: Buffer.from(pix.asPNG()), width: pix.getWidth(), height: pix.getHeight() });
  }
  return out;
}

/** Cut a fractional region out of a rendered page. */
export async function cropPage(page: RenderedPage | { png: Buffer; width: number; height: number }, crop: Crop): Promise<Buffer> {
  const left = Math.max(0, Math.floor(crop.x * page.width));
  const top = Math.max(0, Math.floor(crop.y * page.height));
  const width = Math.min(page.width - left, Math.ceil(crop.w * page.width));
  const height = Math.min(page.height - top, Math.ceil(crop.h * page.height));
  return sharp(page.png).extract({ left, top, width, height }).png().toBuffer();
}
