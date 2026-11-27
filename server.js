'use strict';
require('dotenv').config({quiet:true});
const express = require('express');
const path = require('node:path');
const fs = require('node:fs/promises');
const { Store, FILES } = require('./lib/store');
const mail = require('./lib/mail');
const { fail } = require('./lib/calculation');
const ROOT = __dirname;
function createApp(store, root = ROOT) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req,res,next)=>{
    const host = req.headers.host?.split(':')[0];
    if(!['localhost','127.0.0.1'].includes(host)) return res.status(403).json({error:'로컬 주소로 접속하세요.'});
    res.set({'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cache-Control':'no-store','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});
    if(!['GET','HEAD'].includes(req.method)) {
      if(req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return res.status(403).json({error:'다른 사이트에서의 요청은 허용되지 않습니다.'});
      if(!req.is('application/json')) return res.status(415).json({error:'JSON 요청만 허용됩니다.'});
    }
    next();
  });
  app.use(express.json({limit:'50kb'}));
  app.get('/api/health',async(req,res)=>{
    const files = [];
    for(const [kind,[name]] of Object.entries(FILES)) {
      try { const t=await store.readSource(kind); files.push({kind,file:name,ok:true,rows:t.rows.length}); }
      catch(e) { files.push({kind,file:name,ok:false,error:e.code || e.message}); }
    }
    let ordersOk=true; try{await store.readOrders();}catch{ordersOk=false;}
    const ok=files.every(f=>f.ok)&&ordersOk;
    res.status(ok?200:503).json({ok,node:process.version,files,orders:{file:'public/주문내역.xlsx',ok:ordersOk},mailMode:mail.mode(),smtpConfigured:mail.configured(),smtpIssue:mail.configIssue(),sourceReadOnly:true});
  });
  app.get('/api/materials',async(req,res)=>res.json(await store.list('materials')));
  app.get('/api/customers',async(req,res)=>{
    if(req.query.q !== undefined && typeof req.query.q !== 'string') fail('검색어는 문자열 1개로 입력하세요.');
    const query=(req.query.q || '').trim().toLocaleLowerCase('ko-KR');
    if(query.length>200) fail('검색어는 200자까지 입력할 수 있습니다.');
    const customers=await store.list('customers');
    res.json(customers.filter(customer=>[customer.id,customer.name,customer.contact].some(value=>String(value ?? '').toLocaleLowerCase('ko-KR').includes(query))));
  });
  app.get('/api/items',async(req,res)=>{
    if(req.query.q !== undefined && typeof req.query.q !== 'string') fail('검색어는 문자열 1개로 입력하세요.');
    const query=(req.query.q || '').trim().toLocaleLowerCase('ko-KR');
    if(query.length>200) fail('검색어는 200자까지 입력할 수 있습니다.');
    const items=await store.list('items');
    res.json(items.filter(item=>[item.id,item.name,item.specification].some(value=>String(value ?? '').toLocaleLowerCase('ko-KR').includes(query))));
  });
  app.post('/api/calculate',async(req,res)=>res.json(await store.build(req.body)));
  app.get('/api/orders',async(req,res)=>res.json(await store.listOrders()));
  app.post('/api/orders',async(req,res)=>res.status(201).json(await store.save(req.body)));
  app.delete('/api/orders/:id',async(req,res)=>{await store.remove(req.params.id);res.json({ok:true});});
  app.get('/api/orders/download',async(req,res,next)=>{await store.pending;res.download(store.ordersFile,'주문내역.xlsx',e=>{if(e)next(e);});});
  app.post('/api/orders/:id/mail-preview',async(req,res)=>res.json(mail.compose(await store.get(req.params.id),req.body.to)));
  app.post('/api/orders/:id/mail-test',async(req,res)=>{
    const buffer=await mail.testFile(await store.get(req.params.id),req.body.to,root);
    res.set({'Content-Type':'message/rfc822','Content-Disposition':`attachment; filename="quote-${req.params.id}.eml"`}).send(buffer);
  });
  app.get('/api/orders/:id/mail-file',async(req,res,next)=>{
    const order=await store.get(req.params.id);
    res.download(path.join(root,'runtime','outbox',`${order.id}.eml`),`quote-${order.id}.eml`,e=>{if(e)next(e);});
  });
  const sending=new Set(), lastSent=new Map();
  app.post('/api/orders/:id/mail-send',async(req,res)=>{
    if(req.body.confirm !== true) fail('미리보기에서 수신자와 본문을 확인한 후 처리하세요.');
    const id=req.params.id;
    if(sending.has(id) || Date.now()-(lastSent.get(id)||0)<60000) fail('중복 처리를 방지하기 위해 1분 뒤 다시 시도하세요.',409);
    // Lock before any asynchronous read so simultaneous requests cannot pass together.
    sending.add(id);
    let transporter;
    try {
      const order=await store.get(id);
      const message=mail.compose(order,req.body.to);
      if(mail.mode()==='preview'){
        await mail.testFile(order,message.to,root);
        lastSent.set(id,Date.now());
        return res.json({ok:true,mode:'preview',sent:false,downloadUrl:`/api/orders/${encodeURIComponent(id)}/mail-file`,message:'미리보기 .eml 파일을 만들었습니다. 실제 메일은 발송하지 않았습니다.'});
      }
      transporter=mail.smtp();
      const result=await transporter.sendMail(message);
      if(!result.accepted?.length || result.rejected?.length) fail('SMTP 서버가 수신자를 거부했습니다.',502);
      lastSent.set(id,Date.now());
      await fs.mkdir(path.join(root,'runtime'),{recursive:true});
      await fs.appendFile(path.join(root,'runtime','mail-events.jsonl'),JSON.stringify({orderId:id,to:message.to,messageId:result.messageId,time:new Date().toISOString()})+'\n').catch(e=>console.error('메일 기록 저장 실패:',e.code));
      res.json({ok:true,mode:'smtp',sent:true,messageId:result.messageId,message:'SMTP 서버가 메일을 접수했습니다. 수신함 도착 여부는 수신 측에서 확인하세요.'});
    } finally { sending.delete(id); transporter?.close(); }
  });  // Explicit asset allowlist: source files, environment variables and runtime are never served.
  for(const name of ['index.html','styles.css','app.js']) app.get(name==='index.html'?'/':`/${name}`,(req,res)=>res.sendFile(path.join(ROOT,'public',name)));
  app.use((req,res)=>res.status(404).json({error:'주소를 찾을 수 없습니다.'}));
  app.use((err,req,res,next)=>{
    console.error(`[${req.method} ${req.path}]`,err.code || err.type || (err.status ? err.message : 'INTERNAL_ERROR'));
    let status=err.status || 500, message=err.message;
    if(err.code==='ENOENT') {status=503;message='필요한 엑셀 파일이 없습니다. data 폴더와 DATA_DIR 설정을 확인하세요.';}
    else if(!err.status && err.type!=='entity.parse.failed') {message='처리 중 오류가 발생했습니다. 서버 로그를 확인하세요. Excel 파일이 열려 있다면 닫고 다시 시도하세요.';}
    if(req.path.endsWith('/mail-send') && mail.mode()==='smtp' && !err.status) {status=502;message=`SMTP 전송 실패 (${err.code || 'UNKNOWN'}). 메일 서버 주소·포트·앱 비밀번호를 확인하세요. 수신 여부 확인 후 재시도하세요.`;}
    res.status(status).json({error:message});
  });
  return app;
}
async function start() {
  const dataDir=path.resolve(ROOT,process.env.DATA_DIR || 'data');
  const store=new Store(ROOT,dataDir);
  await store.init();
  const port=Number(process.env.PORT || 3000);
  const server=createApp(store).listen(port,'127.0.0.1',()=>console.log(`견적 요청 앱: http://localhost:${port}\nHealth: http://localhost:${port}/api/health\n재질: http://localhost:${port}/api/materials\n원본: 읽기 전용 / 주문: public/주문내역.xlsx`));
  server.on('error',e=>{console.error(e.code==='EADDRINUSE'?`${port} 포트가 이미 사용 중입니다. .env에서 PORT를 변경하세요.`:e.message);process.exitCode=1;});
}
if(require.main===module) start().catch(e=>{console.error('시작 실패:',e.message,'\ndata/의 엑셀 4개와 시트 이름을 확인하세요.');process.exitCode=1;});
module.exports={createApp};




