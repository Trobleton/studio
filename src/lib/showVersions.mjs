export function sameContent(a, b) {
  return a?.title === b?.title && JSON.stringify(a?.items) === JSON.stringify(b?.items);
}

export function changes(current, version) {
  const lines = [];
  if (current.title !== version.title) lines.push('Title becomes "' + version.title + '"');
  const previous = new Map(current.items.map((item, index) => [item.id, { item, index }]));
  version.items.forEach((item, index) => {
    const old = previous.get(item.id);
    const title = item.title || item.kind;
    if (!old) lines.push('Add ' + title);
    else {
      previous.delete(item.id);
      if (index !== old.index) lines.push('Move ' + title + ' to position ' + (index + 1));
      const { events = [], ...settings } = item;
      const { events: before = [], ...oldSettings } = old.item;
      if (JSON.stringify(settings) !== JSON.stringify(oldSettings)) lines.push('Update settings for ' + title);
      const byId = new Map(before.map((event) => [event.id, event]));
      let added = 0;
      let changed = 0;
      for (const event of events) {
        if (!byId.has(event.id)) added++;
        else if (JSON.stringify(byId.get(event.id)) !== JSON.stringify(event)) changed++;
        byId.delete(event.id);
      }
      if (added || changed || byId.size) {
        lines.push(title + ' events: ' + added + ' added, ' + changed + ' changed, ' + byId.size + ' removed');
      }
    }
  });
  for (const { item } of previous.values()) lines.push('Remove ' + (item.title || item.kind));
  return lines;
}

export function restoredCopy(show) {
  return { ...show, id: 'show_' + crypto.randomUUID(), title: show.title + ' (restored)', updatedAt: Date.now() };
}
