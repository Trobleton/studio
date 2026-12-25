// External Song Section Parser
// Supports:
// 1. Kohada / JSON section files: { bpm?, sections: [{ name, start, end?, color? }] } or array
// 2. Audacity Label Track (.txt): "start\tend\tlabel" or "start\tlabel"
// 3. DAW CSV (.csv): "name,start,end" or "start,end,name"
// 4. Plain pasted timestamps: "0:00 Intro", "0:18 - 0:28 Drop", "1:05.5 Chorus 1"

import { getSectionColor, enrichSectionMetadata } from './audioAnalyzer';

/**
 * Parses a timestamp string ("1:23.5", "01:23", "83.5") into seconds.
 */
export function parseTimestamp(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, raw);
  const s = String(raw || '').trim();
  if (!s) return NaN;
  if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
  const parts = s.split(':').map((p) => parseFloat(p));
  if (parts.some((n) => !Number.isFinite(n))) return NaN;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return NaN;
}

/**
 * Parses external section data from JSON, Audacity .txt, CSV, or pasted timestamp lines.
 * Returns { bpm?: number, sections: [{ id, name, start, end, color }] }
 */
export function parseExternalSections(rawText, totalDuration = 0) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) throw new Error('Section input is empty.');

  let detectedBpm = null;
  let items = [];

  // 1. Try JSON first
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    const arr = Array.isArray(parsed) ? parsed : parsed.sections || parsed.markers || [];
    if (!Array.isArray(arr) || arr.length === 0) {
      throw new Error('JSON must contain a non-empty "sections" array.');
    }
    if (!Array.isArray(parsed) && Number.isFinite(Number(parsed.bpm))) {
      detectedBpm = Number(parsed.bpm);
    }
    items = arr
      .map((s) => ({
        name: String(s.name || s.label || 'Section').trim(),
        start: parseTimestamp(s.start ?? s.time ?? s.startTime),
        end: s.end != null ? parseTimestamp(s.end) : s.endTime != null ? parseTimestamp(s.endTime) : null,
        color: s.color || null,
        role: s.role || null,
        energy: s.energy,
        feel: s.feel || null,
        transition: s.transition || null,
        colorIndex: Number.isInteger(s.colorIndex) ? s.colorIndex : null,
        masterPct: s.masterPct,
        notes: s.notes || '',
      }))
      .filter((s) => Number.isFinite(s.start));
  } else {
    // 2. Line-based parser (Audacity .txt, CSV, or pasted "MM:SS Label" / "MM:SS - MM:SS Label")
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !l.startsWith('//'));

    for (const line of lines) {
      // Optional "BPM: 145" header line
      const bpmMatch = line.match(/^bpm\s*[:=]\s*(\d+(?:\.\d+)?)/i);
      if (bpmMatch) {
        detectedBpm = Math.round(parseFloat(bpmMatch[1]));
        continue;
      }

      // Skip CSV header row
      if (/^(name|label|start|#,)/i.test(line) && line.includes(',')) continue;

      // Tab-separated (Audacity labels: start\tend\tlabel or start\tlabel)
      if (line.includes('\t')) {
        const cols = line.split('\t').map((c) => c.trim());
        const t0 = parseTimestamp(cols[0]);
        const t1 = cols.length >= 3 ? parseTimestamp(cols[1]) : NaN;
        if (Number.isFinite(t0)) {
          if (Number.isFinite(t1) && cols.length >= 3) {
            items.push({ name: cols.slice(2).join(' ') || 'Section', start: t0, end: t1 });
          } else {
            items.push({ name: cols.slice(1).join(' ') || 'Section', start: t0, end: null });
          }
          continue;
        }
      }

      // Range timestamp line: "0:18 - 0:28 Intro Drop" or "0:18–0:28 | Intro Drop"
      const rangeMatch = line.match(
        /^[-*•]?\s*(\d+:\d{2}(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(\d+:\d{2}(?:\.\d+)?|\d+(?:\.\d+)?)\s*[:|\-–—]?\s*(.+)$/i
      );
      if (rangeMatch) {
        const start = parseTimestamp(rangeMatch[1]);
        const end = parseTimestamp(rangeMatch[2]);
        if (Number.isFinite(start)) {
          items.push({
            name: rangeMatch[3].replace(/^\(|\)$/g, '').trim(),
            start,
            end: Number.isFinite(end) ? end : null,
          });
          continue;
        }
      }

      // Single timestamp line: "0:38 Verse 1" or "0:38 - Verse 1"
      const singleMatch = line.match(
        /^[-*•]?\s*(\d+:\d{2}(?:\.\d+)?)\s*[:|\-–—]?\s*(.+)$/
      );
      if (singleMatch) {
        const start = parseTimestamp(singleMatch[1]);
        if (Number.isFinite(start)) {
          items.push({ name: singleMatch[2].trim(), start, end: null });
          continue;
        }
      }

      // CSV fallback: "start,end,name" or "name,start,end"
      if (line.includes(',')) {
        const cols = line.split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
        const c0 = parseTimestamp(cols[0]);
        const c1 = parseTimestamp(cols[1]);
        const c2 = parseTimestamp(cols[2]);
        if (Number.isFinite(c0) && Number.isFinite(c1)) {
          items.push({ name: cols[2] || 'Section', start: c0, end: c1 });
        } else if (Number.isFinite(c1)) {
          items.push({
            name: cols[0] || 'Section',
            start: c1,
            end: Number.isFinite(c2) ? c2 : null,
          });
        }
      }
    }
  }

  if (items.length === 0) {
    throw new Error(
      'No valid sections found. Use JSON, Audacity .txt, CSV, or lines like "0:18 - 0:28 Drop".'
    );
  }

  // Sort chronologically and fill in missing end times seamlessly
  items.sort((a, b) => a.start - b.start);
  const maxEnd = Math.max(
    totalDuration || 0,
    items[items.length - 1].end || items[items.length - 1].start + 8
  );

  const normalized = items.map((item, idx) => {
    const nextStart = idx + 1 < items.length ? items[idx + 1].start : maxEnd;
    const end =
      item.end != null && item.end > item.start
        ? Math.min(maxEnd, item.end)
        : Math.max(item.start + 0.5, nextStart);
    return enrichSectionMetadata({
      id: `sec_ext_${idx}_${Date.now()}`,
      name: item.name || `Section ${idx + 1}`,
      start: Number(item.start.toFixed(2)),
      end: Number(end.toFixed(2)),
      color: item.color || getSectionColor(item.name),
      role: item.role,
      energy: item.energy,
      feel: item.feel,
      transition: item.transition,
      colorIndex: item.colorIndex,
      masterPct: item.masterPct,
      notes: item.notes,
    });
  });

  return { bpm: detectedBpm, sections: normalized };
}
