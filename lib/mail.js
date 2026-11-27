'use strict';
const nodemailer = require('nodemailer');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fail } = require('./calculation');
const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function mode() { return process.env.MAIL_MODE === 'smtp' ? 'smtp' : 'preview'; }
function configIssue() {
  if(!['SMTP_HOST','SMTP_USER','SMTP_PASS','MAIL_FROM'].every(k=>!!process.env[k]?.trim()))return 'SMTP 연결 정보가 누락되었습니다. .env 설정을 확인하세요.';
  if(/\.example\.?$/i.test(process.env.SMTP_HOST.trim()) || /@[^@]*\.example\s*$/i.test(process.env.MAIL_FROM) || process.env.SMTP_USER==='your_account' || process.env.SMTP_PASS==='your_local_secret')return 'SMTP 설정에 예시값이 있습니다. 실제 메일 서버·계정·앱 비밀번호·발신 주소로 교체하세요.';
  const port=Number(process.env.SMTP_PORT || 587);
  if(!Number.isInteger(port)||port<1||port>65535)return 'SMTP_PORT는 1~65535의 정수여야 합니다.';
  if(process.env.SMTP_SECURE && !['true','false'].includes(process.env.SMTP_SECURE))return 'SMTP_SECURE는 true 또는 false여야 합니다.';
  return null;
}
function configured() { return configIssue()===null; }
function smtp() {
  if (!configured()) fail(configIssue(),503);
  return nodemailer.createTransport({ host:process.env.SMTP_HOST,port:Number(process.env.SMTP_PORT || 587),secure:process.env.SMTP_SECURE==='true',auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASS},connectionTimeout:10000,greetingTimeout:10000,socketTimeout:20000,disableFileAccess:true,disableUrlAccess:true });
}
function compose(order, recipient) {
  const to = String(recipient === undefined ? (order.customer.email || '') : recipient).trim();
  if(!/^[^\s<>@,;\r\n]+@[^\s<>@,;\r\n]+\.[^\s<>@,;\r\n]+$/.test(to)) fail('유효한 수신 이메일 주소 1개를 입력하세요.');
  const number = v=>Number(v).toLocaleString('ko-KR',{maximumFractionDigits:6});
  const text = `견적 요청\n\n요청번호: ${order.id}\n접수: ${order.createdAt}\n거래처: ${order.customer.name}\n담당자: ${order.customer.contact || '-'}\n품목: ${order.item.name} / ${order.item.specification}\n재질: ${order.material.name}\n계산용 밀도: ${order.density} g/cm³\n형상: ${order.shape || '-'}\n치수(mm): ${JSON.stringify(order.dimensions)}\n개당 부피: ${number(order.volume)} cm³\n수량: ${order.quantity} 개\n개당 중량: ${number(order.unitWeight)} kg\n총중량: ${number(order.totalWeight)} kg\n요청사항: ${order.note || '-'}\n\n기준정보 밀도를 적용한 이론 중량입니다. 가공 공차·손실은 포함하지 않습니다.\n해당 내용의 견적을 회신 부탁드립니다.`;
  const subject = `[견적요청] ${order.customer.name} / ${order.item.name} / ${order.quantity}개`.replace(/[\r\n]/g,' ');
  return { from:process.env.MAIL_FROM || 'quote@localhost.invalid',to,subject,text,html:`<div style="font:15px/1.8 sans-serif;color:#183344"><h2>견적 요청</h2><pre style="font:inherit;white-space:pre-wrap">${escape(text)}</pre></div>` };
}
async function testFile(order, to, root) {
  const mail = compose(order,to);
  const result = await nodemailer.createTransport({streamTransport:true,buffer:true,newline:'windows',disableFileAccess:true,disableUrlAccess:true}).sendMail(mail);
  const dir = path.join(root,'runtime','outbox'); await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(dir,`${order.id}.eml`),result.message);
  return result.message;
}
module.exports = { mode,configIssue,configured,smtp,compose,testFile };


