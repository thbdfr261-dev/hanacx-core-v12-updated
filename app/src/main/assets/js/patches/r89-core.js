/* · cover pixel reader. Online artwork (iTunes etc.) taints the canvas, so colour extraction silently failed.
 Try the image as-is; if the canvas is tainted, reload it once with CORS and tell the colour layers to retry. UI only. */
(function () {
  'use strict';
  var c = document.createElement('canvas'); c.width = c.height = 24;
  var x = c.getContext('2d', { willReadFrequently: true }), cache = {};
  function read(src) { x.clearRect(0, 0, 24, 24); x.drawImage(src, 0, 0, 24, 24); return x.getImageData(0, 0, 24, 24).data; }
  window.hxCoverPixels = function (im) {
    try { return read(im); } catch (e) {}
    var u = im && (im.currentSrc || im.src); if (!u) return null;
    var h = cache[u];
    if (h && h.img) { try { return read(h.img); } catch (e) { return null; } }
    if (!h) {
      h = cache[u] = { img: null }; var n = new Image(); n.crossOrigin = 'anonymous';
      n.onload = function () { h.img = n; try { window.dispatchEvent(new Event('hx-cover-ready')); } catch (_) {} };
      n.onerror = function () {};
      n.src = u;
    }
    return null;
  };
})();
