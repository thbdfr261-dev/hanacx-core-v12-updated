/* HANAC-X library cover warm-up.
 * Uses the existing bounded metadata parser and the app's Range-capable SAF endpoint.
 * It never downloads a whole audio file and never touches the playback transport.
 */
(function () {
  'use strict';

  var HEAD_BYTES = 2 * 1024 * 1024;
  var triedEmbedded = new Set();
  var running = false;
  var again = false;
  var renderTimer = 0;

  function hasArtwork(track) {
    try { return !!getTrackArtwork(track); } catch (_) { return true; }
  }

  function scheduleRender(track, options) {
    try {
      var current = state.songs[state.activeTrackIndex];
      if (track && current && String(current.id) === String(track.id)) {
        if (typeof syncMiniPlayerCover === 'function') syncMiniPlayerCover();
        if (typeof syncNowPlayingCover === 'function') syncNowPlayingCover();
      }
    } catch (_) {}

    // Artwork and metadata arrive asynchronously. Patch the affected Library row/card
    // instead of destroying and rebuilding the whole page (which used to drop focus/scroll).
    try {
      if (track && typeof window.refreshLibraryTrackUi === 'function' &&
          window.refreshLibraryTrackUi(track, !!(options && options.metadataChanged))) return;
    } catch (_) {}

    // Compatibility fallback for builds where the targeted UI helper is not loaded.
    if (renderTimer) return;
    renderTimer = setTimeout(function () {
      renderTimer = 0;
      try { if (state.currentTab === 'library') renderApp(); } catch (_) {}
    }, 1200);
  }

  function metadataStorageKey(track) {
    return 'trackMeta_' + encodeURIComponent([
      track && track._folderPath || '',
      track && track.fileName || '',
      Number(track && track.fileSize) || 0
    ].join('|'));
  }

  async function persistTrackMetadata(track) {
    var db = window.AURA_MEDIA_DB;
    if (!track || !track._nativeSaf || !db || typeof db.put !== 'function') return false;
    return db.put('images', metadataStorageKey(track), {
      title: String(track.title || ''),
      artist: String(track.artist || ''),
      album: String(track.album || ''),
      durSec: Number(track.durSec) || 0,
      lyrics: String(track._embeddedLyrics || '').slice(0, 200000),
      artworkKey: String(track.artworkKey || getTrackArtworkKey(track) || '')
    });
  }

  async function restoreTrackMetadata(track) {
    var db = window.AURA_MEDIA_DB;
    if (!track || !track._nativeSaf || track._metadataCacheChecked || !db || typeof db.get !== 'function') return false;
    try {
      var value = await db.get('images', metadataStorageKey(track));
      if (!value || typeof value !== 'object') return false;
      if (value.title) track.title = value.title;
      if (value.artist) track.artist = value.artist;
      if (value.album) track.album = value.album;
      if (Number(value.durSec) > 0) track.durSec = Number(value.durSec);
      if (value.lyrics) track._embeddedLyrics = String(value.lyrics).slice(0, 200000);
      track.artworkKey = value.artworkKey || getTrackArtworkKey(track);
      track._metadataCacheChecked = true;

      var stableKey = track.artworkKey;
      var cached = state.persistedArtworkByTrackKey && state.persistedArtworkByTrackKey[stableKey];
      if (!cached) {
        cached = await db.get('images', 'coverMeta_' + encodeURIComponent(stableKey));
        if (!cached) cached = await db.get('images', 'coverMetaUrl_' + encodeURIComponent(stableKey));
      }
      if (cached instanceof Blob) cached = URL.createObjectURL(cached);
      if (typeof cached === 'string' && cached) {
        track.artworkUrl = cached;
        state.customCovers[String(track.id)] = cached;
        state.persistedArtworkByTrackKey[stableKey] = cached;
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  async function readRange(track, start) {
    var size = Number(track.fileSize) || 0;
    if (size <= 0 || start < 0 || start >= size) return null;
    var end = Math.min(size - 1, start + HEAD_BYTES - 1);
    var response = await fetch(track.fileUrl, {
      headers: { Range: 'bytes=' + start + '-' + end },
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer'
    });
    if (response.status !== 206) {
      try { if (response.body) response.body.cancel(); } catch (_) {}
      return null;
    }
    var contentRange = '';
    try { contentRange = response.headers.get('Content-Range') || ''; } catch (_) {}
    var match = /^bytes\s+(\d+)-(\d+)\/(?:\d+|\*)$/i.exec(contentRange);
    if (!match || Number(match[1]) !== start || Number(match[2]) > end) {
      try { if (response.body) response.body.cancel(); } catch (_) {}
      return null;
    }
    var blob = await response.blob();
    if (!blob || !blob.size || blob.size > HEAD_BYTES || blob.size !== Number(match[2]) - start + 1) return null;
    return blob;
  }

  async function embeddedFor(track) {
    var result = { artwork: false, changed: false };
    if (!track || !track.isFile || !track._nativeSaf || !track.fileUrl ||
        !/^https:\/\/appassets\.androidplatform\.net\/saf\//i.test(track.fileUrl)) return result;

    var id = String(track.id);
    var attemptKey = id + '|' + track.fileUrl;
    if (triedEmbedded.has(attemptKey)) return result;

    try {
      var head = await readRange(track, 0);
      if (!head) return result;

      var parts = [head];
      var isMp4 = /\.(m4a|mp4)$/i.test(track.fileName || '');
      var size = Number(track.fileSize) || 0;
      if (isMp4 && size > HEAD_BYTES) {
        var tail = await readRange(track, Math.max(0, size - HEAD_BYTES));
        if (tail) parts.push(tail);
      }

      var file = new File(parts, track.fileName || 'track', {
        type: track.mimeType || 'audio/mpeg'
      });
      if (typeof readLocalAudioMetadata !== 'function') return result;
      var meta = await readLocalAudioMetadata(file, HEAD_BYTES);
      if (!meta) return result;

      // A transient SAF/Range failure must remain retryable. Mark the file checked
      // only after a metadata parse actually completed (even if it has no cover).
      triedEmbedded.add(attemptKey);
      track._metadataCacheChecked = true;

      function applyTag(field) {
        var value = typeof meta[field] === 'string' ? meta[field].trim() : '';
        if (value && track[field] !== value) {
          track[field] = value;
          result.changed = true;
        }
      }
      applyTag('title');
      applyTag('artist');
      applyTag('album');
      if (meta.lyrics && !track._embeddedLyrics) {
        track._embeddedLyrics = meta.lyrics;
        result.changed = true;
      }

      var stableKey = getTrackArtworkKey(track);
      track.artworkKey = stableKey;
      await persistTrackMetadata(track);

      var cached = state.persistedArtworkByTrackKey && state.persistedArtworkByTrackKey[stableKey];
      if (cached && !hasArtwork(track)) {
        track.artworkUrl = cached;
        state.customCovers[id] = cached;
        result.artwork = true;
        return result;
      }

      if (!meta.artworkBlob || !meta.artworkBlob.size) return result;
      var objectUrl = URL.createObjectURL(meta.artworkBlob);
      track.artworkUrl = objectUrl;
      state.customCovers[id] = objectUrl;
      if (state.persistedArtworkByTrackKey) state.persistedArtworkByTrackKey[stableKey] = objectUrl;
      try {
        await window.AURA_MEDIA_DB?.put(
          'images',
          'coverMeta_' + encodeURIComponent(stableKey),
          meta.artworkBlob
        );
      } catch (_) {}
      result.artwork = true;
      return result;
    } catch (_) {
      return result;
    }
  }

  async function warmOne(track) {
    if (!track) return;
    var restored = await restoreTrackMetadata(track);
    if (restored) scheduleRender(track, { metadataChanged: true });
    if (!track._metadataCacheChecked) {
      var embedded = await embeddedFor(track);
      if (embedded.changed || embedded.artwork)
        scheduleRender(track, { metadataChanged: embedded.changed });
    }
    if (hasArtwork(track)) return;
    try { await lookupTrackArtwork(track); } catch (_) {}
    if (hasArtwork(track)) scheduleRender(track);
  }

  async function warm() {
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        again = false;
        var songs = Array.isArray(state.songs) ? state.songs : [];
        var todo = songs.filter(function (track) {
          return track && track.id != null &&
            (!hasArtwork(track) || (track._nativeSaf && !track._metadataCacheChecked));
        });
        // Warm the currently selected track and its successor before the rest of the library.
        var activeIndex = Number(state.activeTrackIndex);
        if (Number.isInteger(activeIndex) && activeIndex >= 0 && activeIndex < songs.length) {
          var priority = [];
          if (songs[activeIndex]) priority.push(songs[activeIndex]);
          if (songs[activeIndex + 1]) priority.push(songs[activeIndex + 1]);
          var priorityIds = new Set(priority.map(function (track) { return String(track.id); }));
          todo.sort(function (a, b) {
            var ai = priorityIds.has(String(a.id)) ? priority.findIndex(function (x) { return String(x.id) === String(a.id); }) : 2;
            var bi = priorityIds.has(String(b.id)) ? priority.findIndex(function (x) { return String(x.id) === String(b.id); }) : 2;
            return ai - bi;
          });
        }
        for (var i = 0; i < todo.length; i += 2) {
          await Promise.all([
            warmOne(todo[i]),
            todo[i + 1] ? warmOne(todo[i + 1]) : Promise.resolve()
          ]);
          await new Promise(function (resolve) { setTimeout(resolve, 60); });
        }
      } while (again);
    } finally {
      running = false;
    }
  }

  window.warmLibraryCovers = warm;
  window.hxWarmLibraryTrack = warmOne;

  // ImportNativeLibrary is defined by folder-scan-lyrics-import.js immediately before this file.
  var oldImport = window.importNativeLibrary;
  if (typeof oldImport === 'function' && !oldImport.__hxCoverWarmupWrapped) {
    var wrappedImport = async function () {
      var result = await oldImport.apply(this, arguments);
      setTimeout(warm, 300);
      return result;
    };
    wrappedImport.__hxCoverWarmupWrapped = true;
    window.importNativeLibrary = wrappedImport;
  }

  setTimeout(warm, 4000);
  setInterval(function () {
    try { if (state.currentTab === 'library') warm(); } catch (_) {}
  }, 20000);
})();