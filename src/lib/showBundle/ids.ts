// Deterministic permanent ID normalization for show bundle export.
// Never mutates the saved show; keeps valid IDs verbatim and deterministically
// derives spec-safe IDs (`^[A-Za-z0-9_-]+$`, non-Windows-device-name) when an
// existing ID contains disallowed characters.
import { sha256Hex } from './serialize';
import type { StudioItemInput, StudioShowInput } from './types';

const SAFE_ID = /^[A-Za-z0-9_-]+$/;
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

export function isValidBundleId(id: unknown, checkWindowsDevice = true): boolean {
  return (
    typeof id === 'string' &&
    SAFE_ID.test(id) &&
    (!checkWindowsDevice || !WINDOWS_DEVICE.test(id))
  );
}

/**
 * Returns `rawId` unchanged if it already satisfies SPEC.md.
 * Otherwise deterministically derives a spec-safe ID from `rawId`.
 * Returns '' if `rawId` is missing/empty so the compiler still reports it.
 */
export function deriveSafeBundleId(rawId: unknown, kind: 'show' | 'item'): string {
  if (typeof rawId !== 'string' || !rawId) return '';
  const text: string = rawId;
  if (isValidBundleId(text, kind === 'item')) return text;

  const cleaned = text
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  const prefix = cleaned || (kind === 'show' ? 'show' : 'item');
  const suffix = sha256Hex(`${kind}:${text}`).slice(0, 8);
  return `${prefix}_${suffix}`;
}

export interface BundleIdChange {
  kind: 'show' | 'item';
  index?: number;
  from: string;
  to: string;
}

export interface PreparedBundleShow<T extends StudioShowInput = StudioShowInput> {
  show: T;
  /** Safe IDs aligned 1:1 with `show.items`. */
  itemIds: string[];
  /** Any IDs that had to be derived because the original contained disallowed characters. */
  idChanges: BundleIdChange[];
}

/**
 * Produces a shallow copy of `show` with spec-safe show/item IDs for export.
 * - Valid IDs are kept verbatim (duplicate valid IDs are NOT hidden so compileShow reports them).
 * - Existing IDs with invalid characters or Windows reserved names get a deterministic safe ID.
 * - Missing/empty IDs are left empty so compileShow reports SHOW_ID_INVALID / ITEM_ID_INVALID.
 */
export function prepareShowForBundle<T extends StudioShowInput>(show: T): PreparedBundleShow<T> {
  const idChanges: BundleIdChange[] = [];
  const rawShowId = typeof show.id === 'string' ? show.id : '';
  const safeShowId = deriveSafeBundleId(rawShowId, 'show');
  if (rawShowId && safeShowId !== rawShowId) {
    idChanges.push({ kind: 'show', from: rawShowId, to: safeShowId });
  }

  const rawItems = Array.isArray(show.items) ? show.items : [];
  // Track already-valid IDs (case-folded) so a derived ID never accidentally collides with one.
  const usedLower = new Set<string>();
  for (const item of rawItems) {
    if (item && typeof item === 'object' && isValidBundleId(item.id, true)) {
      usedLower.add(item.id.toLowerCase());
    }
  }

  const itemIds: string[] = [];
  const nextItems = rawItems.map((item, index): StudioItemInput => {
    if (!item || typeof item !== 'object') {
      itemIds.push('');
      return item;
    }
    const rawId = typeof item.id === 'string' ? item.id : '';
    if (!rawId) {
      itemIds.push('');
      return item;
    }
    if (isValidBundleId(rawId, true)) {
      itemIds.push(rawId);
      return item;
    }
    let safeId = deriveSafeBundleId(rawId, 'item');
    let salt = 1;
    while (usedLower.has(safeId.toLowerCase())) {
      safeId = `${deriveSafeBundleId(rawId, 'item')}_${salt++}`;
    }
    usedLower.add(safeId.toLowerCase());
    itemIds.push(safeId);
    idChanges.push({ kind: 'item', index, from: rawId, to: safeId });
    return { ...item, id: safeId };
  });

  return {
    show: {
      ...show,
      id: safeShowId || show.id,
      items: nextItems,
    },
    itemIds,
    idChanges,
  };
}
