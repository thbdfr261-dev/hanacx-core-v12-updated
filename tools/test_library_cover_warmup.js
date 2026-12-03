const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../app/src/main/assets/js/features/library-cover-warmup.js'), 'utf8');
const track = {
  id: 41,
  title: 'filename title',
  artist: 'Local Audio File',
  album: 'Imported Storage',
  isFile: true,
  _nativeSaf: true,
  fileName: 'with-art.flac',
  fileSize: 1024,
  fileUrl: 'https://appassets.androidplatform.net/saf/with-art.flac%7C1024',
  _folderPath: 'Music/Album',
  mimeType: 'audio/flac'
};
const state = { songs: [track], activeTrackIndex: 0, currentTab: 'library', customCovers: {}, persistedArtworkByTrackKey: {} };
const writes = [];
const persisted = new Map();
let onlineLookups = 0;
let rangeReads = 0;
let flakyFailFirstRange = true;
let rendered = 0;
const context = {
  state,
  window: {
    AURA_MEDIA_DB: {
      get: async (store, key) => persisted.get(store + '|' + key),
      put: async (store, key, value) => { writes.push([store, key, value]); persisted.set(store + '|' + key, value); return true; }
    },
    setInterval: () => 1,
    importNativeLibrary: async () => ({ added: 0 })
  },
  getTrackArtwork: t => state.customCovers[String(t.id)] || t.artworkUrl || state.persistedArtworkByTrackKey[t.artworkKey] || '',
  getTrackArtworkKey: t => [t.title, t.artist, t.album].join('::'),
  readLocalAudioMetadata: async file => file.name === 'with-art.flac'
    ? { title: 'Tagged title', artist: 'Tagged artist', album: 'Tagged album', lyrics: '', artworkBlob: new Blob(['cover-bytes'], { type: 'image/jpeg' }) }
    : file.name === 'flaky.flac'
      ? { title: 'Recovered title', artist: 'Recovered artist', album: 'Recovered album', lyrics: '', artworkBlob: new Blob(['recovered-cover'], { type: 'image/jpeg' }) }
      : { title: '', artist: '', album: '', lyrics: '', artworkBlob: null },
  lookupTrackArtwork: async () => { onlineLookups++; },
  renderApp: () => { rendered++; },
  syncMiniPlayerCover: () => {},
  syncNowPlayingCover: () => {},
  File: class MockFile {
    constructor(parts, name, options) {
      this.parts = parts;
      this.name = name;
      this.type = options && options.type || '';
      this.size = parts.reduce((sum, part) => sum + (part.size || 0), 0);
    }
  },
  URL: { createObjectURL: () => 'blob:embedded-cover' },
  fetch: async (url, options) => {
    rangeReads++;
    if (String(url).includes('/flaky.flac') && flakyFailFirstRange) {
      flakyFailFirstRange = false;
      return { status: 503, headers: { get: () => null }, body: null };
    }
    const range = options.headers.Range;
    const match = /^bytes=(\d+)-(\d+)$/.exec(range);
    const start = Number(match[1]), end = Number(match[2]);
    return {
      status: 206,
      headers: { get: name => name === 'Content-Range' ? 'bytes ' + start + '-' + end + '/1024' : null },
      blob: async () => new Blob(['x'.repeat(end - start + 1)])
    };
  },
  setTimeout: (fn, ms) => ms === 60 ? setTimeout(fn, 0) : 1,
  setInterval: () => 1,
  clearTimeout: () => {},
  clearInterval: () => {},
  Promise, Set, String, Number, Math, Array, JSON, Blob
};
context.window.window = context.window;
vm.createContext(context);
vm.runInContext(source, context, { filename: 'library-cover-warmup.js' });

(async () => {
  await context.window.warmLibraryCovers();
  assert.equal(track.title, 'Tagged title', 'embedded tags hydrate the SAF library row before online fallback');
  assert.equal(track.artworkUrl, 'blob:embedded-cover', 'embedded cover is attached to the track');
  assert.ok(state.persistedArtworkByTrackKey['Tagged title::Tagged artist::Tagged album'], 'cover is indexed by the stable metadata key');
  assert.ok(writes.some(row => String(row[1]).startsWith('trackMeta_')), 'tags are persisted under stable SAF file identity');
  assert.ok(writes.some(row => String(row[1]).startsWith('coverMeta_')), 'embedded cover is persisted under stable metadata key');
  assert.equal(onlineLookups, 0, 'online lookup is skipped when embedded artwork exists');

  // Simulate app restart: transient library IDs change, but the same SAF file identity is stable.
  const readsAfterFirstWarm = rangeReads;
  state.persistedArtworkByTrackKey = {};
  const reopened = { ...track, id: 99, title: 'with-art', artist: 'Local Audio File',
    album: 'Imported Storage', artworkUrl: '', artworkKey: '', _metadataCacheChecked: false };
  state.songs.push(reopened);
  await context.window.hxWarmLibraryTrack(reopened);
  assert.equal(reopened.title, 'Tagged title', 'metadata cache restores tags without reparsing audio');
  assert.equal(reopened.artist, 'Tagged artist');
  assert.equal(reopened.artworkUrl, 'blob:embedded-cover', 'cached artwork restores after app restart');
  assert.equal(rangeReads, readsAfterFirstWarm, 'reopened track does not fetch audio ranges again');
  assert.equal(onlineLookups, 0, 'cached artwork avoids another online lookup');

  // A transient SAF error must not permanently mark metadata as checked.
  const flaky = { ...track, id: 44, title: 'flaky', artist: 'Local Audio File', album: 'Imported Storage',
    fileName: 'flaky.flac', fileUrl: 'https://appassets.androidplatform.net/saf/flaky.flac%7C1024',
    artworkUrl: '', artworkKey: '', _metadataCacheChecked: false };
  state.songs.push(flaky);
  await context.window.hxWarmLibraryTrack(flaky);
  assert.equal(flaky._metadataCacheChecked, false, 'failed Range read remains retryable');
  const readsAfterTransientFailure = rangeReads;
  await context.window.hxWarmLibraryTrack(flaky);
  assert.equal(flaky._metadataCacheChecked, true, 'successful retry marks metadata checked');
  assert.equal(flaky.title, 'Recovered title');
  assert.equal(flaky.artworkUrl, 'blob:embedded-cover');
  assert.ok(rangeReads > readsAfterTransientFailure, 'warm-up retries SAF after a transient Range failure');

  const withoutArt = { ...track, id: 42, title: 'No art', artist: 'Local Audio File', album: 'Imported Storage',
    fileName: 'without-art.flac', fileUrl: 'https://appassets.androidplatform.net/saf/without-art.flac%7C1024',
    _folderPath: 'Music/Album', artworkUrl: '', artworkKey: '', _nativeSaf: true };
  state.songs.push(withoutArt);
  await context.window.warmLibraryCovers();
  assert.equal(onlineLookups, 2, 'online lookup remains a fallback after the transient failure and for tracks without embedded art');
  console.log('PASS  SAF library warm-up: persistent tags/cover across regenerated IDs, bounded range, online fallback');
})().catch(error => { console.error(error); process.exitCode = 1; });
