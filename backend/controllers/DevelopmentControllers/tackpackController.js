/**
 * backend/controllers/DevelopmentControllers/tackpackController.js
 *
 * Tackpack upload (chunked, up to 3 GB), version history and "Send to CAD".
 * Files live in frontend/public/Tackpack/ and are named
 * Style-Model_Season_Version-N.ext. Old versions are never deleted or renamed.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { DevelopmentStyle } = require('../../models/model');
const { HttpError } = require('../userControllers/userController');
const { addVersion } = require('../CadSampleDevelopment/cadStatusController');

const PUBLIC_DIR = path.join(__dirname, '../../../frontend/public/Tackpack');
const TMP_DIR = path.join(__dirname, '../../tmp/tackpack');
const MAX_SIZE = 3 * 1024 * 1024 * 1024;
const CHUNK_SIZE = 8 * 1024 * 1024;
const ALLOWED_EXT = ['.pdf', '.zip', '.rar', '.7z'];

const cleanPart = (v) => String(v || '').trim().toUpperCase().replace(/[^A-Z0-9-]+/g, '');
const tackpackName = (style, version, ext) =>
  `${cleanPart(style.styleNo) || 'STYLE'}-${cleanPart(style.modelCode) || 'MODEL'}_${cleanPart(style.season) || 'SEASON'}_Version-${version}${ext}`;

const sessionFile = (id) => path.join(TMP_DIR, id, 'session.json');
const chunkDir = (id) => path.join(TMP_DIR, id, 'chunks');
const chunkFile = (id, i) => path.join(chunkDir(id), `${String(i).padStart(6, '0')}.bin`);

async function readSession(uploadId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(uploadId || ''))) throw new HttpError(404, 'Upload session not found.');
  try {
    return JSON.parse(await fs.promises.readFile(sessionFile(uploadId), 'utf8'));
  } catch {
    throw new HttpError(404, 'Upload session not found. Start the upload again.');
  }
}

async function loadStyle(id) {
  const style = DevelopmentStyle.base.isValidObjectId(id) && (await DevelopmentStyle.findById(id));
  if (!style) throw new HttpError(404, 'Style not found.');
  return style;
}

// Version files are kept for good, so these two deliberately do nothing.
// styleController still calls them.
function removeTackpackFile() {}
async function renameTackpackForStyle() {}

const toClient = (t) =>
  t
    ? {
        fileName: t.fileName,
        path: t.path,
        size: t.size,
        mimeType: t.mimeType || '',
        uploadedAt: t.uploadedAt,
        uploadedBy: t.uploadedBy || '',
        version: t.version || 1,
      }
    : null;

/** POST /api/styles/:id/tackpack/init */
async function initUpload(req, res, next) {
  try {
    const style = await loadStyle(req.params.id);
    const fileName = String(req.body?.fileName || '').trim();
    const size = Number(req.body?.size);
    const mimeType = String(req.body?.mimeType || '').trim().slice(0, 150);
    const ext = path.extname(fileName).toLowerCase();

    if (!fileName) throw new HttpError(400, 'Select a Tackpack file.');
    if (!ALLOWED_EXT.includes(ext)) throw new HttpError(400, 'Tackpack must be a PDF, ZIP, RAR or 7Z file.');
    if (!Number.isFinite(size) || size <= 0) throw new HttpError(400, 'Tackpack file size is not valid.');
    if (size > MAX_SIZE) throw new HttpError(400, 'Tackpack must be 3GB or smaller.');

    const uploadId = crypto.randomUUID();
    await fs.promises.mkdir(chunkDir(uploadId), { recursive: true });
    await fs.promises.writeFile(
      sessionFile(uploadId),
      JSON.stringify({ uploadId, styleId: String(style._id), size, ext, fileName, mimeType, createdAt: new Date().toISOString() }),
      'utf8'
    );
    res.status(201).json({ uploadId, chunkSize: CHUNK_SIZE });
  } catch (error) {
    next(error);
  }
}

/** PUT /api/styles/:id/tackpack/chunk/:uploadId/:index (raw binary body) */
async function uploadChunk(req, res, next) {
  try {
    const { uploadId, index } = req.params;
    const session = await readSession(uploadId);
    if (session.styleId !== String(req.params.id)) throw new HttpError(400, 'This upload belongs to another style.');
    const i = Number(index);
    if (!Number.isInteger(i) || i < 0) throw new HttpError(400, 'Chunk number is not valid.');
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'The chunk is empty.');
    await fs.promises.writeFile(chunkFile(uploadId, i), req.body);
    res.json({ index: i, received: req.body.length });
  } catch (error) {
    next(error);
  }
}

/** POST /api/styles/:id/tackpack/complete: joins the chunks into a NEW version file. */
async function completeUpload(req, res, next) {
  try {
    const uploadId = String(req.body?.uploadId || '').trim();
    const session = await readSession(uploadId);
    if (session.styleId !== String(req.params.id)) throw new HttpError(400, 'This upload belongs to another style.');

    const expected = Math.ceil(session.size / CHUNK_SIZE);
    const files = (await fs.promises.readdir(chunkDir(uploadId)).catch(() => [])).filter((f) => f.endsWith('.bin'));
    if (files.length !== expected) {
      throw new HttpError(409, `Upload is not complete: ${files.length} of ${expected} parts received. Try again.`);
    }

    const style = await loadStyle(req.params.id);
    addVersion(style, style.tackpack); // keep the current file in history
    const version = Math.max(style.tackpack?.version || 0, 0, ...style.techpackVersions.map((v) => v.version)) + 1;
    const fileName = tackpackName(style, version, session.ext);
    const finalPath = path.join(PUBLIC_DIR, fileName);
    const tempPath = `${finalPath}.part`;

    await fs.promises.mkdir(PUBLIC_DIR, { recursive: true });
    const handle = await fs.promises.open(tempPath, 'w');
    let total = 0;
    try {
      for (let i = 0; i < expected; i += 1) {
        const buffer = await fs.promises.readFile(chunkFile(uploadId, i));
        total += buffer.length;
        await handle.write(buffer);
      }
    } finally {
      await handle.close();
    }
    if (total !== session.size) {
      await fs.promises.rm(tempPath, { force: true }).catch(() => {});
      throw new HttpError(409, 'The uploaded file size does not match the file you selected. Try again.');
    }
    await fs.promises.rename(tempPath, finalPath);

    style.tackpack = {
      fileName,
      path: `/Tackpack/${fileName}`,
      size: total,
      mimeType: session.mimeType || '',
      uploadedAt: new Date(),
      uploadedBy: req.currentUser.username,
      version,
    };
    addVersion(style, style.tackpack);
    await style.save();

    await fs.promises.rm(path.join(TMP_DIR, uploadId), { recursive: true, force: true }).catch(() => {});
    res.json({ tackpack: toClient(style.tackpack) });
  } catch (error) {
    next(error);
  }
}

/** DELETE /api/styles/:id/tackpack: clears the current file; history and files stay. */
async function deleteTackpack(req, res, next) {
  try {
    const style = await loadStyle(req.params.id);
    if (!style.tackpack) throw new HttpError(404, 'This style has no Tackpack.');
    addVersion(style, style.tackpack);
    style.tackpack = null;
    await style.save();
    res.json({ ok: true, tackpack: null });
  } catch (error) {
    next(error);
  }
}

/** POST /api/styles/:id/send-to-cad: sending again updates the same record. */
async function sendToCad(req, res, next) {
  try {
    const style = await loadStyle(req.params.id);
    const alreadySent = style.cad?.status === 'Sent';
    style.cad = { status: 'Sent', sentAt: new Date(), sentBy: { userId: req.currentUser._id, username: req.currentUser.username } };
    await style.save();
    res.json({
      alreadySent,
      cad: { status: style.cad.status, sentAt: style.cad.sentAt, sentBy: style.cad.sentBy },
      tackpack: toClient(style.tackpack),
    });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  initUpload,
  uploadChunk,
  completeUpload,
  deleteTackpack,
  sendToCad,
  renameTackpackForStyle,
  tackpackName,
  removeTackpackFile,
  PUBLIC_DIR,
};