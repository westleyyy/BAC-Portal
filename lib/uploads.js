// Payment photo uploads. Files live OUTSIDE /public and are served only through /files/:name after a permission check.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { sniffImage } = require('./imagetype');
const { MAX_ITEMS, MAX_ATTACHMENTS, FILE_NAME_RE } = require('./requests');

const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads'));
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'application/pdf': '.pdf' };
class UploadError extends Error {}

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + EXT[file.mimetype]),   // never the user's file name
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: MAX_ITEMS + MAX_ATTACHMENTS, fields: 200, parts: 260, fieldSize: 8 * 1024 },
  fileFilter: (req, file, cb) => (EXT[file.mimetype] ? cb(null, true) : cb(new UploadError('Files must be JPG, PNG, WEBP or PDF.'))),
});
const anyUpload = upload.any();

const unlink = (p) => fs.unlink(p, () => {});
const removeFiles = (files) => (files || []).forEach((f) => f && f.path && unlink(f.path));
const removeStored = (names) => (names || []).forEach((n) => FILE_NAME_RE.test(n) && unlink(path.join(UPLOAD_DIR, n)));

// Route middleware: parse the multipart form; on failure go back to failPath with a message.
const receive = (failPath) => (req, res, next) => anyUpload(req, res, (err) => {
  if (!err) return next();
  removeFiles(req.files);
  const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Each photo must be 5 MB or smaller.'
    : err instanceof UploadError ? err.message
    : 'The upload could not be processed. Please check the form and try again.';
  req.flash('error', msg);
  res.redirect(typeof failPath === 'function' ? failPath(req) : failPath);
});

// File name shown to people. Never used as a path: files are stored under random names.
function cleanName(raw) {
  let s = String(raw || '');
  if (/^[\u0000-\u00ff]*$/.test(s)) { const u = Buffer.from(s, 'latin1').toString('utf8'); if (!u.includes('\ufffd')) s = u; }   // browsers send UTF-8 names that arrive as latin1
  s = path.basename(s.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim().slice(0, 100);
  return s || 'attachment';
}

// After parsing: sort the files into expense photos (photo_N, images only) and general attachments (PDF or image),
// checking the real file type. Bad files are deleted.
function collectPhotos(req) {
  const byIndex = {};
  const attachments = [];
  let bad = false;
  (req.files || []).forEach((f) => {
    let kind = null;
    try {
      const fd = fs.openSync(f.path, 'r');
      const buf = Buffer.alloc(12);
      fs.readSync(fd, buf, 0, 12, 0);
      fs.closeSync(fd);
      kind = sniffImage(buf);
    } catch (e) { kind = null; }
    const typeOk = kind && '.' + kind === path.extname(f.filename);
    const photo = /^photo_(\d{1,2})$/.exec(f.fieldname);
    if (photo && typeOk && kind !== 'pdf' && Number(photo[1]) < MAX_ITEMS) { byIndex[Number(photo[1])] = f.filename; return; }
    if (f.fieldname === 'attachments' && typeOk) { attachments.push({ file: f.filename, original: cleanName(f.originalname), size: f.size }); return; }
    bad = true;
  });
  if (bad) { removeFiles(req.files); return { byIndex: {}, attachments: [], error: 'Files must be real JPG, PNG, WEBP or PDF files (a photo of payment cannot be a PDF).' }; }
  return { byIndex, attachments, error: null };
}

module.exports = { UPLOAD_DIR, receive, collectPhotos, removeFiles, removeStored };
