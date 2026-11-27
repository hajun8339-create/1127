'use strict';
const ExcelJS = require('exceljs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { calculate, fail } = require('./calculation');
const FILES = { customers: ['거래처내역.xlsx','거래처'], items: ['품목내역.xlsx','품목'], materials: ['재질정보.xlsx','재질'], orders: ['주문내역.xlsx','주문'] };
function scalar(value) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if ('result' in value) return scalar(value.result);
  if (value.richText) return value.richText.map(t=>t.text).join('');
  if (value.text) return value.text;
  return '';
}
function table(sheet) {
  if (!sheet) fail('엑셀에 필요한 시트가 없습니다.', 503);
  const headers = sheet.getRow(1).values.slice(1).map(scalar);
  const rows = [];
  sheet.eachRow((row, i) => { if (i > 1 && row.hasValues) { const obj = {}; headers.forEach((h, j) => { if(h) obj[h] = scalar(row.getCell(j+1).value); }); rows.push(obj); } });
  return { headers, rows };
}
class Store {
  constructor(root, dataDir) {
    this.root = root; this.dataDir = dataDir;
    this.ordersFile = path.join(root, 'public', '주문내역.xlsx');
    this.pending = Promise.resolve();
  }
  async readSource(kind) {
    const [name, sheet] = FILES[kind], workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(path.join(this.dataDir, name));
    return table(workbook.getWorksheet(sheet));
  }
  async list(kind) {
    const { rows } = await this.readSource(kind);
    const active = rows.filter(r => String(r['사용여부']).trim().toUpperCase() === 'Y');
    if (kind === 'materials') return active.map(r=>({ id:String(r['재질코드']), name:r['재질명'], density:Number(r['계산용밀도_g_cm3']), note:r['비고'] || '' }));
    if (kind === 'customers') return active.map(r=>({ id:String(r['거래처코드']), name:r['거래처명'], contact:r['담당자'], email:r['이메일'], phone:r['전화번호'] }));
    return active.map(r=>({ id:String(r['품목코드']), name:r['품목명'], specification:r['규격'], unit:r['단위'] }));
  }
  async init() {
    for (const kind of Object.keys(FILES)) await this.readSource(kind);
    await fs.mkdir(path.dirname(this.ordersFile), { recursive:true });
    try { await fs.copyFile(path.join(this.dataDir, FILES.orders[0]), this.ordersFile, require('node:fs').constants.COPYFILE_EXCL); }
    catch(e) { if(e.code !== 'EEXIST') throw e; }
    await this.readOrders();
  }
  async readOrders() {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(this.ordersFile);
    const sheet = workbook.getWorksheet('주문');
    const { rows, headers } = table(sheet);
    if (!headers.includes('요청ID')) fail('주문 파일에 요청ID 열이 없습니다.',503);
    return { workbook, sheet, headers, rows };
  }
  serialize(fn) {
    const job = this.pending.then(fn);
    this.pending = job.catch(()=>{});
    return job;
  }
  async commit(workbook) {
    const temp = this.ordersFile + '.' + randomUUID() + '.tmp';
    try { await workbook.xlsx.writeFile(temp); await fs.rename(temp, this.ordersFile); }
    catch(e) { await fs.unlink(temp).catch(()=>{}); if(['EACCES','EPERM','EBUSY'].includes(e.code)) fail('주문내역.xlsx가 Excel에서 열려 있습니다. 파일을 닫고 다시 시도하세요.',423); throw e; }
  }
  async build(input) {
    if(!input || typeof input!=='object' || Array.isArray(input)) fail('요청 본문은 JSON 객체여야 합니다.');
    const [customers, items, materials] = await Promise.all(['customers','items','materials'].map(k=>this.list(k)));
    const customer = customers.find(r=>r.id === input.customerId);
    const item = items.find(r=>r.id === input.itemId);
    const material = materials.find(r=>r.id === input.materialId);
    if(!customer || !item || !material) fail('사용 가능한 거래처, 품목, 재질을 선택하세요.');
    const result = calculate({ ...input, shape: input.shape ?? 'volume' }, material.density);
    const note = String(input.note || '').trim();
    if(note.length > 2000) fail('요청사항은 2,000자까지 입력할 수 있습니다.');
    return { ...result, customer, item, material, note };
  }
  async listOrders() { await this.pending; return (await this.readOrders()).rows.map(decode).reverse(); }
  async get(id) { const order = (await this.listOrders()).find(r=>r.id===id); if(!order) fail('주문을 찾을 수 없습니다.',404); return order; }
  async save(input) {
    return this.serialize(async()=> {
      const order = { ...await this.build(input), id:randomUUID(), createdAt:new Date().toISOString() };
      const { workbook, sheet, headers } = await this.readOrders();
      const values = encode(order);
      for (const key of Object.keys(values)) if(!headers.includes(key)) { headers.push(key); sheet.getCell(1,headers.length).value=key; }
      sheet.addRow(headers.map(key=>values[key] ?? ''));
      sheet.getRow(1).font = { bold:true, color:{argb:'FFFFFFFF'} };
      sheet.getRow(1).fill = {type:'pattern',pattern:'solid',fgColor:{argb:'FF164E63'}};
      sheet.views = [{state:'frozen',ySplit:1}];
      sheet.columns.forEach(c=>{ c.width = Math.max(c.width || 0, 18); });
      await this.commit(workbook);
      return order;
    });
  }
  async remove(id) {
    return this.serialize(async()=> {
      const { workbook, sheet, headers } = await this.readOrders();
      const col = headers.indexOf('요청ID')+1;
      // Resolve the stable request ID from the current workbook on every deletion.
      // A caller-supplied Excel row number is never accepted as a position.
      const matches = [];
      sheet.eachRow((row,i)=>{ if(i>1 && String(scalar(row.getCell(col).value))===id) matches.push(i); });
      if(matches.length===0) fail('주문을 찾을 수 없습니다.',404);
      if(matches.length>1) fail('중복 요청ID가 있어 삭제하지 않았습니다. 주문 파일을 확인하세요.',409);
      sheet.spliceRows(matches[0],1); await this.commit(workbook);
    });
  }
}
function encode(o) { return { '요청ID':o.id,'접수일시':o.createdAt,'거래처코드':o.customer.id,'거래처명':o.customer.name,'담당자':o.customer.contact,'품목코드':o.item.id,'품목명':o.item.name,'규격':o.item.specification,'재질코드':o.material.id,'재질명':o.material.name,'적용밀도_g_cm3':o.density,'개당부피_cm3':o.volume,'수량':o.quantity,'개당중량_kg':o.unitWeight,'총중량_kg':o.totalWeight,'이메일':o.customer.email,'형상':o.shape,'치수_JSON':JSON.stringify(o.dimensions),'요청사항':o.note }; }
function decode(r) {
  let dimensions = {}; try { dimensions = JSON.parse(r['치수_JSON'] || '{}'); } catch{}
  return { id:String(r['요청ID']),createdAt:r['접수일시'],customer:{id:r['거래처코드'],name:r['거래처명'],contact:r['담당자'],email:r['이메일']},item:{id:r['품목코드'],name:r['품목명'],specification:r['규격']},material:{id:r['재질코드'],name:r['재질명']},density:r['적용밀도_g_cm3'],volume:r['개당부피_cm3'],quantity:r['수량'],unitWeight:r['개당중량_kg'],totalWeight:r['총중량_kg'],shape:r['형상'],dimensions,note:r['요청사항'] || '' };
}
module.exports = { Store, FILES };



