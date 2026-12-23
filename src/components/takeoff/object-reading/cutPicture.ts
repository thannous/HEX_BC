import type { Box } from "@/lib/takeoff/vectors/geometry";

/** How wide the picture of an example is kept: twice the largest it is shown. */
const PICTURE_PX = 160;

/** The part of the page framed, cut from the drawing on screen: the picture an example has at once. Null when nothing is drawn there. */
export function cutPicture(sheet: Element | null, box: Box): string | null {
  const drawings = [...(sheet?.querySelectorAll("canvas") ?? [])].filter((canvas) => !canvas.hidden && canvas.width > 0), page = drawings[0]?.getBoundingClientRect();
  if (!page || page.width === 0) return null;
  const width = (box.x1 - box.x0) * page.width, height = (box.y1 - box.y0) * page.height, scale = PICTURE_PX / Math.max(width, height);
  const picture = document.createElement("canvas"), context = picture.getContext("2d");
  if (!context || !Number.isFinite(scale)) return null;
  picture.width = Math.max(1, Math.round(width * scale));
  picture.height = Math.max(1, Math.round(height * scale));
  for (const drawing of drawings) {
    const at = drawing.getBoundingClientRect();
    context.drawImage(drawing, (at.left - page.left - box.x0 * page.width) * scale, (at.top - page.top - box.y0 * page.height) * scale, at.width * scale, at.height * scale);
  }
  return picture.toDataURL("image/png");
}
