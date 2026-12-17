// Request attachment uploads. Files live OUTSIDE /public and are served only through /files/:name after a permission check.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { sniffFile } = require('./imagetype');
const { MAX_ATTACHMENTS, FILE_NAME_RE } = require('./requests');

const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads'));
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const EXT = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'application/pdf': '.pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx', 'application/vnd.ms-excel': '.xls',
};
// Some computers (no Office installed) send Excel files as a generic type: then go by the file name.
// The real contents are checked after the upload either way (collectAttachments).
const GENERIC = ['application/octet-stream', 'application/zip', 'application/x-zip-compressed', 'application/x-ole-storage', ''];
function extOf(file) {
  if (EXT[file.mimetype]) return EXT[file.mimetype];
  const m = /\.(xlsx|xls)$/i.exec(file.originalname || '');
  return m && GENERIC.includes(file.mimetype || '') ? '.' + m[1].toLowerCase() : null;
}
class UploadError extends Error {}
const TYPES_TEXT = 'JPG, PNG, WEBP, PDF or Excel';

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + extOf(file)),   // never the user's file name
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: MAX_ATTACHMENTS + 2, fields: 200, parts: 220, fieldSize: 8 * 1024 },
  fileFilter: (req, file, cb) => (extOf(file) ? cb(null, true) : cb(new UploadError(`Files must be ${TYPES_TEXT}.`))),
});
const anyUpload = upload.any();

const unlink = (p) => fs.unlink(p, () => {});
const removeFiles = (files) => (files || []).forEach((f) => f && f.path && unlink(f.path));
const removeStored = (names) => (names || []).forEach((n) => FILE_NAME_RE.test(n) && unlink(path.join(UPLOAD_DIR, n)));

// Route middleware: parse the multipart form; on failure go back to failPath with a message.
const receive = (failPath) => (req, res, next) => anyUpload(req, res, (err) => {
  if (!err) return next();
  removeFiles(req.files);
  const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Each file must be 5 MB or smaller.'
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

// After parsing: check each attachment's real file type (image, PDF or Excel). Bad files are deleted.
function collectAttachments(req) {
  const attachments = [];
  let bad = false;
  (req.files || []).forEach((f) => {
    let kind = null;
    try { kind = sniffFile(fs.readFileSync(f.path)); } catch (e) { kind = null; }
    const typeOk = kind && '.' + kind === path.extname(f.filename);
    if (f.fieldname === 'attachments' && typeOk) { attachments.push({ file: f.filename, original: cleanName(f.originalname), size: f.size }); return; }
    bad = true;
  });
  if (bad) { removeFiles(req.files); return { attachments: [], error: `Attachments must be real ${TYPES_TEXT} files.` }; }
  return { attachments, error: null };
}

module.exports = { UPLOAD_DIR, receive, collectAttachments, removeFiles, removeStored };
