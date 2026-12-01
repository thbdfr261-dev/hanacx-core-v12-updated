    /* adaptive layout helper.
 Layout itself is pure CSS (see " ADAPTIVE LAYOUT"). This only (1) tags <html> with the current
 device class for debugging / future CSS and (2) keeps the draggable radio window and PiP orb on
 screen after a resize or device rotation. */
    (function () {
      const root = document.documentElement;
      const railQuery = window.matchMedia('(min-width: 1024px) and (min-height: 320px), (min-width: 641px) and (max-height: 520px)');
      let raf = 0;

      function clampFloating() {
        const win = document.getElementById('radio-floating-window');
        if (win && !win.classList.contains('hidden') && win.style.transform === 'none') {
          const r = win.getBoundingClientRect();
          win.style.left = Math.max(8, Math.min(window.innerWidth - r.width - 8, r.left)) + 'px';
          win.style.top = Math.max(56, Math.min(window.innerHeight - 140, r.top)) + 'px';
        }
        const orb = document.getElementById('radio-minimized-pill');
        if (orb && !orb.classList.contains('hidden') && orb.style.left) {
          const r = orb.getBoundingClientRect();
          orb.style.left = Math.max(8, Math.min(window.innerWidth - r.width - 8, r.left)) + 'px';
          orb.style.top = Math.max(56, Math.min(window.innerHeight - r.height - 24, r.top)) + 'px';
        }
      }

      function classify() {
        raf = 0;
        const w = window.innerWidth, h = window.innerHeight;
        root.dataset.device = w >= 1440 ? 'desktop' : w >= 1024 ? 'laptop' : w >= 641 ? 'tablet' : 'phone';
        root.dataset.nav = railQuery.matches ? 'rail' : 'bottom';
        root.dataset.orient = w >= h ? 'landscape' : 'portrait';
        clampFloating();
        /* Redraw the Sound Lab canvases at their new size right away (they also self-resize in their own loops). */
        try {
          if (typeof drawSpectrumAndCurveCanvas === 'function') drawSpectrumAndCurveCanvas();
          if (typeof drawGoniometerCanvas === 'function') drawGoniometerCanvas();
        } catch (e) { /* canvases are optional */ }
      }
      function schedule() { if (!raf) raf = requestAnimationFrame(classify); }

      window.addEventListener('resize', schedule, { passive: true });
      window.addEventListener('orientationchange', schedule);
      classify();
    })();
