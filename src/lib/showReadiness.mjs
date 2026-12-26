export function transitionPairs(items) {
  const pairs = [];
  let previous;
  for (const item of items) {
    if (item.kind !== 'song') continue;
    if (previous) pairs.push({ from: previous, to: item });
    previous = item;
  }
  return pairs;
}

export function checkLighting(item, asset) {
  const issues = [];
  const events = item.kind === 'break' ? [] : item.events || [];
  if (item.kind === 'break') {
    if (!item.waitForGo && !(Number(item.duration) >= 2 && Number.isFinite(Number(item.duration)))) {
      issues.push({ severity: 'error', title: 'Timed break needs at least two seconds' });
    }
    if (!['ambient', 'blackout', 'release', 'keep'].includes(item.lightingMode)) {
      issues.push({ severity: 'error', title: 'Choose a break lighting mode' });
    }
    if (item.lightingMode === 'ambient') events.push({ type: 'cue', page: 0, slot: 0 });
  }
  for (const ev of events) {
    if (ev.type !== 'cue' && ev.type !== 'hit') continue;
    const page = asset?.pages?.[ev.page ?? 0];
    const index = ev.type === 'cue' ? ev.slot : ev.hitIndex;
    const tile = ev.type === 'cue' ? page?.cues?.[index] : page?.hits?.[index];
    if (!tile || tile.empty) {
      issues.push({
        severity: 'error', time: ev.time,
        title: 'Missing ' + ev.type + ' on page ' + ((ev.page ?? 0) + 1) + ', slot ' + (index == null ? '?' : index + 1),
      });
    }
  }
  return issues;
}

export async function inspectShow(items, asset, readDuration, validate, signal, progress) {
  let seconds = 0;
  let holds = 0;
  const rows = [];
  for (const item of items) {
    signal.throwIfAborted();
    const issues = checkLighting(item, asset);
    let duration = 0;
    let playable = false;
    if (item.kind === 'song') {
      try {
        if (!item.audioPath) throw new Error('No audio assigned');
        duration = await readDuration(item.audioPath);
        playable = true;
      } catch (error) {
        issues.push({ severity: 'error', title: 'Audio unavailable', detail: error.message });
      }
      signal.throwIfAborted();
      issues.push(...validate({ ...item, duration }, asset).issues);
    } else if (item.waitForGo) {
      holds++;
    } else {
      duration = Math.max(2, Number(item.duration) || 15);
    }
    seconds += duration;
    rows.push({ item, duration, issues, playable });
    progress(rows.length);
  }
  return { seconds, holds, rows, pairs: transitionPairs(items) };
}
export function rehearsalWindow(pair, songId, duration) {
  if (pair && pair.from === songId) return { start: Math.max(0, duration - 10), end: duration };
  if (pair && pair.to === songId) return { start: 0, end: Math.min(duration, 10) };
  return { start: 0, end: duration };
}
