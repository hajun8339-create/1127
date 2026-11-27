const ExcelJS = require('exceljs');
const fs = require('node:fs/promises');
const path = require('node:path');
(async()=> {const dir=path.resolve('../1127특강/excel'); for(const name of ['거래처내역','품목내역','재질정보','주문내역']) {const w=new ExcelJS.Workbook();await w.xlsx.readFile(path.join(dir,name+'.xlsx')); console.log(JSON.stringify({file:name,sheets:w.worksheets.map(s=>({name:s.name,rows:s.rowCount,columns:s.columnCount,sample:[1,2,3,4].map(i=>s.getRow(i).values)}))}));}})().catch(console.error);
