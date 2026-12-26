const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const draftLimit = 10;

function createHistory(directory) {
  const bucket = (id) => createHash('sha256').update(id).digest('hex');
  const filename = (key) => {
    if (!/^[a-f0-9]{64}-(draft|named)-\d+-[a-f0-9-]{36}$/.test(key)) {
      throw new Error('Invalid version key');
    }
    return path.join(directory, key + '.json');
  };

  async function keys() {
    await fs.mkdir(directory, { recursive: true });
    return (await fs.readdir(directory))
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -5));
  }

  async function read(key) {
    return JSON.parse(await fs.readFile(filename(key), 'utf8'));
  }

  async function list() {
    const rows = [];
    for (const key of await keys()) {
      try {
        const { name, time, show } = await read(key);
        rows.push({ key, name, time, id: show.id, title: show.title });
      } catch (error) {
        console.warn('Could not read show version', key, error.message);
      }
    }
    return rows.sort((a, b) => b.time - a.time);
  }

  async function save(show, name = '') {
    const prefix = bucket(show.id) + (name ? '-named-' : '-draft-');
    const existing = (await keys()).filter((key) => key.startsWith(prefix)).sort().reverse();
    if (!name && existing.length) {
      const latest = await read(existing[0]).catch(() => null);
      if (latest && JSON.stringify(latest.show) === JSON.stringify(show)) return existing[0];
    }
    const time = Math.max(Date.now(), Number(existing[0]?.split('-')[2] || 0) + 1);
    const key = prefix + time + '-' + randomUUID();
    const target = filename(key);
    await fs.writeFile(target + '.tmp', JSON.stringify({ name, time, show }));
    await fs.rename(target + '.tmp', target);
    if (!name) {
      for (const old of existing.slice(draftLimit - 1)) {
        await fs.rm(filename(old), { force: true });
      }
    }
    return key;
  }

  let pending = Promise.resolve();
  return {
    read,
    list,
    save(show, name) {
      const result = pending.then(() => save(show, name));
      pending = result.catch(() => {});
      return result;
    },
  };
}

module.exports = { createHistory };
