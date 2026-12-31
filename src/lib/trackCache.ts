// Session cache of prepared tracks (decoded audio, waveform peaks, tempo and
// section analysis), so going back to a song is immediate.
//
// A prepared track depends only on the audio file's bytes: never on cues or
// settings. So it is keyed by path + modified time + size, and the file is
// stat'ed on every request; an edited or replaced file is prepared again. A file
// that cannot be stat'ed is served from memory.

export interface FileStamp {
  mtimeMs: number;
  size: number;
}

interface PreparedAudio {
  audioBuffer: { length: number; numberOfChannels: number };
}

// Decoded audio is 32-bit float per channel, about 20 MB per stereo minute at
// 44.1 kHz, so this holds about 100 minutes of stereo (a whole set), LRU after.
export const TRACK_CACHE_MAX_BYTES = 2 * 1024 ** 3;

const decodedBytes = ({ audioBuffer }: PreparedAudio) =>
  audioBuffer.length * audioBuffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;

export function createTrackCache<T extends PreparedAudio>({
  stat,
  load,
  maxBytes = TRACK_CACHE_MAX_BYTES,
}: {
  stat: (path: string) => Promise<FileStamp | null | undefined>;
  load: (path: string) => Promise<T>;
  maxBytes?: number;
}) {
  const entries = new Map<string, { version: string; value: T; bytes: number }>(); // oldest first
  const loading = new Map<string, { version: string; promise?: Promise<T> }>();
  let bytes = 0;
  let shownShow: string | null = null;

  function drop(path: string) {
    bytes -= entries.get(path)?.bytes ?? 0;
    entries.delete(path);
  }

  function store(path: string, version: string, value: T) {
    const size = decodedBytes(value);
    drop(path);
    if (size > maxBytes) return;
    entries.set(path, { version, value, bytes: size });
    bytes += size;
    for (const oldest of entries.keys()) {
      if (bytes <= maxBytes) break;
      drop(oldest);
    }
  }

  /**
   * `onMiss` runs only when the caller is going to have to wait for a load. `loaded` is the caller's
   * own copy of this track, if it has one.
   */
  async function get(path: string, onMiss?: () => void, loaded?: T): Promise<T> {
    const stamp = await Promise.resolve(stat(path)).catch(() => null);
    if (!stamp) {
      // The file cannot be checked (its drive dropped out, say). What is in memory still plays.
      const kept = entries.get(path)?.value ?? loaded;
      if (kept) return kept;
      // Never loaded: let the loader report it.
      onMiss?.();
      return load(path);
    }
    const version = `${stamp.mtimeMs}:${stamp.size}`;
    const hit = entries.get(path);
    if (hit?.version === version) {
      entries.delete(path); // re-insert as most recently used
      entries.set(path, hit);
      return hit.value;
    }
    drop(path);
    onMiss?.();
    const running = loading.get(path);
    if (running?.version === version) return running.promise!;

    const job: { version: string; promise?: Promise<T> } = { version };
    loading.set(path, job);
    job.promise = load(path)
      .then((value) => {
        // Not stored if a newer file version or another show retired this load.
        if (loading.get(path) === job) store(path, version, value);
        return value;
      })
      .finally(() => {
        if (loading.get(path) === job) loading.delete(path);
      });
    return job.promise;
  }

  return {
    get,

    /**
     * Call with the open show. When it is a different show, everything its songs
     * don't use is forgotten. (Its own songs are kept: the first one is usually
     * already loading by the time this runs.)
     */
    openShow(showId: string, audioPaths: string[]): void {
      if (shownShow !== null && shownShow !== showId) {
        const keep = new Set(audioPaths);
        for (const path of entries.keys()) if (!keep.has(path)) drop(path);
        for (const path of loading.keys()) if (!keep.has(path)) loading.delete(path);
      }
      shownShow = showId;
    },
  };
}
