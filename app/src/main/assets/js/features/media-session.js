    /* Media Session: lock-screen / headset / notification controls (Android WebView + browsers) */
    (function () {
      if (!('mediaSession' in navigator)) return;
      const ms = navigator.mediaSession;
      const safe = f => { try { f(); } catch (_) {} };
      const set = (a, f) => { try { ms.setActionHandler(a, () => safe(f)); } catch (_) {} };
      set('play', () => { if (!state.isPlaying) togglePlayPause(); });
      set('pause', () => { if (state.isPlaying) togglePlayPause(); });
      set('nexttrack', () => nextTrack());
      set('previoustrack', () => prevTrack());
      let last = '';
      setInterval(() => safe(() => {
        const tr = (state.songs && state.songs[state.activeTrackIndex]) || {};
        const key = [tr.title, tr.artist, tr.album].join('|');
        if (key !== last) {
          last = key;
          ms.metadata = new MediaMetadata({ title: String(tr.title || 'AURA OS'), artist: String(tr.artist || 'HANAC-X'), album: String(tr.album || 'SOUND LAB') });
        }
        ms.playbackState = state.isPlaying ? 'playing' : 'paused';
      }), 1000);
    })();

    // ---- Android Foreground Service: keep audio alive when the screen turns off ----
    (function () {
      let plugin = null;
      try {
        const C = window.Capacitor;
        if (C && C.isNativePlatform && C.isNativePlatform() && C.registerPlugin) plugin = C.registerPlugin('AuraService');
      } catch (_) {}
      if (!plugin) return; // browser / PWA: nothing to do
      let running = false, lastKey = '', idle = 0, busy = false;
      setInterval(async () => {
        if (busy) return;
        try {
          const playing = !!(state && state.isPlaying);
          if (playing) {
            idle = 0;
            let title = 'AURA OS';
            let text = 'HANAC-X Sound Lab';
            if (state.sourceType === 'stream' && state.radio && state.radio.activeStation) {
              title = state.radio.activeStation.name || title;
              text = 'LIVE RADIO';
            } else {
              const tr = (state.songs && state.songs[state.activeTrackIndex]) || {};
              title = tr.title || title;
              text = tr.artist || text;
            }
            const key = title + '|' + text;
            if (!running || key !== lastKey) {
              busy = true;
              await plugin.start({ title: String(title), text: String(text) });
              running = true; lastKey = key;
            }
          } else if (running && ++idle >= 3) {
            busy = true;
            await plugin.stop();
            running = false; lastKey = '';
          }
        } catch (_) { /* permission denied or service unavailable: keep app working */ }
        busy = false;
      }, 1500);
    })();
