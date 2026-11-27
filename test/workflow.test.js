'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const ExcelJS=require('exceljs');
const {calculate}=require('../lib/calculation');
const {Store}=require('../lib/store');
const {createApp}=require('../server');
const mail=require('../lib/mail');
test('unit conversions, geometry and input rejection',()=>{
  const c=calculate({shape:'block',dimensions:{width:100,height:100,length:100},quantity:2},7.85);
  assert.equal(c.volume,1000);assert.equal(c.unitWeight,7.85);assert.equal(c.totalWeight,15.7);
  const cylinder=calculate({shape:'cylinder',dimensions:{diameter:100,length:100},quantity:1},2.7);
  assert.ok(Math.abs(cylinder.volume-Math.PI*250)<1e-10);
  const tube=calculate({shape:'tube',dimensions:{outerDiameter:100,innerDiameter:50,length:100},quantity:1},7.85);
  assert.ok(Math.abs(tube.volume-Math.PI*187.5)<1e-10);
  for(const q of [0,-1,1.2,Infinity,'bad'])assert.throws(()=>calculate({shape:'block',dimensions:{width:1,height:1,length:1},quantity:q},7.85));
  assert.throws(()=>calculate({shape:'tube',dimensions:{outerDiameter:50,innerDiameter:50,length:1},quantity:1},7.85));
  assert.throws(()=>calculate({shape:'block',dimensions:{width:1,height:1,length:1},quantity:1},0));
});
test('Excel and HTTP workflow preserves sources, recalculates, persists and generates mail',async t=>{
  const previousMode=process.env.MAIL_MODE;process.env.MAIL_MODE='smtp';t.after(()=>{if(previousMode===undefined)delete process.env.MAIL_MODE;else process.env.MAIL_MODE=previousMode;});
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'quote-app-test-'));
  const data=path.resolve(__dirname,'../data');
  const files=['거래처내역.xlsx','품목내역.xlsx','재질정보.xlsx','주문내역.xlsx'];
  const hashes=()=>Promise.all(files.map(async f=>crypto.createHash('sha256').update(await fs.readFile(path.join(data,f))).digest('hex')));
  const before=await hashes();
  const store=new Store(temp,data);await store.init();
  const app=createApp(store,temp),server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(async()=>{await new Promise(r=>server.close(r));await fs.rm(temp,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${server.address().port}`;
  const call=async(url,method='GET',body)=>fetch(base+url,{method,headers:method==='GET'?{}:{'Content-Type':'application/json'},body:method==='GET'?undefined:JSON.stringify(body||{})});
  assert.equal((await call('/api/health')).status,200);
  const materials=await(await call('/api/materials')).json();assert.ok(materials.length>0);assert.ok(materials.every(m=>m.density>0));
  const customers=await(await call('/api/customers')).json(),items=await(await call('/api/items')).json();
  for(const query of [items[0].id.toLowerCase(), items[0].name, items[0].specification]){
    const found=await(await call('/api/items?q='+encodeURIComponent(query))).json();
    assert.ok(found.some(r=>r.id===items[0].id));
    assert.ok(found.every(r=>[r.id,r.name,r.specification].some(v=>String(v).toLowerCase().includes(query.toLowerCase()))));
  }
  assert.deepEqual(await(await call('/api/items?q=__no_match__')).json(),[]);
  for(const query of [customers[0].id.toLowerCase(),customers[0].name,customers[0].contact]){
    const found=await(await call('/api/customers?q='+encodeURIComponent(query))).json();
    assert.ok(found.some(r=>r.id===customers[0].id));
    assert.ok(found.every(r=>[r.id,r.name,r.contact].some(v=>String(v).toLowerCase().includes(query.toLowerCase()))));
  }
  assert.deepEqual(await(await call('/api/customers?q=__no_match__')).json(),[]);
  assert.equal((await call('/api/customers?q=a&q=b')).status,400);
  assert.equal((await call('/api/items?q=a&q=b')).status,400);
  const payload={customerId:customers[0].id,itemId:items[0].id,materialId:materials[0].id,shape:'block',dimensions:{width:100,height:100,length:100},quantity:2,density:999,totalWeight:1,note:'<script>alert(1)</script>'};
  const invalid=await call('/api/orders','POST',{...payload,materialId:'missing'});assert.equal(invalid.status,400);
  const forged=await fetch(base+'/api/orders',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://evil.example'},body:JSON.stringify(payload)});assert.equal(forged.status,403);
  assert.equal((await call('/data/재질정보.xlsx')).status,404);assert.equal((await call('/.env')).status,404);assert.equal((await call('/runtime/outbox/test.eml')).status,404);
  const response=await call('/api/orders','POST',payload);assert.equal(response.status,201);const order=await response.json();assert.equal(order.density,materials[0].density);assert.equal(order.totalWeight,materials[0].density*2);
  const restarted=new Store(temp,data);await restarted.init();assert.equal((await restarted.get(order.id)).totalWeight,order.totalWeight);
  const concurrent=await Promise.all([call('/api/orders','POST',payload),call('/api/orders','POST',payload)]);assert.ok(concurrent.every(r=>r.status===201));
  const rows=await(await call('/api/orders')).json();assert.equal(rows.length,3);
  const preview=await(await call(`/api/orders/${order.id}/mail-preview`,'POST',{to:'review@example.com'})).json();assert.ok(preview.text.includes(order.id));assert.ok(preview.html.includes('&lt;script&gt;'));assert.ok(!preview.html.includes('<script>'));
  assert.equal((await call(`/api/orders/${order.id}/mail-preview`,'POST',{to:'bad\r\nBcc:x@example.com'})).status,400);
  const eml=await call(`/api/orders/${order.id}/mail-test`,'POST',{to:'review@example.com'});assert.equal(eml.status,200);assert.ok((await eml.text()).includes('To: review@example.com'));
  assert.ok((await fs.stat(path.join(temp,'runtime','outbox',order.id+'.eml'))).size>0);
  const old=process.env.SMTP_HOST;delete process.env.SMTP_HOST;
  assert.equal((await call(`/api/orders/${order.id}/mail-send`,'POST',{confirm:true,to:'review@example.com'})).status,503);
  if(old)process.env.SMTP_HOST=old;
  // Exercise send route with an in-memory SMTP adapter, never a live email.
  const oldSmtp=mail.smtp;let captured;
  mail.smtp=()=>({sendMail:async m=>{captured=m;return{accepted:[m.to],rejected:[],messageId:'test-only'};},close(){}});
  try {
    assert.equal((await call(`/api/orders/${order.id}/mail-send`,'POST',{confirm:false,to:'review@example.com'})).status,400);
    assert.equal((await call(`/api/orders/${order.id}/mail-send`,'POST',{confirm:true,to:'review@example.com'})).status,200);
    assert.equal(captured.to,'review@example.com');
    assert.equal((await call(`/api/orders/${order.id}/mail-send`,'POST',{confirm:true,to:'review@example.com'})).status,409);
  }finally{mail.smtp=oldSmtp;}
  const download=await call('/api/orders/download');assert.equal(download.status,200);
  const workbook=new ExcelJS.Workbook();await workbook.xlsx.load(Buffer.from(await download.arrayBuffer()));assert.ok(workbook.getWorksheet('使用案内')===undefined);assert.ok(workbook.getWorksheet('사용안내'));assert.equal(workbook.getWorksheet('주문').rowCount,4);
  for(const row of rows)assert.equal((await call(`/api/orders/${row.id}`,'DELETE')).status,200);
  assert.equal((await(await call('/api/orders')).json()).length,0);assert.equal((await call(`/api/orders/${order.id}`,'DELETE')).status,404);
  assert.deepEqual(await hashes(),before);
});

const vm=require('node:vm');
test('direct volume uses unrounded weights and rejects invalid input',()=>{
  const input={shape:'volume',volume:1250,quantity:20};
  const result=calculate(input,7.85);
  assert.equal(result.unitWeight,9.8125);assert.equal(result.totalWeight,196.25);
  const precise=calculate({...input,volume:1.23456789,quantity:1000000},7.85);
  assert.equal(precise.totalWeight,(1.23456789*7.85/1000)*1000000);
  assert.notEqual(precise.totalWeight,Number(precise.unitWeight.toFixed(6))*1000000);
  for(const volume of ['',null,0,-1,Infinity,NaN,'invalid'])assert.throws(()=>calculate({...input,volume},7.85));
  for(const quantity of ['',null,0,-1,1.5,Infinity,NaN])assert.throws(()=>calculate({...input,quantity},7.85));
});
test('browser recalculates immediately for volume, material and quantity changes',async()=>{
  const elements=new Map();
  const el=id=>{if(!elements.has(id))elements.set(id,{value:'',innerHTML:'',textContent:'',dataset:{},addEventListener(event,fn){this[event]=fn;}});return elements.get(id);};
  const context=vm.createContext({document:{getElementById:el,querySelectorAll:()=>[]},setTimeout,clearTimeout,console});
  const source=(await fs.readFile(path.resolve(__dirname,'../public/app.js'),'utf8')).replace(/init\(\);\s*$/,'');
  vm.runInContext(source,context);
  vm.runInContext("state.materials=[{id:'M001',density:7.85},{id:'M002',density:2.7}];renderDimensions();",context);
  el('material').value='M001';el('volumeInput').value='1250';el('quantity').value='20';
  el('quoteForm').input();assert.equal(el('unitWeight').textContent,'9.8125');assert.equal(el('totalWeight').textContent,'196.25');
  el('volumeInput').value='2500';el('quoteForm').input();assert.equal(el('totalWeight').textContent,'392.5');
  el('material').value='M002';el('material').change();assert.equal(el('totalWeight').textContent,'135');
  el('quantity').value='10';el('quoteForm').input();assert.equal(el('totalWeight').textContent,'67.5');
  el('quantity').value='1.5';el('quoteForm').input();assert.equal(el('totalWeight').textContent,'—');assert.match(el('previewError').textContent,/정수/);
  el('quantity').value='20';el('volumeInput').value='0';el('quoteForm').input();assert.equal(el('totalWeight').textContent,'—');assert.match(el('previewError').textContent,/부피/);
  el('volumeInput').value='-1';el('quoteForm').input();assert.equal(el('totalWeight').textContent,'—');
  el('volumeInput').value='';el('quoteForm').input();assert.equal(el('totalWeight').textContent,'—');
});


test('item popup applies only explicit selection and ignores cancelled or stale searches',async()=>{
  const elements=new Map();
  const el=id=>{if(!elements.has(id))elements.set(id,{value:'',innerHTML:'',textContent:'',open:false,dataset:{},listeners:{},addEventListener(event,fn){this.listeners[event]=fn;},showModal(){this.open=true;},close(){this.open=false;this.listeners.close?.();},focus(){}});return elements.get(id);};
  const context=vm.createContext({document:{getElementById:el,querySelectorAll:()=>[]},setTimeout,clearTimeout,console});
  const source=(await fs.readFile(path.resolve(__dirname,'../public/app.js'),'utf8')).replace(/init\(\);\s*$/,'');
  vm.runInContext(source,context);
  vm.runInContext("state.item={id:'OLD',name:'기존품목',specification:'기존규격'};state.searchKind='items';",context);
  el('itemButton').innerHTML='기존품목';el('searchDialog').showModal();el('searchInput').value='링 & 200';
  const selected={id:'I003',name:'링',specification:'외경 200 교육용'};
  let requested;
  context.fetch=async url=>{requested=url;return{ok:true,json:async()=>[selected]};};
  await vm.runInContext('renderSearch()',context);
  assert.equal(requested,'/api/items?q='+encodeURIComponent('링 & 200'));
  assert.match(el('searchResults').innerHTML,/<th scope="col">코드<\/th>/);
  assert.match(el('searchResults').innerHTML,/품목명/);assert.match(el('searchResults').innerHTML,/외경 200 교육용/);
  assert.equal(vm.runInContext('state.item.id',context),'OLD');assert.equal(el('itemButton').innerHTML,'기존품목');
  el('searchDialog').close();assert.equal(vm.runInContext('state.item.id',context),'OLD');
  el('searchDialog').showModal();await vm.runInContext('renderSearch()',context);
  vm.runInContext("selectReference('I003')",context);
  assert.equal(vm.runInContext('state.item.id',context),'I003');assert.equal(el('itemInfo').textContent,'I003 · 외경 200 교육용');assert.equal(el('searchDialog').open,false);
  // A response from a previous search cannot replace the newest results.
  el('searchDialog').showModal();let resolveOld;
  context.fetch=()=>new Promise(resolve=>{resolveOld=resolve;});
  const older=vm.runInContext('renderSearch()',context);
  context.fetch=async()=>({ok:true,json:async()=>[]});
  await vm.runInContext('renderSearch()',context);
  resolveOld({ok:true,json:async()=>[selected]});await older;
  assert.match(el('searchResults').innerHTML,/검색 결과가 없습니다/);
  context.fetch=()=>new Promise(resolve=>{resolveOld=resolve;});
  const cancelled=vm.runInContext('renderSearch()',context);el('searchDialog').close();
  resolveOld({ok:true,json:async()=>[{id:'LATE',name:'늦은응답'}]});await cancelled;
  assert.equal(vm.runInContext('state.item.id',context),'I003');
});


test('customer popup selects customer details while preserving item, material, volume and quantity',async()=>{
  const elements=new Map();
  const el=id=>{if(!elements.has(id))elements.set(id,{value:'',innerHTML:'',textContent:'',open:false,dataset:{},listeners:{},addEventListener(event,fn){this.listeners[event]=fn;},showModal(){this.open=true;},close(){this.open=false;this.listeners.close?.();},focus(){}});return elements.get(id);};
  const context=vm.createContext({document:{getElementById:el,querySelectorAll:()=>[]},setTimeout,clearTimeout,console});
  const source=(await fs.readFile(path.resolve(__dirname,'../public/app.js'),'utf8')).replace(/init\(\);\s*$/,'');
  vm.runInContext(source,context);
  vm.runInContext("state.customer={id:'OLD',name:'기존거래처'};state.item={id:'I001',name:'플랜지'};state.searchKind='customers';",context);
  el('customerButton').innerHTML='기존거래처';el('itemButton').innerHTML='플랜지';el('material').value='M001';el('volumeInput').value='1250';el('quantity').value='20';
  el('searchDialog').showModal();el('searchInput').value='김 & C001';
  const selected={id:'C001',name:'한빛기계',contact:'김하늘',email:'training@example.com',phone:'02-0000-1001'};
  let requested;
  context.fetch=async url=>{requested=url;return{ok:true,json:async()=>[selected]};};
  await vm.runInContext('renderSearch()',context);
  assert.equal(requested,'/api/customers?q='+encodeURIComponent('김 & C001'));
  for(const text of ['거래처코드','거래처명','담당자','김하늘'])assert.ok(el('searchResults').innerHTML.includes(text));
  assert.equal(vm.runInContext('state.customer.id',context),'OLD');
  el('searchDialog').close();assert.equal(vm.runInContext('state.customer.id',context),'OLD');
  el('searchDialog').showModal();await vm.runInContext('renderSearch()',context);vm.runInContext("selectReference('C001')",context);
  assert.equal(vm.runInContext('state.customer.id',context),'C001');assert.match(el('customerInfo').textContent,/C001.*김하늘.*training@example.com/);
  assert.equal(vm.runInContext('state.item.id',context),'I001');assert.equal(el('itemButton').innerHTML,'플랜지');
  assert.equal(el('material').value,'M001');assert.equal(el('volumeInput').value,'1250');assert.equal(el('quantity').value,'20');
  el('searchDialog').showModal();context.fetch=async()=>({ok:false,json:async()=>({error:'조회 오류'})});await vm.runInContext('renderSearch()',context);assert.equal(el('searchCount').textContent,'거래처 조회 실패');
  assert.equal(vm.runInContext('state.customer.id',context),'C001');
});

test('saving re-reads changed Excel density and persists all values across reload and restart',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'quote-persistence-'));
  const data=path.join(root,'public','references');await fs.mkdir(data,{recursive:true});
  for(const file of ['거래처내역.xlsx','품목내역.xlsx','재질정보.xlsx','주문내역.xlsx'])await fs.copyFile(path.resolve(__dirname,'../data',file),path.join(data,file));
  let server;
  t.after(async()=>{if(server)await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});});
  const store=new Store(root,data);await store.init();
  const start=async s=>new Promise(resolve=>{const srv=createApp(s,root).listen(0,'127.0.0.1',()=>resolve(srv));});
  server=await start(store);
  let base=`http://127.0.0.1:${server.address().port}`;
  const materials=await(await fetch(base+'/api/materials')).json();assert.equal(materials[0].density,7.85);
  // Change only a disposable fixture inside public/, never the original/data files.
  const workbook=new ExcelJS.Workbook(),materialFile=path.join(data,'재질정보.xlsx');await workbook.xlsx.readFile(materialFile);
  workbook.getWorksheet('재질').getCell('C2').value=8;await workbook.xlsx.writeFile(materialFile);
  const payload={customerId:'C001',itemId:'I001',materialId:'M001',volume:1250,quantity:20,density:7.85,unitWeight:0,totalWeight:0,customer:{name:'偽'},note:'밀도 재검증'};
  const response=await fetch(base+'/api/orders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  assert.equal(response.status,201);const saved=await response.json();
  assert.equal(saved.density,8);assert.equal(saved.unitWeight,10);assert.equal(saved.totalWeight,200);
  assert.equal(saved.customer.name,'한빛기계');assert.equal(saved.item.name,'플랜지');
  const check=o=>{assert.equal(o.id,saved.id);assert.equal(o.createdAt,saved.createdAt);assert.equal(o.volume,1250);assert.equal(o.quantity,20);assert.equal(o.density,8);assert.equal(o.unitWeight,10);assert.equal(o.totalWeight,200);assert.equal(o.customer.id,'C001');assert.equal(o.item.id,'I001');assert.equal(o.material.id,'M001');};
  check((await(await fetch(base+'/api/orders')).json())[0]);
  const stored=await store.readOrders();assert.equal(stored.rows.length,1);const row=stored.rows[0];
  for(const key of ['거래처코드','거래처명','품목코드','품목명','재질코드','재질명','적용밀도_g_cm3','개당부피_cm3','수량','개당중량_kg','총중량_kg'])assert.ok(row[key]!==undefined&&row[key]!=='');
  const bytes=await fs.readFile(store.ordersFile),commit=store.commit;
  store.commit=async()=>{const e=Error('테스트 쓰기 실패');e.status=423;throw e;};
  const failure=await fetch(base+'/api/orders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});assert.equal(failure.status,423);
  store.commit=commit;assert.deepEqual(await fs.readFile(store.ordersFile),bytes);
  await new Promise(r=>server.close(r));server=null;
  const restarted=new Store(root,data);await restarted.init();server=await start(restarted);base=`http://127.0.0.1:${server.address().port}`;
  check((await(await fetch(base+'/api/orders')).json())[0]);
});

test('save waits for write then reloads; errors retain all form inputs',async()=>{
  const elements=new Map();
  const el=id=>{if(!elements.has(id))elements.set(id,{value:'',innerHTML:'',textContent:'',disabled:false,dataset:{},addEventListener(){}});return elements.get(id);};
  const context=vm.createContext({document:{getElementById:el,querySelectorAll:()=>[]},setTimeout:()=>0,clearTimeout(){},console});
  const source=(await fs.readFile(path.resolve(__dirname,'../public/app.js'),'utf8')).replace(/init\(\);\s*$/,'');vm.runInContext(source,context);
  vm.runInContext("state.customer={id:'C001'};state.item={id:'I001'};",context);
  el('material').value='M001';el('volumeInput').value='1250';el('quantity').value='20';el('note').value='유지할 요청사항';
  const snapshot=()=>[el('material').value,el('volumeInput').value,el('quantity').value,el('note').value,vm.runInContext('state.customer.id+state.item.id',context)];const before=snapshot();
  let calls=[],resolveWrite;
  const saved={id:'persistent-id',density:7.85,totalWeight:196.25};
  context.fetch=(url,options)=>{calls.push([url,options]);if(options.method==='POST')return new Promise(r=>resolveWrite=r);return Promise.resolve({ok:true,json:async()=>[]});};
  const writing=vm.runInContext('saveOrder()',context);assert.equal(calls.length,1);assert.equal(calls[0][0],'/api/orders');
  const sent=JSON.parse(calls[0][1].body);assert.equal(sent.customerId,'C001');assert.equal(sent.itemId,'I001');assert.equal(sent.materialId,'M001');assert.equal(sent.volume,1250);assert.equal(sent.quantity,20);assert.equal(sent.density,undefined);
  resolveWrite({ok:true,json:async()=>saved});await writing;assert.equal(calls[1][0],'/api/orders');assert.match(el('saveStatus').textContent,/persistent-id/);assert.deepEqual(snapshot(),before);
  calls=[];context.fetch=async url=>{calls.push(url);return{ok:false,json:async()=>({error:'Excel 파일 잠김'})};};
  await vm.runInContext('saveOrder()',context);assert.equal(calls.length,1);assert.match(el('saveStatus').textContent,/저장 실패/);assert.deepEqual(snapshot(),before);
  context.fetch=async(url,options)=>options.method==='POST'?{ok:true,json:async()=>saved}:{ok:false,json:async()=>({error:'목록 조회 실패'})};
  await vm.runInContext('saveOrder()',context);assert.match(el('saveStatus').textContent,/저장 완료.*목록 갱신 실패/);assert.deepEqual(snapshot(),before);
});

test('delete confirmation includes ID/customer/item; cancel and failures preserve data',async()=>{
  const elements=new Map();
  const el=id=>{if(!elements.has(id))elements.set(id,{value:'',innerHTML:'',textContent:'',dataset:{},addEventListener(){}});return elements.get(id);};
  let confirmation='',confirmed=false,calls=[];
  const context=vm.createContext({document:{getElementById:el,querySelectorAll:()=>[]},setTimeout:()=>0,clearTimeout(){},console,confirm:message=>{confirmation=message;return confirmed;}});
  const source=(await fs.readFile(path.resolve(__dirname,'../public/app.js'),'utf8')).replace(/init\(\);\s*$/,'');vm.runInContext(source,context);
  const order={id:'request-stable-id',createdAt:'2026-11-27T00:00:00Z',quantity:20,totalWeight:196.25,material:{name:'탄소강'},customer:{id:'C001',name:'한빛기계'},item:{id:'I001',name:'플랜지',specification:'DN100'}};
  context.sampleOrder=order;vm.runInContext('state.orders=[sampleOrder];renderOrders();',context);
  assert.ok(el('orderRows').innerHTML.includes('data-delete="request-stable-id"'));
  context.fetch=async(url,options)=>{calls.push([url,options.method]);return{ok:true,json:async()=>options.method==='DELETE'?{ok:true}:[]};};
  await vm.runInContext("deleteOrder('request-stable-id')",context);
  assert.equal(calls.length,0);assert.equal(vm.runInContext('state.orders.length',context),1);
  for(const part of ['request-stable-id','한빛기계','플랜지'])assert.ok(confirmation.includes(part));
  confirmed=true;
  await vm.runInContext("deleteOrder('request-stable-id')",context);
  assert.deepEqual(calls,[['/api/orders/request-stable-id','DELETE'],['/api/orders','GET']]);assert.equal(vm.runInContext('state.orders.length',context),0);
  vm.runInContext('state.orders=[sampleOrder]',context);calls=[];
  context.fetch=async(url,options)=>{calls.push([url,options.method]);return{ok:false,json:async()=>({error:'쓰기 실패'})};};
  await assert.rejects(vm.runInContext("deleteOrder('request-stable-id')",context),/쓰기 실패/);assert.equal(calls.length,1);assert.equal(vm.runInContext('state.orders.length',context),1);
  context.fetch=async(url,options)=>options.method==='DELETE'?{ok:true,json:async()=>({ok:true})}:{ok:false,json:async()=>({error:'조회 실패'})};
  await vm.runInContext("deleteOrder('request-stable-id')",context);assert.match(el('toast').textContent,/삭제는 완료.*목록 갱신에 실패/);
});

test('Excel deletion resolves IDs after rows move and refuses row numbers or duplicate IDs',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'quote-delete-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const store=new Store(root,path.resolve(__dirname,'../data'));await store.init();
  const payload={customerId:'C001',itemId:'I001',materialId:'M001',volume:1250,quantity:20};
  const a=await store.save(payload),b=await store.save(payload),c=await store.save(payload);
  await assert.rejects(store.remove('2'),e=>e.status===404);assert.equal((await store.listOrders()).length,3);
  await store.remove(a.id);await store.remove(c.id);
  assert.deepEqual((await store.listOrders()).map(r=>r.id),[b.id]);
  const {workbook,sheet}=await store.readOrders();sheet.addRow(sheet.getRow(2).values);await store.commit(workbook);
  const before=await fs.readFile(store.ordersFile);
  await assert.rejects(store.remove(b.id),e=>e.status===409);assert.deepEqual(await fs.readFile(store.ordersFile),before);
});



test('default preview generates eml from saved order, rejects duplicates and preserves order on failure',async t=>{
  const previous=process.env.MAIL_MODE;delete process.env.MAIL_MODE;
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'quote-mail-preview-'));
  const store=new Store(root,path.resolve(__dirname,'../data'));await store.init();
  const saved=await store.save({customerId:'C001',itemId:'I001',materialId:'M001',volume:1250,quantity:20,note:'저장된 본문'});
  const bytes=await fs.readFile(store.ordersFile);
  const server=await new Promise(resolve=>{const s=createApp(store,root).listen(0,'127.0.0.1',()=>resolve(s));});
  const originalFile=mail.testFile,originalSmtp=mail.smtp;let smtpCalls=0;
  mail.smtp=()=>{smtpCalls++;throw Error('preview must not use SMTP');};
  t.after(async()=>{mail.testFile=originalFile;mail.smtp=originalSmtp;if(previous===undefined)delete process.env.MAIL_MODE;else process.env.MAIL_MODE=previous;await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${server.address().port}`,endpoint=`/api/orders/${saved.id}`;
  const post=(suffix,body)=>fetch(base+endpoint+suffix,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await(await fetch(base+'/api/health')).json()).mailMode,'preview');
  const preview=await(await post('/mail-preview',{to:'one@example.com',text:'改ざん'})).json();assert.match(preview.text,/저장된 본문/);assert.ok(!preview.text.includes('改ざん'));
  assert.equal((await post('/mail-send',{to:'one@example.com,two@example.com',confirm:true})).status,400);
  assert.equal((await post('/mail-send',{to:'',confirm:true})).status,400);
  assert.equal((await post('/mail-send',{to:'one@example.com',confirm:false})).status,400);
  mail.testFile=async()=>{throw Error('file generation failure');};
  assert.equal((await post('/mail-send',{to:'one@example.com',confirm:true})).status,500);
  assert.deepEqual(await fs.readFile(store.ordersFile),bytes);
  let release,entered;
  const started=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
  mail.testFile=async(...args)=>{entered();await gate;return originalFile(...args);};
  const first=post('/mail-send',{to:'one@example.com',confirm:true});await started;
  assert.equal((await post('/mail-send',{to:'one@example.com',confirm:true})).status,409);
  release();const response=await first;assert.equal(response.status,200);const result=await response.json();assert.equal(result.mode,'preview');assert.equal(result.sent,false);
  const eml=await fetch(base+result.downloadUrl);assert.equal(eml.status,200);assert.match(await eml.text(),/To: one@example.com/);
  assert.equal((await post('/mail-send',{to:'one@example.com',confirm:true})).status,409);
  assert.equal(smtpCalls,0);assert.deepEqual(await fs.readFile(store.ordersFile),bytes);assert.equal((await store.get(saved.id)).totalWeight,196.25);
});

test('mail UI requires reviewed preview, suppresses repeat clicks, preserves inputs on failure',async()=>{
  const elements=new Map();
  const el=id=>{if(!elements.has(id))elements.set(id,{value:'',innerHTML:'',textContent:'',checked:false,disabled:false,hidden:false,dataset:{},addEventListener(){}});return elements.get(id);};
  const context=vm.createContext({document:{getElementById:el,querySelectorAll:()=>[]},setTimeout:()=>0,clearTimeout(){},console,confirm:()=>true});
  const source=(await fs.readFile(path.resolve(__dirname,'../public/app.js'),'utf8')).replace(/init\(\);\s*$/,'');vm.runInContext(source,context);
  vm.runInContext("state.orders=[{id:'saved-id'}];state.mailOrder=state.orders[0];state.previewTo='one@example.com';",context);
  el('mailTo').value='one@example.com';el('mailBody').textContent='저장된 본문';el('volumeInput').value='1250';el('quantity').value='20';
  await assert.rejects(vm.runInContext('sendOrderMail()',context),/확인란/);
  el('mailReviewed').checked=true;let release,calls=0;
  context.fetch=()=>{calls++;return new Promise(r=>release=r);};
  const pending=vm.runInContext('sendOrderMail()',context);assert.equal(el('sendMailButton').disabled,true);
  await vm.runInContext('sendOrderMail()',context);assert.equal(calls,1);
  release({ok:false,json:async()=>({error:'파일 생성 실패'})});await assert.rejects(pending,/파일 생성 실패/);
  assert.equal(el('mailTo').value,'one@example.com');assert.equal(el('mailBody').textContent,'저장된 본문');assert.equal(el('volumeInput').value,'1250');assert.equal(el('quantity').value,'20');assert.equal(vm.runInContext('state.orders.length',context),1);
  context.fetch=async()=>({ok:true,json:async()=>({mode:'preview',downloadUrl:'/api/orders/saved-id/mail-file',message:'실제 메일은 발송하지 않았습니다.'})});
  await vm.runInContext('sendOrderMail()',context);assert.equal(el('mailDownload').hidden,false);assert.match(el('mailResult').textContent,/발송하지 않았습니다/);assert.equal(el('mailReviewed').checked,false);
});

test('diagnostics reject malformed numbers and identify placeholder SMTP without exposing secrets',async()=>{
  for(const bad of [[1250],{value:1250},true,'   ',null,undefined])assert.throws(()=>calculate({shape:'volume',volume:bad,quantity:20},7.85),e=>e.status===400);
  for(const bad of [[20],{},true,'   '])assert.throws(()=>calculate({shape:'volume',volume:1250,quantity:bad},7.85),e=>e.status===400);
  const store=new Store('.',path.resolve(__dirname,'../data'));
  for(const body of [null,[],undefined,'bad'])await assert.rejects(store.build(body),e=>e.status===400);
  const keys=['SMTP_HOST','SMTP_USER','SMTP_PASS','MAIL_FROM','SMTP_PORT','SMTP_SECURE'];
  const old=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  try{
    Object.assign(process.env,{SMTP_HOST:'smtp.provider.example',SMTP_USER:'your_account',SMTP_PASS:'your_local_secret',MAIL_FROM:'sender@your-domain.example',SMTP_PORT:'587',SMTP_SECURE:'false'});
    assert.equal(mail.configured(),false);assert.match(mail.configIssue(),/예시값/);assert.throws(()=>mail.smtp(),e=>e.status===503);
    for(const k of keys)assert.ok(!mail.configIssue().includes(process.env[k]));
    Object.assign(process.env,{SMTP_HOST:'smtp.provider.test',SMTP_USER:'local-user',SMTP_PASS:'hidden-test-secret',MAIL_FROM:'sender@provider.test'});
    assert.equal(mail.configured(),true); // Syntax/presence only, no network connection.
    process.env.SMTP_PORT='bad';assert.equal(mail.configured(),false);assert.match(mail.configIssue(),/SMTP_PORT/);
  }finally{for(const key of keys){if(old[key]===undefined)delete process.env[key];else process.env[key]=old[key];}}
});
