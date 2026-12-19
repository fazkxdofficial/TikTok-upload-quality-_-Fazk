/* Fazk Uploader — MP4 container patcher.
 *
 * The patch is container-level only: the video bitstream is never touched.
 * It replaces the final four AAC frames with a fixed silent tail and, when the
 * file already carries an iTunes-style ilst tag, refreshes the encoder tag.
 * That is the same patch the Shore Uploader "No compression" mode applies.
 *
 * All functions here work on the `moov` box as a standalone byte slice.
 * Chunk offsets stored in stco/co64 remain absolute file offsets, which lets
 * the worker patch huge files without ever loading them fully into memory.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FazkPatcher = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SILENT_TAIL = new Uint8Array([
    0xa0, 0xa0, 0x00, 0x40, 0x01, 0x28, 0x00, 0x64,
    0x00, 0x00, 0x03, 0x50, 0x00, 0x00, 0x38
  ]);
  var CONTAINER_BOXES = new Set([
    'moov', 'trak', 'mdia', 'minf', 'stbl', 'udta', 'edts', 'dinf', 'ilst'
  ]);
  var TAG = {
    encoder: 'ShoreUploader',
    artist: 'Patched By ShoreUploader',
    comment: 'Patched By ShoreUploader'
  };
  var DEFAULT_FRAMES = 4;

  function dataView(bytes) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  function u32(bytes, offset) {
    return dataView(bytes).getUint32(offset);
  }

  function u64(bytes, offset) {
    return Number(dataView(bytes).getBigUint64(offset));
  }

  function typeAt(bytes, offset) {
    return String.fromCharCode(
      bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]
    );
  }

  function codedError(code, message) {
    var err = new Error(message || code);
    err.code = code;
    return err;
  }

  function* boxes(bytes, start, end) {
    var offset = start;
    while (offset + 8 <= end) {
      var size = u32(bytes, offset);
      var type = typeAt(bytes, offset + 4);
      var header = 8;
      if (size === 1) {
        if (offset + 16 > end) return;
        size = u64(bytes, offset + 8);
        header = 16;
      } else if (size === 0) {
        size = end - offset;
      }
      if (size < header || offset + size > end) return;
      yield { offset: offset, size: size, type: type, header: header };
      offset += size;
    }
  }

  function findPath(bytes, start, end, path) {
    var found = null;
    for (var box of boxes(bytes, start, end)) {
      if (box.type !== path[0]) continue;
      if (path.length === 1) return [box];
      var inner = box.offset + box.header + (box.type === 'meta' ? 4 : 0);
      found = findPath(bytes, inner, box.offset + box.size, path.slice(1));
      if (found) return [box].concat(found);
    }
    return null;
  }

  function findBox(bytes, path) {
    var pathFound = findPath(bytes, 0, bytes.length, path);
    return pathFound ? pathFound[pathFound.length - 1] : null;
  }

  function handlerType(bytes, hdlr) {
    var at = hdlr.offset + hdlr.header + 8;
    return at + 4 <= bytes.length ? typeAt(bytes, at) : '';
  }

  function sampleEntryType(bytes, stsd) {
    var at = stsd.offset + stsd.header + 12;
    return at + 4 <= bytes.length ? typeAt(bytes, at) : '';
  }

  function mediaHeader(bytes, mdhd) {
    var at = mdhd.offset + mdhd.header;
    var version = bytes[at];
    return {
      version: version,
      timescale: u32(bytes, at + (version === 1 ? 20 : 12)),
      duration: version === 1
        ? u64(bytes, at + 24)
        : u32(bytes, at + 16)
    };
  }

  function trackHeaderSize(bytes, tkhd) {
    var at = tkhd.offset + tkhd.header;
    var version = bytes[at];
    var base = at + (version === 1 ? 88 : 76);
    return {
      width: u32(bytes, base) / 65536,
      height: u32(bytes, base + 4) / 65536
    };
  }

  function movieHeader(bytes, mvhd) {
    var at = mvhd.offset + mvhd.header;
    var version = bytes[at];
    return {
      timescale: u32(bytes, at + (version === 1 ? 20 : 12)),
      duration: version === 1 ? u64(bytes, at + 24) : u32(bytes, at + 16)
    };
  }

  function timingStats(bytes, stts) {
    var at = stts.offset + stts.header;
    var count = u32(bytes, at + 4);
    var samples = 0;
    var delta = 0;
    for (var i = 0; i < count; i++) {
      var n = u32(bytes, at + 8 + i * 8);
      var d = u32(bytes, at + 12 + i * 8);
      samples += n;
      delta += n * d;
    }
    return { samples: samples, delta: delta };
  }

  /* Parse the movie header and every track to report what the user has. */
  function analyzeMoov(moovBytes, options) {
    options = options || {};
    if (!moovBytes || moovBytes.length < 16) {
      return { ok: false, error: 'no-moov' };
    }
    var moovPath = findPath(moovBytes, 0, moovBytes.length, ['moov']);
    if (!moovPath) return { ok: false, error: 'no-moov' };
    var moov = moovPath[0];
    var majorBrand = options.majorBrand || 'isom';

    var mvhdBox = findBox(moovBytes, ['moov', 'mvhd']);
    var durationSec = 0;
    if (mvhdBox) {
      var mvhd = movieHeader(moovBytes, mvhdBox);
      if (mvhd.timescale) durationSec = mvhd.duration / mvhd.timescale;
    }

    var video = null;
    var audio = null;
    var moovInner = moov.offset + moov.header;
    var moovEnd = moov.offset + moov.size;

    for (var box of boxes(moovBytes, moovInner, moovEnd)) {
      if (box.type !== 'trak') continue;
      var trakStart = box.offset + box.header;
      var trakEnd = box.offset + box.size;

      var hdlrPath = findPath(moovBytes, trakStart, trakEnd, ['mdia', 'hdlr']);
      if (!hdlrPath) continue;
      var handler = handlerType(moovBytes, hdlrPath[1]);

      var mdhdPath = findPath(moovBytes, trakStart, trakEnd, ['mdia', 'mdhd']);
      var mdhd = mdhdPath ? mediaHeader(moovBytes, mdhdPath[1]) : null;

      var stblPath = findPath(moovBytes, trakStart, trakEnd,
        ['mdia', 'minf', 'stbl']);
      var stbl = stblPath ? stblPath[2] : null;
      var codec = '';
      if (stbl) {
        var stsdPath = findPath(moovBytes, stbl.offset + stbl.header,
          stbl.offset + stbl.size, ['stsd']);
        if (stsdPath) codec = sampleEntryType(moovBytes, stsdPath[0]);
      }

      if (handler === 'vide' && !video) {
        var tkhdPath = findPath(moovBytes, trakStart, trakEnd, ['tkhd']);
        var dims = tkhdPath
          ? trackHeaderSize(moovBytes, tkhdPath[0])
          : { width: 0, height: 0 };
        var stats = null;
        if (stbl) {
          var sttsPath = findPath(moovBytes, stbl.offset + stbl.header,
            stbl.offset + stbl.size, ['stts']);
          if (sttsPath) stats = timingStats(moovBytes, sttsPath[0]);
        }
        var fps = 0;
        if (stats && stats.delta > 0 && mdhd && mdhd.timescale) {
          fps = stats.samples * mdhd.timescale / stats.delta;
        }
        if (!durationSec && mdhd && mdhd.timescale) {
          durationSec = mdhd.duration / mdhd.timescale;
        }
        video = {
          width: Math.round(dims.width),
          height: Math.round(dims.height),
          fps: fps,
          codec: codec
        };
      } else if (handler === 'soun' && !audio) {
        audio = { codec: codec };
      }
    }

    if (!video) return { ok: false, error: 'no-video' };
    return {
      ok: true,
      container: majorBrand === 'qt  ' ? 'mov' : 'mp4',
      majorBrand: majorBrand,
      width: video.width,
      height: video.height,
      fps: video.fps,
      durationSec: durationSec,
      videoCodec: video.codec,
      hasAudio: !!audio,
      audioCodec: audio ? audio.codec : ''
    };
  }

  /* Locate every sample of the first audio track.
   * Offsets are absolute file offsets taken straight from stco/co64. */
  function audioSamples(moovBytes) {
    var moov = findBox(moovBytes, ['moov']);
    if (!moov) return [];
    var inner = moov.offset + moov.header;
    var end = moov.offset + moov.size;

    for (var trak of boxes(moovBytes, inner, end)) {
      if (trak.type !== 'trak') continue;
      var trakStart = trak.offset + trak.header;
      var trakEnd = trak.offset + trak.size;

      var hdlrPath = findPath(moovBytes, trakStart, trakEnd, ['mdia', 'hdlr']);
      if (!hdlrPath || handlerType(moovBytes, hdlrPath[1]) !== 'soun') continue;

      var stblPath = findPath(moovBytes, trakStart, trakEnd,
        ['mdia', 'minf', 'stbl']);
      if (!stblPath) continue;
      var stbl = stblPath[2];

      var tables = {};
      for (var box of boxes(moovBytes, stbl.offset + stbl.header,
        stbl.offset + stbl.size)) {
        tables[box.type] = box.offset + box.header;
      }
      if (tables.stsz === undefined || tables.stsc === undefined ||
          (tables.stco === undefined && tables.co64 === undefined)) {
        continue;
      }

      var constant = u32(moovBytes, tables.stsz + 4);
      var count = u32(moovBytes, tables.stsz + 8);
      var sizes = new Array(count);
      for (var i = 0; i < count; i++) {
        sizes[i] = constant || u32(moovBytes, tables.stsz + 12 + i * 4);
      }

      var co64 = tables.co64 !== undefined;
      var chunkTable = co64 ? tables.co64 : tables.stco;
      var chunkCount = u32(moovBytes, chunkTable + 4);
      var chunkOffsets = new Array(chunkCount);
      for (var c = 0; c < chunkCount; c++) {
        chunkOffsets[c] = co64
          ? u64(moovBytes, chunkTable + 8 + c * 8)
          : u32(moovBytes, chunkTable + 8 + c * 4);
      }

      var entryCount = u32(moovBytes, tables.stsc + 4);
      var entries = new Array(entryCount);
      for (var e = 0; e < entryCount; e++) {
        entries[e] = {
          firstChunk: u32(moovBytes, tables.stsc + 8 + e * 12),
          perChunk: u32(moovBytes, tables.stsc + 12 + e * 12)
        };
      }

      var samples = [];
      var sampleIndex = 0;
      for (var e2 = 0; e2 < entries.length && sampleIndex < count; e2++) {
        var first = entries[e2].firstChunk;
        var last = e2 + 1 < entries.length
          ? entries[e2 + 1].firstChunk - 1
          : chunkCount;
        for (var chunk = first; chunk <= last && sampleIndex < count; chunk++) {
          var offset = chunkOffsets[chunk - 1];
          for (var s = 0; s < entries[e2].perChunk && sampleIndex < count; s++) {
            samples.push({ offset: offset, size: sizes[sampleIndex] });
            offset += sizes[sampleIndex];
            sampleIndex++;
          }
        }
      }
      return samples;
    }
    return [];
  }

  function makeTooBox(text) {
    var payload = new TextEncoder().encode(text);
    var size = 24 + payload.length;
    var out = new Uint8Array(size);
    var dv = dataView(out);
    dv.setUint32(0, size);
    out[4] = 0xa9;
    out[5] = 0x74;
    out[6] = 0x6f;
    out[7] = 0x6f;
    dv.setUint32(8, 16 + payload.length);
    out[12] = 0x64;
    out[13] = 0x61;
    out[14] = 0x74;
    out[15] = 0x61;
    dv.setUint32(16, 1);
    dv.setUint32(20, 0);
    out.set(payload, 24);
    return out;
  }

  function adjustChunkOffsets(bytes, start, end, delta) {
    var dv = dataView(bytes);
    for (var box of boxes(bytes, start, end)) {
      if (box.type === 'stco' || box.type === 'co64') {
        var count = dv.getUint32(box.offset + box.header + 4);
        var base = box.offset + box.header + 8;
        for (var i = 0; i < count; i++) {
          if (box.type === 'stco') {
            dv.setUint32(base + i * 4, (dv.getUint32(base + i * 4) + delta) >>> 0);
          } else {
            dv.setBigUint64(base + i * 8,
              dv.getBigUint64(base + i * 8) + BigInt(delta));
          }
        }
      } else if (CONTAINER_BOXES.has(box.type)) {
        adjustChunkOffsets(bytes, box.offset + box.header, box.offset + box.size, delta);
      }
    }
  }

  /* Rewrite the ©too encoder tag when an ilst atom is present.
   * Returns { bytes: newMoov, delta } or null when there is no ilst. */
  function rewriteMetadata(moovBytes, options) {
    options = options || {};
    var path = findPath(moovBytes, 0, moovBytes.length,
      ['moov', 'udta', 'meta', 'ilst']);
    if (!path) return null;

    var moov = path[0];
    var ilst = path[path.length - 1];
    var moovStart = moov.offset;
    var moovSize = moov.size;
    var rel = function (absolute) { return absolute - moovStart; };

    var work = moovBytes.slice(moovStart, moovStart + moovSize);
    var ilstStart = rel(ilst.offset) + ilst.header;
    var ilstEnd = rel(ilst.offset) + ilst.size;

    var remove = [];
    for (var box of boxes(work, ilstStart, ilstEnd)) {
      if (box.type === '\u00a9too') remove.push(box);
    }
    var removed = 0;
    for (var i = remove.length - 1; i >= 0; i--) {
      var victim = remove[i];
      var shrunk = new Uint8Array(work.length - victim.size);
      shrunk.set(work.subarray(0, victim.offset), 0);
      shrunk.set(work.subarray(victim.offset + victim.size), victim.offset);
      work = shrunk;
      removed += victim.size;
    }

    var too = makeTooBox(options.encoder || TAG.encoder);
    var insertAt = ilstEnd - removed;
    var outMoov = new Uint8Array(work.length + too.length);
    outMoov.set(work.subarray(0, insertAt), 0);
    outMoov.set(too, insertAt);
    outMoov.set(work.subarray(insertAt), insertAt + too.length);

    var delta = too.length - removed;
    if (delta !== 0) {
      var dv = dataView(outMoov);
      for (var part of path) {
        var at = part.offset - moovStart;
        if (part.header === 16) {
          dv.setBigUint64(at + 8, BigInt(part.size + delta));
        } else {
          dv.setUint32(at, part.size + delta);
        }
      }
      if (options.mdatAfter) {
        adjustChunkOffsets(outMoov, 0, outMoov.length, delta);
      }
    }
    return { bytes: outMoov, delta: delta };
  }

  /* Work out every byte-range edit relative to the original file. */
  function planPatch(moovBytes, options) {
    options = options || {};
    var info = analyzeMoov(moovBytes, options);
    if (!info.ok) {
      throw codedError(info.error, 'This file could not be read as an MP4.');
    }

    var frames = options.frames || DEFAULT_FRAMES;
    var samples = audioSamples(moovBytes);
    if (samples.length < frames) {
      throw codedError('NO_AUDIO', 'No AAC audio tail to patch.');
    }

    var audioEdits = [];
    for (var i = samples.length - frames; i < samples.length; i++) {
      var sample = samples[i];
      if (sample.size < SILENT_TAIL.length) {
        throw codedError('AUDIO_TOO_SMALL', 'Audio packet is too small to patch.');
      }
      var bytes = new Uint8Array(sample.size);
      bytes.set(SILENT_TAIL, 0);
      audioEdits.push({
        start: sample.offset,
        end: sample.offset + sample.size,
        bytes: bytes
      });
    }

    var meta = null;
    if (options.metadata !== false) {
      meta = rewriteMetadata(moovBytes, {
        encoder: options.encoder || TAG.encoder,
        mdatAfter: !!options.mdatAfter
      });
    }

    return {
      info: info,
      audioSamples: samples.length,
      audioEdits: audioEdits,
      newMoov: meta ? meta.bytes : null,
      metadataPatched: !!meta,
      moovDelta: meta ? meta.delta : 0
    };
  }

  /* Convenience in-memory path used by tests and simple environments. */
  function patchFull(bytes, options) {
    options = options || {};
    if (!bytes || bytes.length < 16 || typeAt(bytes, 4) !== 'ftyp') {
      throw codedError('not-mp4', 'This is not an MP4 or MOV file.');
    }
    var top = Array.from(boxes(bytes, 0, bytes.length));
    var moov = null;
    for (var i = 0; i < top.length; i++) {
      if (top[i].type === 'moov') { moov = top[i]; break; }
    }
    if (!moov) throw codedError('no-moov', 'No movie header was found.');

    var mdatAfter = false;
    for (var j = 0; j < top.length; j++) {
      if (top[j].type === 'mdat' && top[j].offset > moov.offset) mdatAfter = true;
    }
    var majorBrand = typeAt(bytes, 8);
    var moovBytes = bytes.subarray(moov.offset, moov.offset + moov.size);
    var plan = planPatch(moovBytes, {
      majorBrand: majorBrand,
      mdatAfter: mdatAfter,
      frames: options.frames,
      encoder: options.encoder,
      metadata: options.metadata
    });

    var edits = plan.audioEdits.slice();
    if (plan.newMoov) {
      edits.push({
        start: moov.offset,
        end: moov.offset + moov.size,
        bytes: plan.newMoov
      });
    }
    edits.sort(function (a, b) { return a.start - b.start; });

    var parts = [];
    var cursor = 0;
    for (var k = 0; k < edits.length; k++) {
      var edit = edits[k];
      if (edit.start < cursor || edit.end <= edit.start || edit.end > bytes.length) {
        throw codedError('bad-offsets', 'The patch offsets fall outside this file.');
      }
      if (edit.start > cursor) parts.push(bytes.subarray(cursor, edit.start));
      parts.push(edit.bytes);
      cursor = edit.end;
    }
    if (cursor < bytes.length) parts.push(bytes.subarray(cursor));

    var total = 0;
    for (var p = 0; p < parts.length; p++) total += parts[p].length;
    var out = new Uint8Array(total);
    var at = 0;
    for (var q = 0; q < parts.length; q++) {
      out.set(parts[q], at);
      at += parts[q].length;
    }

    return {
      bytes: out,
      info: plan.info,
      audioSamplesPatched: plan.audioSamples,
      metadataPatched: plan.metadataPatched
    };
  }

  function qualityLabel(info) {
    var shortSide = Math.min((info && info.width) || 0, (info && info.height) || 0);
    if (shortSide >= 2160) return '4K';
    if (shortSide >= 1440) return '2K';
    if (shortSide >= 1080) return '1080';
    if (shortSide >= 720) return '720';
    if (shortSide >= 480) return '480';
    return shortSide > 0 ? String(Math.round(shortSide)) : 'HD';
  }

  function fpsLabel(info) {
    var fps = Math.round((info && info.fps) || 0);
    return fps > 0 ? String(fps) : '\u2014';
  }

  return {
    analyzeMoov: analyzeMoov,
    audioSamples: audioSamples,
    rewriteMetadata: rewriteMetadata,
    planPatch: planPatch,
    patchFull: patchFull,
    qualityLabel: qualityLabel,
    fpsLabel: fpsLabel,
    SILENT_TAIL: SILENT_TAIL,
    TAG: TAG
  };
});
