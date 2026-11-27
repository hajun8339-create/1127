const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const ExcelJS = require('exceljs');
const ROOT = path.resolve(__dirname, '..');
const names = ['거래처내역.xlsx', '품목내역.xlsx', '재질정보.xlsx', '주문내역.xlsx'];
async function setup() {
  const source = path.resolve(ROOT, '../1127특강/excel');
  const dest = path.join(ROOT, 'data');
  await fs.mkdir(dest, { recursive: true });
  const manifest = [];
  for (const name of names) {
    const from = path.join(source, name), to = path.join(dest, name);
    try { await fs.copyFile(from, to, require('node:fs').constants.COPYFILE_EXCL); }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
    const original = await fs.readFile(from), copy = await fs.readFile(to);
    manifest.push({ file: name, original: from, originalSHA256: crypto.createHash('sha256').update(original).digest('hex'), dataSHA256: crypto.createHash('sha256').update(copy).digest('hex') });
  }
  await fs.writeFile(path.join(ROOT, 'data', 'source-manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify(manifest, null, 2));
}
setup().catch(e => { console.error(e.message); process.exitCode = 1; });
