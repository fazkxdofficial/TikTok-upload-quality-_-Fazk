/* Fazk Uploader — processing worker.
 *
 * The worker never loads the whole video into memory. It walks the top-level
 * MP4 boxes, reads only the `moov` box, plans the container-level patch, and
 * rebuilds the result as a Blob composed from slices of the original file plus
 * the small patched regions. Video frames are therefore copied verbatim, with
 * no re-encode and practically no extra memory.
 */
importScripts('patcher.js');

var P = self.FazkPatcher;

function post(message) {
  self.postMessage(message);
}

function codedError(code, message) {
  var err = new Error(message || code);
  err.code = code;
  return err;
}

function typeOf(head, offset) {
  return String.fromCharCode(
    head[offset], head[offset + 1], head[offset + 2], head[offset + 3]
  );
}

async function scanTopLevel(blob) {
  var boxes = [];
  var offset = 0;
  var limit = blob.size;
  var guard = 0;

  while (offset + 8 <= limit && guard < 4096) {
    guard++;
    var head = new Uint8Array(await blob.slice(offset, offset + 16).arrayBuffer());
    if (head.length < 8) break;
    var dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
    var size = dv.getUint32(0);
    var type = typeOf(head, 4);
    var header = 8;

    if (size === 1) {
      if (head.length < 16) break;
      size = Number(dv.getBigUint64(8));
      header = 16;
    } else if (size === 0) {
      size = limit - offset;
    }
    if (size < header || offset + size > limit) break;

    boxes.push({ type: type, offset: offset, size: size, header: header });
    offset += size;
  }
  return boxes;
}

async function patchBlob(blob, options, progress) {
  if (!blob || blob.size < 16) {
    throw codedError('not-mp4', 'That doesn\u2019t look like an MP4 or MOV video.');
  }

  progress(2, 'reading');
  var top = await scanTopLevel(blob);
  if (!top.length || top[0].type !== 'ftyp') {
    throw codedError('not-mp4', 'That doesn\u2019t look like an MP4 or MOV video.');
  }

  var brandBytes = new Uint8Array(
    await blob.slice(8, Math.min(12, blob.size)).arrayBuffer()
  );
  var majorBrand = brandBytes.length === 4 ? typeOf(brandBytes, 0) : 'isom';

  var moov = null;
  for (var i = 0; i < top.length; i++) {
    if (top[i].type === 'moov') { moov = top[i]; break; }
  }
  if (!moov) throw codedError('no-moov', 'No movie header was found in that file.');

  var mdatAfter = false;
  for (var j = 0; j < top.length; j++) {
    if (top[j].type === 'mdat' && top[j].offset > moov.offset) {
      mdatAfter = true;
      break;
    }
  }

  progress(8, 'analyzing');
  var moovBytes = new Uint8Array(
    await blob.slice(moov.offset, moov.offset + moov.size).arrayBuffer()
  );
  if (moovBytes.length !== moov.size) {
    throw codedError('no-moov', 'The movie header is incomplete.');
  }

  var plan = P.planPatch(moovBytes, {
    majorBrand: majorBrand,
    mdatAfter: mdatAfter,
    frames: options.frames,
    encoder: options.encoder,
    metadata: options.metadata
  });

  progress(28, 'patching');

  var edits = plan.audioEdits.map(function (edit) {
    return { start: edit.start, end: edit.end, bytes: edit.bytes };
  });
  if (plan.newMoov) {
    edits.push({
      start: moov.offset,
      end: moov.offset + moov.size,
      bytes: plan.newMoov
    });
  }
  edits.sort(function (a, b) { return a.start - b.start; });

  var cursor = 0;
  for (var k = 0; k < edits.length; k++) {
    var check = edits[k];
    if (!(check.start >= 0) || check.end <= check.start || check.end > blob.size) {
      throw codedError('bad-offsets', 'The patch offsets fall outside this file.');
    }
    if (check.start < cursor) {
      throw codedError('bad-offsets', 'The patch ranges overlap unexpectedly.');
    }
    cursor = check.end;
  }

  progress(82, 'building');
  var parts = [];
  cursor = 0;
  for (var m = 0; m < edits.length; m++) {
    var edit = edits[m];
    if (edit.start > cursor) parts.push(blob.slice(cursor, edit.start));
    parts.push(edit.bytes);
    cursor = edit.end;
  }
  if (cursor < blob.size) parts.push(blob.slice(cursor));

  var output = new Blob(parts, { type: 'video/mp4' });
  progress(100, 'done');

  return {
    blob: output,
    info: plan.info,
    audioSamplesPatched: plan.audioSamples,
    metadataPatched: plan.metadataPatched,
    bytes: output.size
  };
}

self.onmessage = async function (event) {
  var data = event.data || {};
  if (data.type !== 'patch') return;
  var id = data.id;
  try {
    var result = await patchBlob(data.file, data.options || {}, function (pct, stage) {
      post({ type: 'progress', id: id, pct: pct, stage: stage });
    });
    post({
      type: 'done',
      id: id,
      blob: result.blob,
      info: result.info,
      audioSamplesPatched: result.audioSamplesPatched,
      metadataPatched: result.metadataPatched,
      bytes: result.bytes
    });
  } catch (error) {
    post({
      type: 'error',
      id: id,
      code: (error && error.code) || 'error',
      message: (error && error.message) || 'Processing failed.'
    });
  }
};
