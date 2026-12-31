// Draws the cue diagrams of several looks into one labelled PNG, for the agent's view_cues. The
// diagrams come from the atlas the palette shows, through the same kohada-atlas address.

import type { AgentImage, KohadaSprite } from '../types/kohada';

export interface SheetLook {
  cueId: string;
  name: string;
  sprite: KohadaSprite | null;
  /** Right of the id. */
  note?: string;
}

/** Kohada LX draws 176 x 96, of which the lowest 22 rows are its timing strip. That is unreadable for a model and told in words. */
const DIAGRAM = { width: 176, height: 96, picture: 74 };
const CELL = { width: 512, label: 46, gap: 12 };
const COLUMNS = 3;
/** The size of the picture as base64. electron/mcpTypes.ts refuses more than 3,500,000. A full sheet of the busiest looks has 2,230,000. */
const MAX_CHARS = 3_000_000;

/** The part of a sprite to draw. */
export const pictureHeight = (sprite: Pick<KohadaSprite, 'width' | 'height'>) =>
  sprite.width === DIAGRAM.width && sprite.height === DIAGRAM.height ? DIAGRAM.picture : sprite.height;

/** Where each look goes. */
export function sheetLayout(count: number) {
  const columns = Math.min(COLUMNS, count);
  const rows = Math.ceil(count / columns);
  const picture = Math.round((CELL.width * DIAGRAM.picture) / DIAGRAM.width);
  const height = CELL.label + picture;
  return {
    width: columns * (CELL.width + CELL.gap) + CELL.gap,
    height: rows * (height + CELL.gap) + CELL.gap,
    picture,
    cells: Array.from({ length: count }, (_, i) => ({
      x: CELL.gap + (i % columns) * (CELL.width + CELL.gap),
      y: CELL.gap + Math.floor(i / columns) * (height + CELL.gap),
    })),
  };
}

/** null when none of the looks has a diagram that can be read. */
export async function drawCueSheet(looks: readonly SheetLook[]): Promise<{ image: AgentImage; missing: string[] } | null> {
  const atlases = new Map<string, ImageBitmap | null>();
  for (const { sprite } of looks) {
    if (!sprite || atlases.has(sprite.guid)) continue;
    try {
      const response = await fetch(`kohada-atlas://${sprite.guid}.png?v=${sprite.v || 0}`);
      atlases.set(sprite.guid, response.ok ? await createImageBitmap(await response.blob()) : null);
    } catch (error) {
      console.error('Cue atlas:', error);
      atlases.set(sprite.guid, null);
    }
  }
  const missing = looks.filter(({ sprite }) => !sprite || !atlases.get(sprite.guid)).map(({ cueId }) => cueId);
  if (missing.length === looks.length) return null;

  const layout = sheetLayout(looks.length);
  const canvas = new OffscreenCanvas(layout.width, layout.height);
  const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
  ctx.fillStyle = '#2a2f3a';
  ctx.fillRect(0, 0, layout.width, layout.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.textBaseline = 'middle';
  looks.forEach(({ cueId, name, sprite, note }, i) => {
    const { x, y } = layout.cells[i];
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 21px "Segoe UI", sans-serif';
    ctx.fillText(`${i + 1}. ${name}`, x + 2, y + 12, CELL.width - 4);
    ctx.fillStyle = '#b8c4d6';
    ctx.font = '17px "Segoe UI", sans-serif';
    ctx.fillText(cueId, x + 2, y + 34, CELL.width / 2);
    if (note) {
      ctx.fillStyle = '#ffd479';
      ctx.fillText(note, x + CELL.width - 2 - Math.min(ctx.measureText(note).width, CELL.width / 2 - 10), y + 34, CELL.width / 2 - 10);
    }
    const top = y + CELL.label;
    ctx.fillStyle = '#000000';
    ctx.fillRect(x, top, CELL.width, layout.picture);
    const atlas = sprite && atlases.get(sprite.guid);
    if (atlas && sprite) {
      const from = pictureHeight(sprite);
      const scale = Math.min(CELL.width / sprite.width, layout.picture / from);
      ctx.drawImage(atlas, sprite.x, sprite.yTop, sprite.width, from, x, top, sprite.width * scale, from * scale);
    } else {
      ctx.fillStyle = '#b8c4d6';
      ctx.fillText('NO DIAGRAM', x + 200, top + layout.picture / 2);
    }
  });
  for (const atlas of atlases.values()) atlas?.close();

  let blob = await canvas.convertToBlob({ type: 'image/png' });
  for (let scale = 0.9; (blob.size * 4) / 3 > MAX_CHARS && scale > 0.4; scale -= 0.1) {
    const smaller = new OffscreenCanvas(Math.round(layout.width * scale), Math.round(layout.height * scale));
    const to = smaller.getContext('2d') as OffscreenCanvasRenderingContext2D;
    to.imageSmoothingQuality = 'high';
    to.drawImage(canvas, 0, 0, smaller.width, smaller.height);
    blob = await smaller.convertToBlob({ type: 'image/png' });
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { image: { mimeType: 'image/png', data: btoa(binary) }, missing };
}
