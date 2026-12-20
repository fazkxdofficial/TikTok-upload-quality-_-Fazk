/* Fazk Uploader — startup sequence.
   Loading 1-100% (1.5s) -> loading.mp4 plays once -> layers page
   -> [X] unlocks after 4s -> app. */
(function () {
  'use strict';

  var LOAD_MS = 1500;     // 1% -> 100%
  var UNLOCK_S = 4;       // seconds before [X] works
  var VIDEO_FALLBACK_MS = 2500; // if the mp4 can't play/end, go on anyway

  var boot = document.getElementById('boot');
  if (!boot) return;
  var pct = document.getElementById('bootPct');
  var bar = document.getElementById('bootBar');
  var center = document.getElementById('bootCenter');
  var layers = document.getElementById('layers');
  var xBtn = document.getElementById('layersX');
  var xCount = document.getElementById('xCount');
  var hint = document.getElementById('layersHint');
  var video = document.getElementById('bootVideo');

  function setPct(n) {
    pct.innerHTML = n + '<small>%</small>';
    pct.setAttribute('aria-valuenow', n);
    bar.style.width = n + '%';
  }

  var layersOpened = false;
  function openLayers() {
    if (layersOpened) return;
    layersOpened = true;
    layers.classList.remove('hidden');
    var left = UNLOCK_S;
    xCount.textContent = left;
    var t = setInterval(function () {
      left--;
      if (left > 0) {
        xCount.textContent = left;
        hint.textContent = 'Close unlocks in ' + left + 's';
      } else {
        clearInterval(t);
        xBtn.disabled = false;
        xBtn.classList.add('ready');
        xBtn.setAttribute('aria-label', 'Close');
        hint.textContent = 'You can close this now';
      }
    }, 1000);
  }

  // At 100%: play the mp4 ONCE, then show the layers page.
  function playVideoOnce() {
    center.classList.add('dim');
    video.loop = false;
    video.addEventListener('ended', openLayers);
    video.addEventListener('error', openLayers);
    setTimeout(openLayers, VIDEO_FALLBACK_MS);
    video.classList.add('show');
    video.muted = false;
    var p = video.play();
    if (p && p.catch) {
      p.catch(function () {
        // Autoplay with sound blocked: play silently instead.
        video.muted = true;
        var q = video.play();
        if (q && q.catch) q.catch(openLayers);
      });
    }
  }

  function closeLayers() {
    if (xBtn.disabled) return;
    boot.classList.add('out');
    document.body.classList.remove('booting');
    setTimeout(function () {
      if (video && video.pause) video.pause();
      if (boot.parentNode) boot.parentNode.removeChild(boot);
    }, 700);
  }

  xBtn.addEventListener('click', closeLayers);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeLayers();
  });

  // 1 -> 100 in exactly LOAD_MS
  var start = null;
  function tick(ts) {
    if (start === null) start = ts;
    var k = Math.min((ts - start) / LOAD_MS, 1);
    setPct(1 + Math.round(k * 99));
    if (k < 1) requestAnimationFrame(tick);
    else playVideoOnce();
  }
  setPct(1);
  requestAnimationFrame(tick);
})();
