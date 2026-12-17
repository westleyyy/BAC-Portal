// Identify an uploaded file by its contents, so a renamed file or a forged Content-Type is rejected.
// Images and PDF by their first bytes; Excel by its container format:
//   .xlsx is a ZIP archive that contains an Excel workbook part (xl/workbook...),
//   .xls is a Microsoft compound document (the old binary Office format).
function sniffImage(b) {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length >= 8 && b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.length >= 12 && b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (b.length >= 5 && b.slice(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  return null;
}

const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const CFB = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

// `b` is the whole file (uploads are 5 MB at most).
function sniffFile(b) {
  const kind = sniffImage(b);
  if (kind) return kind;
  if (b.length >= 4 && b.slice(0, 4).equals(ZIP) && b.includes('xl/workbook')) return 'xlsx';
  if (b.length >= 8 && b.slice(0, 8).equals(CFB)) return 'xls';
  return null;
}

module.exports = { sniffImage, sniffFile };
