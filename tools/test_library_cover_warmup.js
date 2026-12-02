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
  mimeType: 'audio/flac'
};
const state = { songs: [track], activeTrackIndex: 0, currentTab: 'library', customCovers: {}, persistedArtworkByTrackKey: {} };
const writes = [];
let onlineLookups = 0;
let rendered = 0;
const context = {
  state,
  window: {
    AURA_MEDIA_DB: { put: async (...args) => { writes.push(args); return true; } },
    setInterval: () => 1,
    importNativeLibrary: async () => ({ added: 0 })
  },
  getTrackArtwork: t => state.customCovers[String(t.id)] || t.artworkUrl || state.persistedArtworkByTrackKey[t.artworkKey] || '',
  getTrackArtworkKey: t => [t.title, t.artist, t.album].join('::'),
  readLocalAudioMetadata: async file => file.name === 'with-art.flac'
    ? { title: 'Tagged title', artist: 'Tagged artist', album: 'Tagged album', lyrics: '', artworkBlob: new Blob(['cover-bytes'], { type: 'image/jpeg' }) }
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
  assert.equal(writes.length, 1, 'embedded art is persisted to IndexedDB');
  assert.equal(onlineLookups, 0, 'online lookup is skipped when embedded artwork exists');

  const withoutArt = { ...track, id: 42, title: 'No art', artist: 'Local Audio File', album: 'Imported Storage',
    fileName: 'without-art.flac', fileUrl: 'https://appassets.androidplatform.net/saf/without-art.flac%7C1024',
    artworkUrl: '', artworkKey: '', _nativeSaf: true };
  state.songs.push(withoutArt);
  await context.window.warmLibraryCovers();
  assert.equal(onlineLookups, 1, 'iTunes lookup remains the fallback when no embedded image exists');
  console.log('PASS  SAF library cover warm-up: embedded cover, persistent key, bounded range, online fallback');
})().catch(error => { console.error(error); process.exitCode = 1; });
