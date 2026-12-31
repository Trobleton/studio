// Strip the downloader's TypeScript and resolve its local imports in memory.
// No build step, Electron, child processes or network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { readFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { deflateRawSync } from 'node:zlib';
import { stripTypeScriptTypes } from 'node:module';

process.removeAllListeners('warning'); // stripTypeScriptTypes is flagged experimental
const moduleUrl = (js) => `data:text/javascript;base64,${Buffer.from(js).toString('base64')}`;
const stripped = (name) => stripTypeScriptTypes(
  readFileSync(new URL(`../electron/${name}.ts`, import.meta.url), 'utf8')
);
const coreUrl = moduleUrl(stripped('playlistCore'));
const core = await import(coreUrl);
const toolsUrl = moduleUrl(stripped('playlistTools').replace("'./playlistCore'", `'${coreUrl}'`));
const tools = await import(toolsUrl);
const offlineTools = moduleUrl(`
  export * from '${toolsUrl}';
  export async function ensureTools() { return { ffmpegDir: 'fixture' }; }
`);
const { PlaylistDownloader, validateDestinationPath, validateDestination } = await import(moduleUrl(
  stripped('playlistDownloader')
    .replace("'./playlistCore'", `'${coreUrl}'`)
    .replace("'./playlistTools'", `'${offlineTools}'`)
));
const {
  parsePlaylistUrl,
  sanitizeTitle,
  buildFileName,
  padWidth,
  maxFileNameFor,
  parseFlatPlaylist,
  parseManifest,
  planDownloads,
  parseProgressLine,
  classifyError,
  findChecksum,
  hiddenVideosNote,
  summarize,
  isValidVideoId,
  PROGRESS_TEMPLATE,
} = core;

const ID = (n) => `vid${String(n).padStart(8, '0')}`; // 11 chars
const entry = (index, title, id = ID(index)) => ({ index, id, title });

// ---- URL validation -------------------------------------------------------

test('accepts the playlist link shapes copied from music.youtube.com', () => {
  const cases = [
    ['https://music.youtube.com/playlist?list=PLabc_DEF-123', 'PLabc_DEF-123'],
    ['https://music.youtube.com/playlist?list=OLAK5uy_llS50tPqcBjmgK9UhRIn4m9-gyeH5wSnM', 'OLAK5uy_llS50tPqcBjmgK9UhRIn4m9-gyeH5wSnM'],
    ['https://music.youtube.com/watch?v=X5N47_SZ_dE&list=PLabc_DEF-123', 'PLabc_DEF-123'],
    ['  https://music.youtube.com/playlist?list=PLabc_DEF-123&si=abcDEF  ', 'PLabc_DEF-123'],
    ['https://www.youtube.com/playlist?list=PLabc_DEF-123', 'PLabc_DEF-123'],
    ['https://youtu.be/X5N47_SZ_dE?list=PLabc_DEF-123', 'PLabc_DEF-123'],
    ['https://music.youtube.com/browse/VLPLabc_DEF-123', 'PLabc_DEF-123'],
  ];
  for (const [input, listId] of cases) {
    const parsed = parsePlaylistUrl(input);
    assert.equal(parsed.ok, true, input);
    assert.equal(parsed.listId, listId);
    // A watch link with a list must resolve to the playlist, not the single video.
    assert.equal(parsed.canonicalUrl, `https://www.youtube.com/playlist?list=${listId}`);
  }
});

test('accepts an album page address (browse id)', () => {
  const parsed = parsePlaylistUrl('https://music.youtube.com/browse/MPREb_E79F396DZqa');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.canonicalUrl, 'https://music.youtube.com/browse/MPREb_E79F396DZqa');
});

test('rejects links that are not an https YouTube playlist', () => {
  const bad = [
    '',
    '   ',
    null,
    42,
    'not a url',
    'PLabc_DEF-123',
    'http://music.youtube.com/playlist?list=PLabc_DEF-123', // not https
    'https://music.youtube.com/watch?v=X5N47_SZ_dE', // single video
    'https://music.youtube.com/', // no list
    'https://music.youtube.com/channel/UCabc',
    'https://evil.example/playlist?list=PLabc_DEF-123',
    'https://music.youtube.com.evil.example/playlist?list=PLabc_DEF-123',
    'https://user:pw@music.youtube.com/playlist?list=PLabc_DEF-123',
    'https://music.youtube.com:8443/playlist?list=PLabc_DEF-123',
    'file:///C:/Windows/system32/playlist?list=PLabc',
    'https://music.youtube.com/playlist?list=PL abc', // space in id
    'https://music.youtube.com/playlist?list=--exec=calc', // "=" is not an id character
    'https://music.youtube.com/playlist?list=PL%22%26calc',
    'https://music.youtube.com/playlist?list=LM', // liked music: needs login
    'https://music.youtube.com/watch?v=X5N47_SZ_dE&list=RDAMVMX5N47_SZ_dE', // radio
    `https://music.youtube.com/playlist?list=${'A'.repeat(3000)}`,
  ];
  for (const input of bad) {
    const parsed = parsePlaylistUrl(input);
    assert.equal(parsed.ok, false, String(input));
    assert.ok(parsed.error.length > 10);
  }
});

test('the URL handed to yt-dlp is rebuilt from the validated id only', () => {
  const parsed = parsePlaylistUrl(
    'https://music.youtube.com/playlist?list=PLabc_DEF-123&foo=--exec%20calc#frag'
  );
  assert.equal(parsed.ok, true);
  assert.equal(parsed.canonicalUrl, 'https://www.youtube.com/playlist?list=PLabc_DEF-123');
  // An id made only of id characters can start with "-"; the URL still cannot be an option.
  const dashy = parsePlaylistUrl('https://music.youtube.com/playlist?list=--version');
  assert.equal(dashy.ok, true);
  assert.ok(dashy.canonicalUrl.startsWith('https://'));
});

test('video ids', () => {
  assert.equal(isValidVideoId('X5N47_SZ_dE'), true);
  assert.equal(isValidVideoId('-RZ4xwPJWmo'), true);
  assert.equal(isValidVideoId('short'), false);
  assert.equal(isValidVideoId('X5N47_SZ_dE; calc'), false);
  assert.equal(isValidVideoId(undefined), false);
});

// ---- file names -----------------------------------------------------------

test('sanitizeTitle removes everything Windows refuses', () => {
  assert.equal(sanitizeTitle('AC/DC: Back <In> "Black"? *live* | a\\b'), "AC-DC - Back (In) 'Black' live - a-b");
  assert.equal(sanitizeTitle('tab\tnew\nline\u0000nul\u007fdel'), 'tab new line nul del');
  assert.equal(sanitizeTitle('Trailing dots and spaces. . .  '), 'Trailing dots and spaces');
  assert.equal(sanitizeTitle('   leading'), 'leading');
  assert.equal(sanitizeTitle('...'), 'Untitled');
  assert.equal(sanitizeTitle('???'), 'Untitled');
  assert.equal(sanitizeTitle(''), 'Untitled');
  assert.equal(sanitizeTitle(null), 'Untitled');
  assert.equal(sanitizeTitle('夜に駆ける (feat. ikura)'), '夜に駆ける (feat. ikura)');
  for (const name of ['CON', 'nul', 'COM1', 'LPT9', 'Aux', 'PRN']) {
    assert.equal(sanitizeTitle(name), `${name}_`);
  }
  assert.equal(sanitizeTitle('NUL.txt'), 'NUL_.txt');
  assert.equal(sanitizeTitle('CONCERT'), 'CONCERT');
  for (const title of ['a<b>c:d"e/f\\g|h?i*j', 'x\u0001y', 'end. ', 'CON']) {
    const safe = sanitizeTitle(title);
    assert.doesNotMatch(safe, /[<>:"/\\|?*\u0000-\u001f]/);
    assert.doesNotMatch(safe, /[. ]$/);
  }
});

test('index padding is consistent for the playlist size', () => {
  assert.equal(padWidth(0), 2);
  assert.equal(padWidth(3), 2);
  assert.equal(padWidth(99), 2);
  assert.equal(padWidth(100), 3);
  assert.equal(padWidth(999), 3);
  assert.equal(padWidth(1000), 4);
  assert.equal(buildFileName(1, 2, 'Song'), '01 - Song.mp3');
  assert.equal(buildFileName(12, 2, 'Song'), '12 - Song.mp3');
  assert.equal(buildFileName(7, 3, 'Song'), '007 - Song.mp3');
  assert.equal(buildFileName(120, 3, 'Song'), '120 - Song.mp3');
});

test('over-long titles are cut without breaking the name', () => {
  const name = buildFileName(5, 2, 'x'.repeat(500));
  assert.equal(name.length, 150);
  assert.ok(name.startsWith('05 - xxx') && name.endsWith('.mp3'));
  // never ends in a dot/space before the extension, never splits an emoji
  const dotted = buildFileName(1, 2, `${'a'.repeat(20)}. ${'b'.repeat(50)}`, 30);
  assert.equal(dotted, `01 - ${'a'.repeat(20)}.mp3`);
  const emoji = buildFileName(1, 2, '🎵'.repeat(40), 40);
  assert.ok(emoji.length <= 40);
  assert.doesNotMatch(emoji, /[\ud800-\udbff](?![\udc00-\udfff])/);
  // a long destination path shrinks the budget so the full path stays under MAX_PATH
  const dest = `C:\\${'d'.repeat(180)}`;
  const max = maxFileNameFor(dest);
  assert.ok(max < 150);
  assert.ok(`${dest}\\${buildFileName(1, 2, 'y'.repeat(300), max)}`.length <= 259);
  assert.equal(maxFileNameFor('D:\\Music'), 150);
});

// ---- listing --------------------------------------------------------------

test('flat playlist JSON keeps every slot, including unavailable entries', () => {
  const parsed = parseFlatPlaylist({
    title: 'Album - A Kevin MacLeod Xmas',
    entries: [
      { id: 'Eh-RsVJMk_4', title: 'Dance of the Tuba Plum Fairy' },
      { id: 'CQuzUMxrvc4', title: null }, // unavailable: listed without a title
      { id: 'IscYESAtuHw', title: "Krampus's Workshop" },
    ],
  });
  assert.equal(parsed.title, 'A Kevin MacLeod Xmas');
  assert.deepEqual(parsed.entries.map((e) => [e.index, e.id]), [
    [1, 'Eh-RsVJMk_4'],
    [2, 'CQuzUMxrvc4'],
    [3, 'IscYESAtuHw'],
  ]);
  assert.equal(parsed.entries[1].title, 'Track CQuzUMxrvc4');
  assert.throws(() => parseFlatPlaylist({ id: 'x', title: 'single video' }));
  assert.throws(() => parseFlatPlaylist(null));
});

test('hidden-video warning becomes a note', () => {
  assert.match(
    hiddenVideosNote('WARNING: [youtube:tab] YouTube said: INFO - 2 unavailable videos are hidden'),
    /hides 2 unavailable videos/
  );
  assert.match(hiddenVideosNote('INFO - 1 unavailable video is hidden'), /hides 1 unavailable video /);
  assert.equal(hiddenVideosNote('WARNING: something else'), null);
});

// ---- plan: skip / rename / download --------------------------------------

const noManifest = () => parseManifest(null);
const SOURCE = 'https://www.youtube.com/playlist?list=PLfirst';
const OTHER = 'https://www.youtube.com/playlist?list=PLsecond';
const manifestOf = (tracks) => parseManifest(JSON.stringify({ version: 1, tracks, source: SOURCE }));

test('a fresh folder downloads everything with true playlist indexes', () => {
  const plan = planDownloads([entry(1, 'One'), entry(2, 'Two'), entry(3, 'Three')], noManifest(), []);
  assert.equal(plan.width, 2);
  assert.deepEqual(plan.items.map((i) => [i.action, i.fileName]), [
    ['download', '01 - One.mp3'],
    ['download', '02 - Two.mp3'],
    ['download', '03 - Three.mp3'],
  ]);
});

test('re-running skips files that are already there (even without a manifest)', () => {
  const plan = planDownloads(
    [entry(1, 'One'), entry(2, 'Two'), entry(3, 'Three')],
    noManifest(),
    ['01 - One.mp3', '03 - three.MP3'] // Windows names are case-insensitive
  );
  assert.deepEqual(plan.items.map((i) => i.action), ['skip', 'download', 'skip']);
});

test('an unavailable or malformed entry keeps its slot and later indexes do not shift', () => {
  const plan = planDownloads(
    [entry(1, 'One'), { index: 2, id: '', title: 'Track 2' }, entry(3, 'Three')],
    noManifest(),
    []
  );
  assert.deepEqual(plan.items.map((i) => [i.index, i.action]), [
    [1, 'download'],
    [2, 'invalid'],
    [3, 'download'],
  ]);
  assert.equal(plan.items[2].fileName, '03 - Three.mp3');
});

test('a track inserted at the top renames the earlier downloads instead of re-downloading', () => {
  const manifest = manifestOf({
    [ID(1)]: { file: '01 - One.mp3', title: 'One', index: 1 },
    [ID(2)]: { file: '02 - Two.mp3', title: 'Two', index: 2 },
  });
  const plan = planDownloads(
    [entry(1, 'New', ID(9)), entry(2, 'One', ID(1)), entry(3, 'Two', ID(2))],
    manifest,
    ['01 - One.mp3', '02 - Two.mp3']
  );
  assert.deepEqual(plan.items.map((i) => [i.action, i.fileName, i.from]), [
    ['download', '01 - New.mp3', undefined],
    ['rename', '02 - One.mp3', '01 - One.mp3'],
    ['rename', '03 - Two.mp3', '02 - Two.mp3'],
  ]);
});

test('a swap of two tracks is two renames', () => {
  const manifest = manifestOf({
    [ID(1)]: { file: '01 - One.mp3', title: 'One', index: 1 },
    [ID(2)]: { file: '02 - Two.mp3', title: 'Two', index: 2 },
  });
  const plan = planDownloads([entry(1, 'Two', ID(2)), entry(2, 'One', ID(1))], manifest, [
    '01 - One.mp3',
    '02 - Two.mp3',
  ]);
  assert.deepEqual(plan.items.map((i) => [i.action, i.fileName, i.from]), [
    ['rename', '01 - Two.mp3', '02 - Two.mp3'],
    ['rename', '02 - One.mp3', '01 - One.mp3'],
  ]);
});

test('growing past 99 tracks re-pads the existing files', () => {
  const entries = Array.from({ length: 100 }, (_, i) => entry(i + 1, `T${i + 1}`));
  const manifest = manifestOf({ [ID(1)]: { file: '01 - T1.mp3', title: 'T1', index: 1 } });
  const plan = planDownloads(entries, manifest, ['01 - T1.mp3']);
  assert.equal(plan.width, 3);
  assert.deepEqual(
    [plan.items[0].action, plan.items[0].from, plan.items[0].fileName],
    ['rename', '01 - T1.mp3', '001 - T1.mp3']
  );
  assert.equal(plan.items[99].fileName, '100 - T100.mp3');
});

test('a manifest entry whose file is gone (or was only partial) is downloaded again', () => {
  const manifest = manifestOf({ [ID(1)]: { file: '01 - One.mp3', title: 'One', index: 1 } });
  // The caller only lists complete, non-empty .mp3 files, so a missing or
  // zero-byte file is simply absent here.
  const plan = planDownloads([entry(1, 'One')], manifest, []);
  assert.equal(plan.items[0].action, 'download');
});

test('a rename never overwrites a file that is not moving out of the way', () => {
  const manifest = manifestOf({ [ID(1)]: { file: '01 - One.mp3', title: 'One', index: 1 } });
  // "02 - One.mp3" already exists and belongs to nobody we know.
  const plan = planDownloads([entry(1, 'New', ID(9)), entry(2, 'One', ID(1))], manifest, [
    '01 - One.mp3',
    '02 - One.mp3',
  ]);
  assert.equal(plan.items[1].action, 'skip');
  assert.equal(plan.items[1].keptName, '01 - One.mp3');
  // No planned action writes to a name that will still be occupied.
  const kept = new Set(['01 - one.mp3', '02 - one.mp3']);
  for (const item of plan.items) {
    if (item.action === 'download' || item.action === 'rename') {
      assert.equal(kept.has(item.fileName.toLowerCase()), false);
    }
  }
});

test('the same video twice in a playlist gets two files', () => {
  const plan = planDownloads([entry(1, 'Song', ID(1)), entry(2, 'Song', ID(1))], noManifest(), []);
  assert.deepEqual(plan.items.map((i) => [i.key, i.fileName, i.action]), [
    [ID(1), '01 - Song.mp3', 'download'],
    [`${ID(1)}#2`, '02 - Song.mp3', 'download'],
  ]);
});

test('a damaged or hostile manifest is ignored rather than trusted', () => {
  assert.deepEqual(parseManifest('{not json').tracks, Object.create(null));
  assert.deepEqual(parseManifest('[]').tracks, Object.create(null));
  const manifest = manifestOf({
    a: { file: '..\\..\\evil.mp3' },
    b: { file: 'C:\\Windows\\x.mp3' },
    c: { file: 'sub/dir.mp3' },
    d: { file: 'notes.txt' },
    e: { file: '01 - Fine.mp3', title: 'Fine', index: 1 },
    f: 'nope',
  });
  assert.deepEqual(Object.keys(manifest.tracks), ['e']);
});

test('a replacement video cannot adopt the removed owner’s same-titled file', () => {
  const manifest = manifestOf({
    [ID(1)]: { file: '01 - Intro.mp3' },
    [ID(3)]: { file: '03 - Gone.mp3' },
    [ID(4)]: { file: '04 - Other.mp3', source: OTHER },
  });
  const plan = planDownloads([entry(1, 'Intro', ID(2))], manifest, ['01 - INTRO.mp3', '04 - Other.mp3']);
  assert.equal(plan.items[0].action, 'invalid');
  assert.match(plan.items[0].reason, /already uses/);
  assert.equal(plan.notes.length, 1);
  assert.match(plan.notes[0], /01 - INTRO.mp3/);
  assert.equal(manifest.tracks[ID(1)].file, '01 - Intro.mp3');
});

test('a blocked rename leaves its old name unavailable for adoption', () => {
  // The file in the way belongs to another playlist's track, so title matching cannot take it either.
  const manifest = manifestOf({
    [ID(1)]: { file: '01 - Song.mp3' },
    [ID(3)]: { file: '02 - Song.mp3', source: OTHER },
  });
  const plan = planDownloads([entry(1, 'Song', ID(2)), entry(2, 'Song', ID(1))], manifest,
    ['01 - Song.mp3', '02 - Song.mp3']);
  assert.deepEqual(plan.items.map((i) => i.action), ['invalid', 'skip']);
  assert.equal(plan.items[1].keptName, '01 - Song.mp3');
});

test('a file in the way that nobody owns is recognized by its title, not the blocked old name', () => {
  const manifest = manifestOf({ [ID(1)]: { file: '01 - Song.mp3' } });
  const plan = planDownloads([entry(1, 'Song', ID(2)), entry(2, 'Song', ID(1))], manifest,
    ['01 - Song.mp3', '02 - Song.mp3']);
  assert.deepEqual(plan.items.map((i) => [i.action, i.keptName]),
    [['skip', '02 - Song.mp3'], ['skip', '01 - Song.mp3']]);
});

test('prototype keys survive a manifest round trip and cannot shadow track lookups', () => {
  const empty = noManifest();
  assert.equal(planDownloads([entry(1, 'A', 'constructor')], empty, []).items[0].action, 'download');
  empty.tracks.__proto__ = { file: '02 - B.mp3' };
  empty.tracks.constructor = { file: '01 - A.mp3' };
  const parsed = parseManifest(JSON.stringify(empty));
  assert.equal(Object.getPrototypeOf(parsed.tracks), null);
  assert.equal(parsed.tracks.__proto__.file, '02 - B.mp3');
  assert.equal(parsed.tracks.constructor.file, '01 - A.mp3');
});

test('only the first manifest owner of a file survives case-insensitive deduplication', () => {
  const manifest = manifestOf({
    [ID(1)]: { file: '01 - A.mp3' }, [ID(2)]: { file: '01 - a.MP3' },
  });
  assert.deepEqual(Object.keys(manifest.tracks), [ID(1)]);
  const plan = planDownloads([entry(1, 'A'), entry(2, 'B')], manifest, ['01 - A.mp3']);
  assert.deepEqual(plan.items.map((i) => i.action), ['skip', 'download']);
});

test('project folders keep both names during a same-title swap and explain once', () => {
  const files = ['01 - Song.mp3', '02 - Song.mp3'];
  const manifest = manifestOf({ [ID(1)]: { file: files[0] }, [ID(2)]: { file: files[1] } });
  const entries = [entry(1, 'Song', ID(2)), entry(2, 'Song', ID(1))];
  const swap = planDownloads(entries, manifest, files);
  assert.deepEqual(swap.items.map((i) => [i.action, i.from]), [['rename', files[1]], ['rename', files[0]]]);
  const plan = planDownloads(entries, manifest, files, undefined, { project: true, source: SOURCE });
  assert.deepEqual(plan.items.map((i) => [i.action, i.keptName]), [['skip', files[1]], ['skip', files[0]]]);
  assert.equal(plan.notes.length, 1);
  assert.match(plan.notes[0], /2 existing files.*project/);
});

test('other and unrecorded playlists protect their files, including occupied targets', () => {
  for (const source of [SOURCE, undefined]) {
    const manifest = parseManifest(JSON.stringify({ source, tracks: { [ID(1)]: { file: '01 - Song.mp3' } } }));
    const plan = planDownloads([entry(1, 'Song', ID(2)), entry(2, 'Song', ID(1)), entry(3, 'New')],
      manifest, ['01 - Song.mp3'], undefined, { source: OTHER });
    assert.deepEqual(plan.items.map((i) => i.action), ['invalid', 'skip', 'download']);
    assert.equal(plan.items[1].keptName, '01 - Song.mp3');
    assert.match(plan.notes[0], /playlist/);
  }
});

// ---- yt-dlp output --------------------------------------------------------

test('progress lines from our template are parsed', () => {
  assert.match(PROGRESS_TEMPLATE, /^download:KSSP\|/);
  assert.deepEqual(parseProgressLine('KSSP|downloading|524288|1048576|NA'), {
    kind: 'download',
    status: 'downloading',
    percent: 50,
  });
  // total unknown: fall back to the estimate
  assert.equal(parseProgressLine('KSSP|downloading|250|NA|1000.0').percent, 25);
  assert.equal(parseProgressLine('KSSP|downloading|250|NA|NA').percent, null);
  assert.equal(parseProgressLine('KSSP|finished|1048576|1048576|NA').percent, 100);
  assert.equal(parseProgressLine('KSSP|downloading|2000|1000|NA').percent, 100); // clamped
  assert.equal(parseProgressLine('  KSSP|downloading|1|4|NA\r').percent, 25);
  assert.deepEqual(parseProgressLine('KSSPP|started|ExtractAudio'), {
    kind: 'postprocess',
    status: 'started',
    percent: null,
    postprocessor: 'ExtractAudio',
  });
  assert.equal(parseProgressLine('[download] Destination: x.webm'), null);
  assert.equal(parseProgressLine(''), null);
});

test('yt-dlp errors become human-readable reasons', () => {
  const reason = (text) => classifyError(text).reason;
  assert.equal(
    reason('ERROR: [youtube] abc: Private video. Sign in if you\'ve been granted access to this video'),
    'Private video'
  );
  assert.match(
    reason('ERROR: [youtube] CQuzUMxrvc4: Video unavailable. This video is no longer available because the YouTube account associated with this video has been terminated.'),
    /unavailable/i
  );
  assert.match(
    reason('ERROR: [youtube] x: Video unavailable. The uploader has not made this video available in your country'),
    /region/
  );
  assert.match(reason('ERROR: [youtube] x: Sign in to confirm your age. This video may be inappropriate for some users.'), /Age-restricted/);
  assert.match(reason('ERROR: [youtube] x: Sign in to confirm you’re not a bot.'), /bot check/);
  assert.match(reason('ERROR: [youtube] x: Join this channel to get access to members-only content'), /Members-only/);
  assert.match(reason('ERROR: [youtube:tab] PLx: The playlist does not exist.'), /does not exist/);

  const net = classifyError('ERROR: [youtube] x: Unable to download webpage: [Errno 11001] getaddrinfo failed');
  assert.equal(net.network, true);
  assert.equal(net.stale, false);

  const stale = classifyError('WARNING: nsig extraction failed\nERROR: [youtube] x: Requested format is not available');
  assert.equal(stale.stale, true);
  assert.match(stale.reason, /out of date/);

  // an old yt-dlp that lacks options we pass is "stale" too, so it gets auto-updated
  assert.equal(classifyError('Usage: yt-dlp.exe [OPTIONS] URL [URL...]\n\nyt-dlp.exe: error: no such option: --no-js-runtimes').stale, true);

  // unknown errors fall back to yt-dlp's own last error line, without the noise
  assert.equal(
    reason('WARNING: something\nERROR: [youtube] X5N47_SZ_dE: A brand new kind of failure'),
    'A brand new kind of failure'
  );
  assert.ok(reason('').length > 0);
});

// ---- checksums + summary --------------------------------------------------

test('checksum lookup matches the exact file name only', () => {
  const sums = [
    `${'a'.repeat(64)}  yt-dlp`,
    `${'B'.repeat(64)}  yt-dlp.exe`,
    `${'c'.repeat(64)} *yt-dlp_x86.exe`,
    'garbage line',
  ].join('\n');
  assert.equal(findChecksum(sums, 'yt-dlp.exe'), 'b'.repeat(64));
  assert.equal(findChecksum(sums, 'yt-dlp_x86.exe'), 'c'.repeat(64));
  assert.equal(findChecksum(sums, 'yt-dlp_arm64.exe'), null);
  assert.equal(findChecksum('', 'yt-dlp.exe'), null);
});

test('summary line counts each outcome', () => {
  const t = (status) => ({ index: 1, id: 'x', title: 't', fileName: 'f', status });
  assert.equal(
    summarize([t('downloaded'), t('downloaded'), t('skipped'), t('renamed'), t('failed')]),
    'Finished: 2 downloaded, 1 already in the folder, 1 renamed to the new order, 1 failed.'
  );
  assert.equal(summarize([t('downloaded'), t('pending')], true), 'Cancelled: 1 downloaded, 0 failed, 1 not attempted.');
});

// ---- Local filesystem and orchestration, with no external tools -----------

function scratch(t) {
  const root = path.join(tmpdir(), 'kss-fix');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'playlist-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function seed(dir, tracks) {
  fs.writeFileSync(path.join(dir, core.MANIFEST_NAME), JSON.stringify(manifestOf(tracks)));
}

const readManifest = (dir) => parseManifest(readFileSync(path.join(dir, core.MANIFEST_NAME), 'utf8'));
const song = (index) => buildFileName(index, 2, 'Song');
const songs = (...ids) => ids.map((id, i) => entry(i + 1, 'Song', ID(id)));

async function runOffline(dir, entries, { url = SOURCE, simulate } = {}) {
  const downloader = new PlaylistDownloader({ toolsDir: dir, electronExecPath: '', emit() {} });
  downloader.state = { tracks: [], notes: [] };
  downloader.resolveJsRuntime = async () => {};
  downloader.listWithRefresh = async (tools) => ({ tools, playlist: { title: 'Test', entries } });
  downloader.runYtDlp = async (_tools, args, options) => {
    const id = new URL(args.at(-1)).searchParams.get('v');
    const result = simulate?.(options, id);
    if (result) return result;
    fs.writeFileSync(path.join(options.cwd, `${id}.mp3`), id);
    return { code: 0, timedOut: false };
  };
  await downloader.run(url, dir);
  return downloader.getState();
}

test('destination checks reject reserved segments and excessive length before creating folders', (t) => {
  const dir = scratch(t);
  for (const segment of ['NUL', 'nul.txt', 'Aux .mp3', 'Com1', 'LPT²', 'CONOUT$']) {
    assert.match(validateDestinationPath(path.join(dir, segment, 'more')).error, /reserved/);
  }
  assert.equal(validateDestinationPath(path.join(dir, 'concert', 'auxiliary')).ok, true);
  const long = path.join(dir, 'new', 'x'.repeat(220));
  assert.match(validateDestination(long).error, /too long/);
  assert.equal(fs.existsSync(path.join(dir, 'new')), false);
});

test('a project marker in the folder or its parent preserves file contents and names', async (t) => {
  for (const parent of [false, true]) {
    const root = scratch(t);
    const dir = path.join(root, 'audio');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(parent ? root : dir, 'show.kshow.json'), '{}');
    seed(dir, { [ID(1)]: { file: song(1) } });
    fs.writeFileSync(path.join(dir, song(1)), 'original');
    const state = await runOffline(dir, songs(2, 1));
    assert.deepEqual(state.tracks.map((track) => track.status), ['failed', 'skipped']);
    assert.equal(state.tracks[1].fileName, song(1));
    assert.match(state.notes[0], /project/);
    assert.equal(readFileSync(path.join(dir, song(1)), 'utf8'), 'original');
    assert.equal(readManifest(dir).tracks[ID(2)], undefined);
  }
});

test('mixed playlists keep ownership across runs and report only their own removed files', async (t) => {
  const dir = scratch(t);
  await runOffline(dir, songs(1, 2));
  const second = await runOffline(dir, songs(3, 1, 4), { url: OTHER });
  assert.deepEqual(second.tracks.map((track) => track.status), ['failed', 'skipped', 'downloaded']);
  assert.equal(second.notes.length, 1);
  const first = await runOffline(dir, songs(1));
  assert.equal(first.notes.length, 1);
  assert.ok(first.notes[0].includes(song(2)));
  const manifest = readManifest(dir);
  assert.equal(manifest.source, SOURCE);
  assert.equal(manifest.tracks[ID(1)].source, SOURCE);
  assert.equal(manifest.tracks[ID(2)].file, song(2));
  assert.equal(manifest.tracks[ID(4)].source, OTHER);
  assert.equal(readFileSync(path.join(dir, song(2)), 'utf8'), ID(2));
});

test('same-title chain and three-way cycle move the correct bytes to every position', async (t) => {
  for (const order of [[3, 1, 2], [2, 3, 1]]) {
    const dir = scratch(t);
    await runOffline(dir, order[0] === 3 ? songs(1, 2) : songs(1, 2, 3));
    const state = await runOffline(dir, songs(...order));
    assert.deepEqual(state.tracks.map((track) => track.status),
      [order[0] === 3 ? 'downloaded' : 'renamed', 'renamed', 'renamed']);
    for (const [i, id] of order.entries()) {
      assert.equal(readFileSync(path.join(dir, song(i + 1)), 'utf8'), ID(id));
      assert.equal(readManifest(dir).tracks[ID(id)].file, song(i + 1));
    }
  }
});

test('a locked rename blocks a queued download before yt-dlp starts', async (t) => {
  const dir = scratch(t);
  await runOffline(dir, songs(1));
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (from === path.join(dir, song(1))) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    rename(from, to);
  });
  let calls = 0;
  const state = await runOffline(dir, songs(2, 1), { simulate() { calls++; } });
  assert.equal(calls, 0);
  assert.deepEqual(state.tracks.map((track) => track.status), ['failed', 'skipped']);
  assert.match(state.tracks[0].reason, /already uses/);
  assert.equal(readFileSync(path.join(dir, song(1)), 'utf8'), ID(1));
});

test('ENOENT during staging schedules a real download instead of a nonexistent skip', async (t) => {
  const dir = scratch(t);
  await runOffline(dir, songs(1));
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (from === path.join(dir, song(1))) rename(from, path.join(dir, 'moved.mp3'));
    rename(from, to);
  });
  const state = await runOffline(dir, songs(2, 1));
  assert.deepEqual(state.tracks.map((track) => track.status), ['downloaded', 'downloaded']);
  assert.equal(readFileSync(path.join(dir, song(2)), 'utf8'), ID(1));
});

test('a new file appearing during download survives, as do other runs’ temp files', async (t) => {
  const dir = scratch(t);
  const other = path.join(dir, '.kohada-download-tmp');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'partial'), 'working');
  let temp;
  const state = await runOffline(dir, songs(1), { simulate({ cwd }) {
    temp = cwd;
    fs.writeFileSync(path.join(dir, song(1)), 'another file');
  } });
  assert.equal(state.tracks[0].status, 'failed');
  assert.match(state.tracks[0].reason, /already uses/);
  assert.equal(readFileSync(path.join(dir, song(1)), 'utf8'), 'another file');
  assert.equal(readFileSync(path.join(other, 'partial'), 'utf8'), 'working');
  assert.equal(fs.existsSync(temp), false);
});

test('conversion stalls get a longer limit and do not trip the network circuit breaker', async (t) => {
  const state = await runOffline(scratch(t), songs(1, 2, 3, 4), { simulate({ onLine, stallMs }, id) {
    if (id === ID(4)) return;
    const before = stallMs();
    onLine('KSSPP|started|ExtractAudio');
    assert.ok(stallMs() > before);
    return { timedOut: true };
  } });
  assert.deepEqual(state.tracks.map((track) => track.status), ['failed', 'failed', 'failed', 'downloaded']);
  assert.match(state.tracks[0].reason, /conversion timed out/);
});

test('a blocked rollback never overwrites the track now occupying the old name', async (t) => {
  const dir = scratch(t);
  await runOffline(dir, songs(1, 2));
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === path.join(dir, song(2))) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    rename(from, to);
  });
  const state = await runOffline(dir, songs(2, 1));
  const staged = readManifest(dir).tracks[ID(1)].file;
  assert.match(staged, /^~kohada-rename-/);
  assert.ok(state.notes.some((note) => note.includes(staged)));
  assert.equal(readFileSync(path.join(dir, song(1)), 'utf8'), ID(2));
  assert.equal(readFileSync(path.join(dir, staged), 'utf8'), ID(1));
});

test('an interrupted first pass recovers both owners even after the playlist changes', async (t) => {
  const dir = scratch(t);
  const a = '~kohada-rename-abc-2.mp3';
  const b = '~kohada-rename-abc-1.mp3';
  seed(dir, { [ID(1)]: { file: song(1), target: a }, [ID(2)]: { file: song(2), target: b } });
  fs.writeFileSync(path.join(dir, a), 'one');
  fs.writeFileSync(path.join(dir, b), 'two');
  const state = await runOffline(dir, songs(1, 2));
  assert.deepEqual(state.tracks.map((track) => track.status), ['renamed', 'renamed']);
  assert.equal(readFileSync(path.join(dir, song(1)), 'utf8'), 'one');
  assert.equal(readFileSync(path.join(dir, song(2)), 'utf8'), 'two');
  assert.deepEqual(state.notes, []);
});

test('interrupted rename passes resolve staged and already moved files by ownership', async (t) => {
  const dir = scratch(t);
  const a = '~kohada-rename-abc-2.mp3';
  const b = '~kohada-rename-abc-1.mp3';
  seed(dir, { [ID(1)]: { file: a, target: song(2) }, [ID(2)]: { file: b, target: song(1) } });
  fs.writeFileSync(path.join(dir, a), 'one');
  fs.writeFileSync(path.join(dir, song(1)), 'two');
  const state = await runOffline(dir, songs(2, 1));
  assert.deepEqual(state.tracks.map((track) => track.status), ['skipped', 'renamed']);
  assert.equal(readFileSync(path.join(dir, song(2)), 'utf8'), 'one');
  assert.equal(readFileSync(path.join(dir, song(1)), 'utf8'), 'two');
  assert.deepEqual(state.notes, []);
});

test('a unique legacy stage is recovered and an ambiguous leftover is listed untouched', async (t) => {
  const dir = scratch(t);
  const legacy = '~kohada-rename-123-456-1.mp3';
  seed(dir, { [ID(1)]: { file: song(2) } });
  fs.writeFileSync(path.join(dir, legacy), 'one');
  await runOffline(dir, songs(1));
  assert.equal(readFileSync(path.join(dir, song(1)), 'utf8'), 'one');
  fs.writeFileSync(path.join(dir, legacy), 'unknown');
  const state = await runOffline(dir, songs(1));
  assert.ok(state.notes.some((note) => note.includes(legacy)));
  assert.equal(readFileSync(path.join(dir, legacy), 'utf8'), 'unknown');
});

test('an unmarked ffmpeg directory cannot be replaced', (t) => {
  const dir = path.join(scratch(t), 'ffmpeg');
  tools.checkFfmpegDestination(dir);
  fs.mkdirSync(dir);
  assert.throws(() => tools.checkFfmpegDestination(dir), /not marked/);
});

test('a pre-cancelled version probe stops before considering another tool', async () => {
  await assert.rejects(tools.ytDlpVersion('unused', AbortSignal.abort()), tools.CancelledError);
});

test('ZIP extraction stops before writing inflated bytes past the declared size', async (t) => {
  const dir = scratch(t);
  const zip = path.join(dir, 'fixture.zip');
  const data = deflateRawSync(Buffer.alloc(128 * 1024));
  const local = Buffer.alloc(31);
  const central = Buffer.alloc(47);
  const end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(10, 22);
  local.writeUInt16LE(1, 26);
  local.write('x', 30);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(10, 24);
  central.writeUInt16LE(1, 28);
  central.write('x', 46);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length + data.length, 16);
  fs.writeFileSync(zip, Buffer.concat([local, data, central, end]));
  await assert.rejects(tools.extractZip(zip, dir, (name) => name), /exceeds its declared size/);
  assert.ok(fs.statSync(path.join(dir, 'x')).size <= 10);
});
