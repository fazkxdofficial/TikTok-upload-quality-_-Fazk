/* Fazk Uploader — app controller. */
(function () {
  'use strict';

  var MAX_BYTES = 600 * 1024 * 1024;
  var OUTPUT_NAME = '@fazk_xd_0000001.mp4';
  var RING_CIRC = 2 * Math.PI * 52;
  var FFMPEG_BASE = 'https://unpkg.com/@ffmpeg/core@0.12.10/dist/umd/';

  var STAGE_TEXT = {
    reading: 'Reading your video\u2026',
    loading: 'Loading converter\u2026',
    preparing: 'Preparing your video\u2026',
    remuxing: 'Remuxing to MP4\u2026',
    adding: 'Adding a silent audio track\u2026',
    analyzing: 'Analyzing your video\u2026',
    patching: 'Patching your video\u2026',
    building: 'Building your file\u2026',
    done: 'Finishing up\u2026'
  };

  var STAGE_SUB = {
    reading: 'Everything stays on this device.',
    loading: 'Needed only for this video. Loaded once.',
    preparing: 'Your video frames are copied, never re-encoded.',
    remuxing: 'Your video frames are copied, never re-encoded.',
    adding: 'Your video frames are copied, never re-encoded.',
    analyzing: 'Reading the resolution and real frame rate\u2026',
    patching: 'Applying the no-compression container patch\u2026',
    building: 'Writing your new file\u2026',
    done: 'Your video is ready.'
  };

  var META_ARGS = [
    '-metadata', 'artist=Patched By ShoreUploader',
    '-metadata', 'comment=Patched By ShoreUploader',
    '-metadata', 'encoder='
  ];

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    uploadCard: $('uploadCard'),
    drop: $('drop'),
    fileInput: $('fileInput'),
    fileCard: $('fileCard'),
    fileName: $('fileName'),
    fileMeta: $('fileMeta'),
    fileRemove: $('fileRemove'),
    startBtn: $('startBtn'),
    progressCard: $('progressCard'),
    ringWrap: $('ringWrap'),
    ringFg: $('ringFg'),
    progressPct: $('progressPct'),
    progressStage: $('progressStage'),
    progressSub: $('progressSub'),
    cancelBtn: $('cancelBtn'),
    resultCard: $('resultCard'),
    resultFile: $('resultFile'),
    resultQuality: $('resultQuality'),
    resultFps: $('resultFps'),
    resultSize: $('resultSize'),
    downloadBtn: $('downloadBtn'),
    againBtn: $('againBtn'),
    toast: $('toast'),
    infoBtn: $('infoBtn'),
    infoSheet: $('infoSheet'),
    infoClose: $('infoClose')
  };

  var state = {
    file: null,
    result: null,
    activeRun: null,
    runSeq: 0,
    jobSeq: 0,
    ffmpegSeq: 0,
    worker: null,
    workerCancel: null,
    ffmpeg: null,
    ffmpegLoading: null,
    ffmpegProgress: null,
    toastTimer: null
  };

  var progress = {
    timer: null,
    finishTimer: null,
    shown: 1,
    target: 1,
    stage: 'reading',
    sub: '',
    startedAt: 0,
    minDuration: 1400,
    lastTick: 0,
    lastPct: -1,
    lastStage: '',
    lastSub: ''
  };

  /* ---------------- helpers ---------------- */

  function show(el) { el.classList.remove('hidden'); }
  function hide(el) { el.classList.add('hidden'); }
  function isActive(run) { return !!run && state.activeRun === run; }

  function fmtBytes(n) {
    if (!n && n !== 0) return '\u2014';
    if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function fmtDuration(sec) {
    if (!sec || !isFinite(sec)) return '';
    var s = Math.round(sec);
    var m = Math.floor(s / 60);
    var r = s % 60;
    return m + ':' + (r < 10 ? '0' : '') + r;
  }

  function minDurationFor(size) {
    return Math.min(2200, 1250 + Math.min(950, (size / (1024 * 1024)) * 4));
  }

  function toast(message, ms) {
    els.toast.textContent = message;
    els.toast.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      els.toast.classList.remove('show');
    }, ms || 3400);
  }

  function errorMessage(err) {
    var code = err && err.code;
    if (code === 'not-mp4' || code === 'no-moov') return 'That doesn\u2019t look like an MP4 or MOV video.';
    if (code === 'no-video') return 'No video track was found in that file.';
    if (code === 'NO_AUDIO') return 'No usable audio track was found in that video.';
    if (code === 'AUDIO_TOO_SMALL') return 'The audio track is too short to patch.';
    if (code === 'CONVERTER' || code === 'CONVERTER_LOAD') {
      return 'Couldn\u2019t prepare this video. Try an MP4 with AAC audio.';
    }
    if (err && err.message) return err.message;
    return 'Something went wrong. Try again.';
  }

  /* ---------------- progress ---------------- */

  function renderProgress(pct, stageLabel, sub, instant) {
    var p = Math.max(1, Math.min(100, pct));
    els.ringFg.style.transition = instant ? 'none' : 'stroke-dashoffset 0.12s linear';
    els.ringFg.style.strokeDashoffset = String(RING_CIRC * (1 - p / 100));
    els.progressPct.innerHTML = p + '<small>%</small>';
    els.ringWrap.setAttribute('aria-valuenow', String(p));
    if (stageLabel) els.progressStage.textContent = stageLabel;
    if (sub !== undefined) els.progressSub.textContent = sub;
  }

  function stopTick() {
    if (progress.timer) {
      clearInterval(progress.timer);
      progress.timer = null;
    }
  }

  function stopProgress() {
    stopTick();
    if (progress.finishTimer) {
      clearTimeout(progress.finishTimer);
      progress.finishTimer = null;
    }
  }

  function beginProgress(minDuration) {
    stopProgress();
    var now = Date.now();
    progress.shown = 1.2;
    progress.target = 2;
    progress.stage = 'reading';
    progress.sub = '';
    progress.startedAt = now;
    progress.minDuration = minDuration;
    progress.lastTick = now;
    progress.lastPct = -1;
    progress.lastStage = '';
    progress.lastSub = '';
    renderProgress(1, STAGE_TEXT.reading, STAGE_SUB.reading, true);
    progress.timer = setInterval(tickProgress, 40);
  }

  function setTarget(pct, stageKey, sub) {
    if (pct != null && isFinite(pct)) {
      var t = Math.max(1, Math.min(99, pct));
      if (t > progress.target) progress.target = t;
    }
    if (stageKey && stageKey !== 'done') progress.stage = stageKey;
    progress.sub = sub || '';
  }

  function tickProgress() {
    var now = Date.now();
    var dt = Math.max(16, Math.min(250, now - progress.lastTick));
    progress.lastTick = now;
    var elapsed = now - progress.startedAt;
    var cap = elapsed < progress.minDuration ? 99.0 : 100;
    var maxSpeed = 100 / progress.minDuration;
    var shown = progress.shown;
    var target = progress.target;

    if (target >= 100) {
      shown = Math.min(cap, shown + maxSpeed * dt);
      if (shown >= 100) {
        if (state.result) {
          progress.shown = 100;
          finishProgress();
          return;
        }
        shown = 99.99;
      }
    } else {
      var gap = target - shown;
      if (gap > 0) {
        var step = Math.max(gap * 0.09, 0.15);
        step = Math.min(step, maxSpeed * dt, gap);
        shown = Math.min(target, cap, shown + step);
      } else if (shown > cap) {
        shown = cap;
      }
    }

    progress.shown = shown;
    var pct = Math.max(1, Math.min(99, Math.floor(shown)));
    var stageLabel = STAGE_TEXT[progress.stage] || progress.stage;
    var sub = progress.sub || STAGE_SUB[progress.stage] || '';

    if (pct !== progress.lastPct || stageLabel !== progress.lastStage || sub !== progress.lastSub) {
      progress.lastPct = pct;
      progress.lastStage = stageLabel;
      progress.lastSub = sub;
      renderProgress(pct, stageLabel, sub, false);
    }
  }

  function finishProgress() {
    stopTick();
    renderProgress(100, 'Done!', 'Your video is ready.', false);
    progress.lastPct = 100;
    progress.finishTimer = setTimeout(function () {
      progress.finishTimer = null;
      showResult();
    }, 180);
  }

  /* ---------------- views ---------------- */

  function showProgressCard() {
    hide(els.uploadCard);
    hide(els.resultCard);
    show(els.progressCard);
  }

  function showUpload() {
    hide(els.progressCard);
    hide(els.resultCard);
    show(els.uploadCard);
    if (state.file) {
      hide(els.drop);
      show(els.fileCard);
      show(els.startBtn);
    } else {
      show(els.drop);
      hide(els.fileCard);
      hide(els.startBtn);
    }
  }

  function showResult() {
    var result = state.result;
    if (!result) return;
    state.activeRun = null;
    hide(els.progressCard);
    hide(els.uploadCard);
    show(els.resultCard);
    var info = result.info || {};
    els.resultFile.textContent = OUTPUT_NAME;
    els.resultQuality.textContent = window.FazkPatcher ? window.FazkPatcher.qualityLabel(info) : 'HD';
    els.resultFps.textContent = window.FazkPatcher ? window.FazkPatcher.fpsLabel(info) : '\u2014';
    els.resultSize.textContent = fmtBytes(result.blob.size);
  }

  /* ---------------- file selection ---------------- */

  function pickFile(file) {
    if (!file || state.activeRun) return;
    if (file.size === 0) {
      toast('That file is empty.');
      return;
    }
    if (file.size > MAX_BYTES) {
      toast('This video is too large. Keep it under 600 MB.');
      return;
    }
    var okName = /\.(mp4|mov|mkv|m4v)$/i.test(file.name || '');
    var okType = /^video\//i.test(file.type || '');
    if (!okName && !okType) {
      toast('Choose an MP4, MOV or MKV video.');
      return;
    }
    state.file = file;
    state.result = null;
    els.fileName.textContent = file.name || 'video';
    els.fileMeta.textContent = fmtBytes(file.size);
    hide(els.drop);
    show(els.fileCard);
    show(els.startBtn);
    hide(els.resultCard);
    show(els.uploadCard);
    probeVideo(file);
  }

  function clearFile() {
    state.file = null;
    state.result = null;
    els.fileInput.value = '';
    hide(els.fileCard);
    hide(els.startBtn);
    show(els.drop);
  }

  function probeVideo(file) {
    if (!window.URL || !URL.createObjectURL) return;
    var url = URL.createObjectURL(file);
    var video = document.createElement('video');
    var finished = false;
    function finish() {
      if (finished) return;
      finished = true;
      try { URL.revokeObjectURL(url); } catch (e) {}
    }
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = function () {
      var w = video.videoWidth;
      var h = video.videoHeight;
      var d = video.duration;
      finish();
      if (state.file !== file || !w || !h) return;
      var parts = [fmtBytes(file.size), w + '\u00d7' + h];
      if (d && isFinite(d)) parts.push(fmtDuration(d));
      els.fileMeta.textContent = parts.join(' \u00b7 ');
    };
    video.onerror = finish;
    video.src = url;
  }

  /* ---------------- worker ---------------- */

  function cancelError() {
    var err = new Error('Cancelled');
    err.code = 'CANCELLED';
    return err;
  }

  function runWorker(blob, run, mapPct, mapStage) {
    return new Promise(function (resolve, reject) {
      if (!isActive(run)) { reject(cancelError()); return; }
      var worker;
      try {
        worker = new Worker('worker.js');
      } catch (e) {
        reject(new Error('This browser could not start the processor.'));
        return;
      }
      state.worker = worker;
      var id = ++state.jobSeq;
      var settled = false;

      var cancelPending = function () {
        if (settled) return;
        settled = true;
        cleanup();
        reject(cancelError());
      };

      function cleanup() {
        try { worker.terminate(); } catch (e) {}
        if (state.worker === worker) state.worker = null;
        if (state.workerCancel === cancelPending) state.workerCancel = null;
      }

      state.workerCancel = cancelPending;

      worker.onmessage = function (event) {
        var msg = event.data || {};
        if (msg.id !== id) return;
        if (msg.type === 'progress') {
          if (isActive(run)) {
            var pct = mapPct ? mapPct(msg.pct) : msg.pct;
            var stage = mapStage ? mapStage(msg.stage) : msg.stage;
            setTarget(pct, stage);
          }
        } else if (msg.type === 'done') {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(msg);
        } else if (msg.type === 'error') {
          if (settled) return;
          settled = true;
          cleanup();
          var err = new Error(msg.message || 'Processing failed.');
          err.code = msg.code || 'error';
          reject(err);
        }
      };

      worker.onerror = function (event) {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(event && event.message ? event.message : 'The processor stopped unexpectedly.'));
      };

      try {
        worker.postMessage({ type: 'patch', id: id, file: blob, options: {} });
      } catch (e) {
        if (!settled) {
          settled = true;
          cleanup();
          reject(e);
        }
      }
    });
  }

  /* ---------------- ffmpeg fallback ---------------- */

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = src;
      script.async = true;
      var timer = setTimeout(function () {
        script.onload = script.onerror = null;
        reject(new Error('Timed out loading converter'));
      }, 30000);
      script.onload = function () {
        clearTimeout(timer);
        resolve();
      };
      script.onerror = function () {
        clearTimeout(timer);
        reject(new Error('Could not load converter'));
      };
      document.head.appendChild(script);
    });
  }

  function ensureFFmpeg() {
    if (state.ffmpeg) return Promise.resolve(state.ffmpeg);
    if (state.ffmpegLoading) return state.ffmpegLoading;

    var loading = (async function () {
      if (!window.FFmpegWASM) {
        await loadScript(new URL('vendor/ffmpeg/ffmpeg.js', location.href).href);
      }
      var FFmpeg = window.FFmpegWASM && window.FFmpegWASM.FFmpeg;
      if (!FFmpeg) throw new Error('Converter is unavailable.');

      var localCore = new URL('vendor/ffmpeg/ffmpeg-core.js', location.href).href;
      var localWasm = new URL('vendor/ffmpeg/ffmpeg-core.wasm', location.href).href;
      var candidates = [
        { core: localCore, wasm: localWasm },
        { core: FFMPEG_BASE + 'ffmpeg-core.js', wasm: FFMPEG_BASE + 'ffmpeg-core.wasm' }
      ];

      var lastError = null;
      for (var i = 0; i < candidates.length; i++) {
        var ff = new FFmpeg();
        ff.on('log', function () {});
        ff.on('progress', function (event) {
          if (state.ffmpegProgress && event && typeof event.progress === 'number' && isFinite(event.progress)) {
            state.ffmpegProgress(Math.max(0, Math.min(1, event.progress)));
          }
        });
        try {
          await ff.load({ coreURL: candidates[i].core, wasmURL: candidates[i].wasm });
          state.ffmpeg = ff;
          return ff;
        } catch (e) {
          lastError = e;
          try { ff.terminate(); } catch (e2) {}
        }
      }
      var err = new Error('Couldn\u2019t load the video converter.');
      err.code = 'CONVERTER_LOAD';
      err.cause = lastError;
      throw err;
    })();

    state.ffmpegLoading = loading;
    function clearLoading() {
      if (state.ffmpegLoading === loading) state.ffmpegLoading = null;
    }
    loading.then(clearLoading, clearLoading);
    return loading;
  }

  function makeSilentWav() {
    var rate = 48000;
    var channels = 2;
    var dataSize = rate * channels * 2;
    var buffer = new ArrayBuffer(44 + dataSize);
    var dv = new DataView(buffer);
    function writeStr(offset, text) {
      for (var i = 0; i < text.length; i++) dv.setUint8(offset + i, text.charCodeAt(i));
    }
    writeStr(0, 'RIFF');
    dv.setUint32(4, 36 + dataSize, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);
    dv.setUint16(22, channels, true);
    dv.setUint32(24, rate, true);
    dv.setUint32(28, rate * channels * 2, true);
    dv.setUint16(32, channels * 2, true);
    dv.setUint16(34, 16, true);
    writeStr(36, 'data');
    dv.setUint32(40, dataSize, true);
    // A whisper of dither (-80 dBFS) keeps AAC frames large enough for the
    // silent-tail patch, which needs at least 15 bytes per frame. Pure digital
    // zeros encode into 6-byte frames.
    var seed = 0x2f6e2b1;
    for (var s = 44; s + 1 < 44 + dataSize; s += 2) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      seed |= 0;
      dv.setInt16(s, ((seed >>> 16) & 0xff) - 128 >> 5, true);
    }
    return new Uint8Array(buffer);
  }

  function ffmpegArgs(mode, inputName, outName, wavName) {
    if (mode === 'remux') {
      return ['-y', '-i', inputName,
        '-map', '0:v:0', '-map', '0:a:0?',
        '-c', 'copy', '-map_metadata', '0',
        '-fflags', '+bitexact', '-flags:v', '+bitexact', '-flags:a', '+bitexact'
      ].concat(META_ARGS).concat(['-movflags', '+faststart', outName]);
    }
    var audioInput = mode === 'generate'
      ? ['-f', 'lavfi', '-i', 'anoisesrc=color=white:amplitude=0.0001:sample_rate=48000']
      : ['-stream_loop', '-1', '-i', wavName];
    return ['-y', '-i', inputName]
      .concat(audioInput)
      .concat(['-map', '0:v:0', '-map', '1:a:0',
        '-c:v', 'copy', '-map_metadata', '0',
        '-fflags', '+bitexact', '-flags:v', '+bitexact',
        '-c:a', 'aac', '-b:a', '128k', '-flags:a', '+bitexact', '-ac', '2', '-shortest'])
      .concat(META_ARGS)
      .concat(['-movflags', '+faststart', outName]);
  }

  async function prepareWithFFmpeg(file, mode, run) {
    if (!isActive(run)) throw cancelError();
    setTarget(4, 'loading');

    var ff;
    try {
      ff = await ensureFFmpeg();
    } catch (e) {
      var loadErr = new Error('The video converter could not be loaded on this device.');
      loadErr.code = 'CONVERTER_LOAD';
      throw loadErr;
    }
    if (!isActive(run)) throw cancelError();

    var ext = (file.name || '').split('.').pop().toLowerCase();
    if (!/^(mp4|mov|mkv|m4v|webm|avi|ts|mts|m2ts)$/.test(ext)) ext = 'mp4';
    var tag = 'r' + (++state.ffmpegSeq);
    var inputName = tag + '-in.' + ext;
    var outName = tag + '-out.mp4';
    var wavName = tag + '-silent.wav';
    var adding = mode !== 'remux';

    setTarget(6, 'preparing');
    var inputBytes = new Uint8Array(await file.arrayBuffer());
    if (!isActive(run)) throw cancelError();

    var onProgress = function (p) {
      if (!isActive(run)) return;
      setTarget(10 + p * 36, adding ? 'adding' : 'remuxing');
    };

    try {
      await ff.writeFile(inputName, inputBytes);
      if (!isActive(run)) throw cancelError();

      state.ffmpegProgress = onProgress;
      onProgress(0);

      var code;
      if (!adding) {
        code = await ff.exec(ffmpegArgs('remux', inputName, outName, wavName));
      } else {
        code = await ff.exec(ffmpegArgs('generate', inputName, outName, wavName));
        if (!isActive(run)) throw cancelError();
        if (code !== 0) {
          // Some core builds omit the lavfi devices; fall back to a looping WAV.
          try { await ff.deleteFile(outName); } catch (e) {}
          await ff.writeFile(wavName, makeSilentWav());
          if (!isActive(run)) throw cancelError();
          onProgress(0.15);
          code = await ff.exec(ffmpegArgs('wavloop', inputName, outName, wavName));
        }
      }
      if (!isActive(run)) throw cancelError();

      if (code !== 0) {
        var convErr = new Error('The converter could not prepare this video. Try an MP4 with an AAC audio track.');
        convErr.code = 'CONVERTER';
        throw convErr;
      }

      setTarget(48, 'building');
      var data = await ff.readFile(outName);
      if (!isActive(run)) throw cancelError();
      if (!data || !data.length) {
        var emptyErr = new Error('The converter returned an empty file.');
        emptyErr.code = 'CONVERTER';
        throw emptyErr;
      }
      return new Blob([data], { type: 'video/mp4' });
    } finally {
      if (state.ffmpegProgress === onProgress) state.ffmpegProgress = null;
      try { await ff.deleteFile(inputName); } catch (e) {}
      try { await ff.deleteFile(outName); } catch (e) {}
      try { await ff.deleteFile(wavName); } catch (e) {}
    }
  }

  /* ---------------- main flow ---------------- */

  function converterStage(stage) {
    if (stage === 'reading' || stage === 'analyzing' || stage === 'patching') return 'patching';
    return stage;
  }

  async function runPatched(blob, run, afterConverter) {
    if (afterConverter) {
      return runWorker(blob, run, function (p) {
        return 52 + Math.min(99, p) * 0.45;
      }, converterStage);
    }
    return runWorker(blob, run, function (p) {
      return Math.min(99, p);
    });
  }

  async function produceResult(file, run) {
    var ext = (file.name || '').split('.').pop().toLowerCase();
    var isMkv = ext === 'mkv' || file.type === 'video/x-matroska';
    var prepared = file;
    var afterConverter = false;

    if (isMkv) {
      prepared = await prepareWithFFmpeg(file, 'remux', run);
      afterConverter = true;
    }
    if (!isActive(run)) throw cancelError();

    try {
      return await runPatched(prepared, run, afterConverter);
    } catch (err) {
      if (!isActive(run)) throw cancelError();
      var code = err && err.code;

      if (code === 'NO_AUDIO') {
        // Video-only file (or a remux that had no audio): add a silent AAC track.
        var withAudio = await prepareWithFFmpeg(file, 'add-audio', run);
        return await runPatched(withAudio, run, true);
      }

      if (!afterConverter && (code === 'not-mp4' || code === 'no-moov')) {
        var remuxed = await prepareWithFFmpeg(file, 'remux', run);
        try {
          return await runPatched(remuxed, run, true);
        } catch (err2) {
          if (!isActive(run)) throw cancelError();
          if (err2 && err2.code === 'NO_AUDIO') {
            var withAudio2 = await prepareWithFFmpeg(file, 'add-audio', run);
            return await runPatched(withAudio2, run, true);
          }
          throw err2;
        }
      }

      throw err;
    }
  }

  async function start() {
    var file = state.file;
    if (!file || state.activeRun) return;

    var run = { id: ++state.runSeq };
    state.activeRun = run;
    state.result = null;
    hide(els.resultCard);
    showProgressCard();
    beginProgress(minDurationFor(file.size));

    try {
      var result = await produceResult(file, run);
      if (!isActive(run)) return;
      state.result = { blob: result.blob, info: result.info };
      progress.target = 100;
      progress.stage = 'building';
      progress.sub = STAGE_SUB.building;
    } catch (err) {
      if (!isActive(run) || (err && err.code === 'CANCELLED')) return;
      console.error(err);
      stopProgress();
      state.activeRun = null;
      state.result = null;
      showUpload();
      toast(errorMessage(err), 4500);
    }
  }

  function cancel() {
    if (!state.activeRun) return;
    state.activeRun = null;
    if (state.workerCancel) {
      try { state.workerCancel(); } catch (e) {}
    }
    if (state.worker) {
      try { state.worker.terminate(); } catch (e) {}
      state.worker = null;
    }
    if (state.ffmpeg) {
      try { state.ffmpeg.terminate(); } catch (e) {}
      state.ffmpeg = null;
    }
    state.ffmpegProgress = null;
    stopProgress();
    state.result = null;
    showUpload();
    toast('Patching cancelled.');
  }

  function resetAll() {
    if (state.activeRun) return;
    stopProgress();
    state.result = null;
    clearFile();
    hide(els.resultCard);
    hide(els.progressCard);
    show(els.uploadCard);
  }

  /* ---------------- download ---------------- */

  function arrayBufferToBase64(buffer) {
    var bytes = new Uint8Array(buffer);
    var binary = '';
    var step = 0x8000;
    for (var i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return btoa(binary);
  }

  async function saveViaAndroid() {
    var bridge = window.AndroidApp;
    if (!bridge || typeof bridge.saveStart !== 'function') return false;
    var blob = state.result.blob;
    var startResult = bridge.saveStart(OUTPUT_NAME, 'video/mp4');
    if (startResult !== 'ok') {
      if (startResult === 'permission') {
        toast('Allow storage access, then tap Download again.');
      } else {
        toast('Could not start saving the file.');
      }
      return true;
    }

    var btn = els.downloadBtn;
    var again = els.againBtn;
    var original = btn.innerHTML;
    btn.disabled = true;
    again.disabled = true;
    var chunkSize = 1024 * 1024;
    var offset = 0;
    var lastPct = -1;

    try {
      while (offset < blob.size) {
        var slice = blob.slice(offset, Math.min(offset + chunkSize, blob.size));
        var buffer = await slice.arrayBuffer();
        var encoded = arrayBufferToBase64(buffer);
        var written = bridge.saveChunk(encoded);
        if (written !== 'ok') {
          bridge.saveAbort();
          throw new Error('write-failed');
        }
        offset += buffer.byteLength;
        var pct = Math.round((offset / blob.size) * 100);
        if (pct !== lastPct) {
          lastPct = pct;
          btn.textContent = 'Saving\u2026 ' + pct + '%';
        }
        await new Promise(function (r) { setTimeout(r, 0); });
      }
      var finished = bridge.saveFinish();
      btn.disabled = false;
      again.disabled = false;
      btn.innerHTML = original;
      if (finished === 'ok') {
        toast('Saved to Downloads/Fazk Uploader.');
      } else {
        toast('Could not finish saving the file.');
      }
    } catch (e) {
      try { bridge.saveAbort(); } catch (e2) {}
      btn.disabled = false;
      again.disabled = false;
      btn.innerHTML = original;
      toast('Saving failed. Check storage space and try again.');
    }
    return true;
  }

  async function download() {
    if (!state.result || !state.result.blob) return;
    if (window.AndroidApp && typeof window.AndroidApp.saveStart === 'function') {
      await saveViaAndroid();
      return;
    }
    var url = URL.createObjectURL(state.result.blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = OUTPUT_NAME;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () {
      try { URL.revokeObjectURL(url); } catch (e) {}
    }, 60000);
    toast('Download started.');
  }

  /* ---------------- events ---------------- */

  els.fileInput.addEventListener('change', function () {
    if (els.fileInput.files && els.fileInput.files[0]) pickFile(els.fileInput.files[0]);
    els.fileInput.value = '';
  });

  els.drop.addEventListener('keydown', function (event) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      els.fileInput.click();
    }
  });

  ['dragenter', 'dragover'].forEach(function (name) {
    els.drop.addEventListener(name, function (event) {
      event.preventDefault();
      event.stopPropagation();
      els.drop.classList.add('dragover');
    });
  });

  ['dragleave', 'dragend'].forEach(function (name) {
    els.drop.addEventListener(name, function (event) {
      event.preventDefault();
      els.drop.classList.remove('dragover');
    });
  });

  els.drop.addEventListener('drop', function (event) {
    event.preventDefault();
    event.stopPropagation();
    els.drop.classList.remove('dragover');
    var files = event.dataTransfer && event.dataTransfer.files;
    if (files && files.length) pickFile(files[0]);
  });

  window.addEventListener('dragover', function (event) { event.preventDefault(); });
  window.addEventListener('drop', function (event) { event.preventDefault(); });

  els.fileRemove.addEventListener('click', function () {
    if (state.activeRun) return;
    clearFile();
  });

  els.startBtn.addEventListener('click', start);
  els.cancelBtn.addEventListener('click', cancel);
  els.downloadBtn.addEventListener('click', download);
  els.againBtn.addEventListener('click', resetAll);

  els.infoBtn.addEventListener('click', function () { show(els.infoSheet); });
  els.infoClose.addEventListener('click', function () { hide(els.infoSheet); });
  els.infoSheet.addEventListener('click', function (event) {
    if (event.target === els.infoSheet) hide(els.infoSheet);
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') hide(els.infoSheet);
  });

  window.addEventListener('beforeunload', function () {
    if (state.worker) { try { state.worker.terminate(); } catch (e) {} }
    if (state.ffmpeg) { try { state.ffmpeg.terminate(); } catch (e) {} }
  });
})();
