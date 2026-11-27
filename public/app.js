'use strict';
const $ = id=>document.getElementById(id);
const state={customers:[],items:[],materials:[],orders:[],customer:null,item:null,shape:'volume',smtp:false,mailMode:'preview',smtpIssue:null,mailProcessing:false,searchKind:null,mailOrder:null,previewTo:null};
const specs={volume:{fields:[],formula:'개당 중량(kg) = 부피(cm³) × 밀도(g/cm³) ÷ 1000'},block:{fields:[['width','가로'],['height','세로 / 두께'],['length','길이']],formula:'가로 × 세로 × 길이'},cylinder:{fields:[['diameter','지름'],['length','길이']],formula:'π × (지름 ÷ 2)² × 길이'},tube:{fields:[['outerDiameter','외경'],['innerDiameter','내경'],['length','길이 / 두께']],formula:'π × (외경² − 내경²) ÷ 4 × 길이'}};
const number = n=>Number(n).toLocaleString('ko-KR',{maximumFractionDigits:6});
const safe = s=>String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let toastTimer;
function toast(message,error=false){$('toast').textContent=message;$('toast').className=error?'error':'';$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,error?9000:5000);}
async function api(url,method='GET',body){
  const options={method,headers:{}};
  if(method!=='GET'){options.headers['Content-Type']='application/json';options.body=JSON.stringify(body || {});}
  const response=await fetch(url,options);
  if(!response.ok){let message;try{message=(await response.json()).error;}catch{message=`서버 오류 (${response.status})`;}throw Error(message);}
  return response.json();
}
async function busy(button,task){if(button.disabled)return;button.disabled=true;try{await task();}catch(e){toast(e.message,true);}finally{button.disabled=false;}}
function input(){const dimensions={};specs[state.shape].fields.forEach(([key])=>dimensions[key]=Number($('dim-'+key).value));return{customerId:state.customer?.id,itemId:state.item?.id,materialId:$('material').value,shape:state.shape,dimensions,volume:Number($('volumeInput').value),quantity:Number($('quantity').value),note:$('note').value};}
function renderDimensions(){
  $('dimensions').innerHTML=specs[state.shape].fields.map(([key,label])=>`<div class="field"><label for="dim-${key}">${label} <em>*</em></label><div class="unit-input"><input id="dim-${key}" type="number" min="0.001" max="1000000" step="any" placeholder="0" required><span>mm</span></div></div>`).join('');
  $('formula').textContent=specs[state.shape].formula+(state.shape==='volume'?' · 총중량은 반올림 전 개당 중량 × 수량':' · 치수는 mm로 입력하세요');
  $('volumeField').hidden=state.shape!=='volume';
  $('volumeInput').required=state.shape==='volume';
  $('volumeInput').disabled=state.shape!=='volume';
  preview();
}
function preview(){
  const v=input(),material=state.materials.find(r=>r.id===v.materialId);
  $('density').value=material ? String(material.density) : '';
  $('quantityPreview').textContent=v.quantity || '—';
  let error='';
  if(!material)error='재질을 선택하세요.';
  else if(!(material.density>0&&Number.isFinite(material.density)))error='기준정보의 밀도를 확인하세요.';
  else if(v.shape==='volume'&&(!Number.isFinite(v.volume)||v.volume<=0||v.volume>1e15))error='부피는 0보다 크고 1,000,000,000,000,000 이하인 숫자로 입력하세요.';
  else if(!Object.values(v.dimensions).every(n=>Number.isFinite(n)&&n>0&&n<=1e6))error='모든 치수에 0보다 큰 값을 입력하세요.';
  else if(!Number.isInteger(v.quantity)||v.quantity<1||v.quantity>1e6)error='수량은 1 이상 1,000,000 이하의 정수로 입력하세요.';
  else if(v.shape==='tube'&&v.dimensions.innerDiameter>=v.dimensions.outerDiameter)error='내경은 외경보다 작아야 합니다.';
  if(error){$('previewError').textContent=error;['volume','unitWeight','totalWeight'].forEach(id=>$(id).textContent='—');return;}
  const d=v.dimensions;
  const mm3=v.shape==='block'?d.width*d.height*d.length:v.shape==='cylinder'?Math.PI/4*d.diameter**2*d.length:Math.PI/4*(d.outerDiameter**2-d.innerDiameter**2)*d.length;
  const cm3=v.shape==='volume'?v.volume:mm3/1000,unit=cm3*material.density/1000;
  $('volume').textContent=number(cm3);$('unitWeight').textContent=number(unit);$('totalWeight').textContent=number(unit*v.quantity);$('previewError').textContent='브라우저 계산 · 저장 시 서버 검증';
}
let searchRequest=0;
let searchItems=[];
function openSearch(kind){
  state.searchKind=kind;
  $('searchTitle').textContent=kind==='customers'?'거래처 검색':'품목 검색';
  $('searchInput').value='';
  $('searchInput').placeholder=kind==='items'?'코드 · 품목명 · 규격으로 검색':'거래처명 · 코드 · 담당자로 검색';
  $('searchDialog').showModal();
  $('searchInput').focus();
  renderSearch();
}
async function renderSearch(){
  const request=++searchRequest;
  const kind=state.searchKind;
  const isCustomer=kind==='customers';
  const label=isCustomer?'거래처':'품목';
  const query=$('searchInput').value.trim();
  searchItems=[];
  $('searchCount').textContent=`${label}를 검색하고 있습니다.`;
  $('searchResults').innerHTML='<p class="empty">조회 중…</p>';
  try{
    const rows=await api(`/api/${kind}?q=${encodeURIComponent(query)}`);
    // Ignore late responses after another search, cancellation or reopening.
    if(request!==searchRequest||!$('searchDialog').open||state.searchKind!==kind)return;
    if(!Array.isArray(rows))throw Error(`${label} 목록 응답이 올바르지 않습니다.`);
    searchItems=rows;
    $('searchCount').textContent=`검색 결과 ${rows.length}건 · 선택 버튼을 눌러 반영하세요.`;
    const body=rows.map(r=>`<tr><td>${safe(r.id)}</td><td>${safe(r.name)}</td><td>${safe(isCustomer?r.contact:r.specification)}</td><td><button type="button" class="row-action" data-select="${safe(r.id)}" aria-label="${safe(r.id)} ${safe(r.name)} 선택">선택</button></td></tr>`).join('');
    const headers=isCustomer?['거래처코드','거래처명','담당자','선택']:['코드','품목명','규격','선택'];
    $('searchResults').innerHTML=`<div class="table-wrap"><table><thead><tr>${headers.map(h=>`<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${body||'<tr><td colspan="4" class="empty">검색 결과가 없습니다. 검색어를 바꿔 다시 찾아보세요.</td></tr>'}</tbody></table></div>`;
  }catch(e){
    if(request!==searchRequest||!$('searchDialog').open||state.searchKind!==kind)return;
    $('searchCount').textContent=`${label} 조회 실패`;
    $('searchResults').innerHTML=`<p class="empty">${safe(e.message)}</p><button type="button" class="button light" data-retry-search>다시 조회</button>`;
  }
}function selectReference(id){
  const row=searchItems.find(r=>r.id===id);if(!row)return;
  if(state.searchKind==='customers'){state.customer=row;$('customerButton').innerHTML=`${safe(row.name)}<span>⌕</span>`;$('customerInfo').textContent=[row.id,row.contact,row.email,row.phone].filter(Boolean).join(' · ');}
  else{state.item=row;$('itemButton').innerHTML=`${safe(row.name)}<span>⌕</span>`;$('itemInfo').textContent=[row.id,row.specification].join(' · ');}
  $('searchDialog').close();
}
$('searchDialog').addEventListener('close',()=>{++searchRequest;searchItems=[];});
async function loadOrders(){state.orders=await api('/api/orders');renderOrders();$('orderCount').textContent=state.orders.length;$('weightSum').textContent=number(state.orders.reduce((sum,r)=>sum+Number(r.totalWeight||0),0));$('historyCount').textContent=state.orders.length;}
function renderOrders(){
  const query=$('orderSearch').value.trim().toLowerCase();
  const rows=state.orders.filter(r=>[r.id,r.customer.name,r.item.name,r.material.name].some(v=>String(v).toLowerCase().includes(query)));
  $('orderRows').innerHTML=rows.map(r=>`<tr><td><strong title="${safe(r.id)}">${safe(r.id.slice(0,8).toUpperCase())}</strong><small>${safe(new Date(r.createdAt).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}))}</small></td><td><strong>${safe(r.customer.name)}</strong><small>${safe(r.customer.contact)}</small></td><td><strong>${safe(r.item.name)}</strong><small>${safe(r.item.specification)} · ${safe(r.material.name)}</small></td><td class="numeric">${safe(r.quantity)}</td><td class="numeric"><strong>${number(r.totalWeight)}</strong></td><td><button class="row-action" type="button" data-mail="${safe(r.id)}">메일</button><button class="row-action danger" type="button" data-delete="${safe(r.id)}">삭제</button></td></tr>`).join('')||`<tr><td colspan="6" class="empty">${query?'검색 결과가 없습니다.':'아직 접수된 요청이 없습니다. 위에서 첫 견적 요청을 저장하세요.'}</td></tr>`;
}
async function updateMailPreview(){
  const to=$('mailTo').value.trim(),id=state.mailOrder.id;
  state.previewTo=null;$('mailReviewed').checked=false;
  $('mailSubject').textContent='';$('mailBody').textContent='';
  const message=await api(`/api/orders/${encodeURIComponent(id)}/mail-preview`,'POST',{to});
  if(state.mailOrder.id!==id||$('mailTo').value.trim()!==to)return;
  $('mailSubject').textContent=message.subject;$('mailBody').textContent=message.text;state.previewTo=message.to;
  $('previewNotice').textContent=`요청ID ${id} · 수신자 ${message.to} · 서버 저장 기록 기준`;
  $('smtpNotice').textContent=state.mailMode==='preview'?'PREVIEW · .eml 파일만 생성하며 실제 메일은 발송하지 않습니다.':state.smtp?'SMTP · 확인 후 실제 메일을 전송합니다.':(state.smtpIssue || 'SMTP 정보가 없습니다. .env 설정 후 서버를 다시 실행하세요.');
}
async function openMail(id){
  if(state.mailProcessing)return;
  const order=state.orders.find(r=>r.id===id);
  if(!order)throw Error('저장된 요청을 찾을 수 없습니다. 목록을 새로고침하세요.');
  state.mailOrder=order;state.previewTo=null;$('mailTo').value=order.customer.email || '';
  $('mailReviewed').checked=false;$('mailResult').textContent='';$('mailDownload').hidden=true;
  $('previewNotice').textContent='저장된 주문으로 미리보기를 불러오는 중입니다.';
  $('sendMailButton').textContent=state.mailMode==='preview'?'.eml 생성 (발송 아님)':'메일 전송 ↗';
  $('sendMailButton').disabled=state.mailMode==='smtp'&&!state.smtp;
  $('mailDialog').showModal();await updateMailPreview();
}
async function ensureMailPreview(){if(state.previewTo!==$('mailTo').value.trim())await updateMailPreview();}
async function sendOrderMail(){
  if(state.mailProcessing)return;
  if(!state.previewTo||state.previewTo!==$('mailTo').value.trim())throw Error('수신자를 확인하고 미리보기를 갱신하세요.');
  if(!$('mailReviewed').checked)throw Error('수신자 1명과 본문 확인란에 체크하세요.');
  const action=state.mailMode==='preview'?'.eml 파일을 생성할까요? 실제로 발송하지 않습니다.':'주소로 실제 메일을 전송할까요?';
  if(!confirm(`${state.previewTo}\n${action}`))return;
  state.mailProcessing=true;
  const controls=[$('sendMailButton'),$('testMailButton'),$('previewMailButton'),$('mailTo'),$('mailReviewed')];
  controls.forEach(c=>c.disabled=true);
  $('mailResult').textContent='처리 중입니다. 잠시 기다려 주세요.';
  try{
    const result=await api(`/api/orders/${encodeURIComponent(state.mailOrder.id)}/mail-send`,'POST',{to:state.previewTo,confirm:true});
    $('mailResult').textContent=result.message;
    if(result.mode==='preview'){$('mailDownload').href=result.downloadUrl;$('mailDownload').hidden=false;}
    $('mailReviewed').checked=false;
    toast(result.message);
  }catch(e){
    $('mailResult').textContent=`처리 실패 · ${e.message} 주문과 입력값은 유지됩니다.`;
    throw e;
  }finally{state.mailProcessing=false;controls.forEach(c=>c.disabled=false);}
}
$('mailDialog').addEventListener('cancel',e=>{if(state.mailProcessing)e.preventDefault();});$('customerButton').addEventListener('click',()=>openSearch('customers'));
$('itemButton').addEventListener('click',()=>openSearch('items'));
$('searchInput').addEventListener('input',renderSearch);
$('searchResults').addEventListener('click',e=>{const b=e.target.closest('[data-select]');if(b)selectReference(b.dataset.select);else if(e.target.closest('[data-retry-search]'))renderSearch();});
document.querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',()=>{if(b.dataset.close==='mailDialog'&&state.mailProcessing)return;$(b.dataset.close).close();}));
document.querySelectorAll('[data-shape]').forEach(b=>b.addEventListener('click',()=>{state.shape=b.dataset.shape;document.querySelectorAll('[data-shape]').forEach(t=>t.setAttribute('aria-pressed',String(t===b)));renderDimensions();}));
$('quoteForm').addEventListener('input',preview);$('material').addEventListener('change',preview);
async function saveOrder(){
  const button=$('saveButton');
  if(button.disabled)return;
  button.disabled=true;
  $('saveStatus').textContent='엑셀에 저장하고 있습니다…';
  try{
    if(!state.customer||!state.item)throw Error('거래처와 품목을 선택하세요.');
    // Send identifiers and user inputs; the server owns names/density/weights.
    const saved=await api('/api/orders','POST',input());
    $('saveStatus').textContent=`저장 완료 · 요청ID ${saved.id} · 적용 밀도 ${saved.density} g/cm³ · 총중량 ${number(saved.totalWeight)} kg`;
    toast(`요청 ${saved.id.slice(0,8).toUpperCase()} 저장 완료 · 서버 계산 ${number(saved.totalWeight)} kg`);
    // Read the list only after the workbook write completes.
    try{await loadOrders();}
    catch(e){
      $('saveStatus').textContent+= ' · 목록 갱신 실패: 새로고침 버튼으로 목록을 다시 조회하세요.';
      toast('엑셀 저장은 완료됐지만 목록 갱신에 실패했습니다. 중복 저장하지 말고 목록을 새로고침하세요.',true);
    }
  }catch(e){
    $('saveStatus').textContent=`저장 실패 · ${e.message} 입력값은 유지됩니다.`;
    toast(e.message,true);
  }finally{
    button.disabled=$('material').disabled;
  }
}
$('quoteForm').addEventListener('submit',e=>{e.preventDefault();saveOrder();});$('orderSearch').addEventListener('input',renderOrders);
$('refreshButton').addEventListener('click',()=>busy($('refreshButton'),loadOrders));
async function deleteOrder(id){
  const order=state.orders.find(row=>row.id===id);
  if(!order)throw Error('삭제할 요청을 목록에서 찾을 수 없습니다. 목록을 새로고침하세요.');
  const message=`다음 견적 요청을 삭제할까요?\n\n요청ID: ${order.id}\n거래처: ${order.customer.name} (${order.customer.id})\n품목: ${order.item.name} (${order.item.id})\n규격: ${order.item.specification || '-'}\n\n작업용 주문 엑셀에서 삭제됩니다.`;
  if(!confirm(message))return;
  await api(`/api/orders/${encodeURIComponent(order.id)}`,'DELETE');
  toast(`요청 ${order.id.slice(0,8).toUpperCase()} 삭제 완료`);
  try{await loadOrders();}
  catch(e){toast('삭제는 완료됐지만 목록 갱신에 실패했습니다. 목록 새로고침을 눌러주세요.',true);}
}
$('orderRows').addEventListener('click',e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.mail)busy(b,()=>openMail(b.dataset.mail));
  if(b.dataset.delete)busy(b,()=>deleteOrder(b.dataset.delete));
});
$('mailTo').addEventListener('input',()=>{state.previewTo=null;$('mailReviewed').checked=false;$('mailDownload').hidden=true;$('previewNotice').textContent='수신자가 변경되었습니다. 미리보기를 갱신하세요.';});
$('previewMailButton').addEventListener('click',()=>busy($('previewMailButton'),updateMailPreview));
$('testMailButton').addEventListener('click',()=>busy($('testMailButton'),async()=>{
  if(state.mailProcessing)return;
  await ensureMailPreview();
  if(!$('mailReviewed').checked)throw Error('수신자 1명과 본문 확인란에 체크하세요.');
  const response=await fetch(`/api/orders/${state.mailOrder.id}/mail-test`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({to:state.previewTo})});
  if(!response.ok)throw Error((await response.json()).error);
  const url=URL.createObjectURL(await response.blob()),a=document.createElement('a');a.href=url;a.download=`견적요청-${state.mailOrder.id.slice(0,8)}.eml`;a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);toast('테스트 메일 파일 생성 완료 · 실제 전송되지 않았습니다.');
}));
$('sendMailButton').addEventListener('click',()=>sendOrderMail().catch(e=>toast(e.message,true)));function updateReferenceCount(){
  $('referenceCount').textContent=state.customers.length+state.items.length+state.materials.length;
}
async function loadMaterials(){
  const select=$('material'),message=$('materialMessage'),retry=$('retryMaterialsButton');
  const previous=select.value;
  state.materials=[];
  select.disabled=true;
  $('saveButton').disabled=true;
  select.innerHTML='<option value="">재질 목록 조회 중…</option>';
  message.textContent='재질 목록을 불러오고 있습니다.';
  message.dataset.state='loading';
  retry.hidden=true;
  preview();
  try{
    const materials=await api('/api/materials');
    if(!Array.isArray(materials)||materials.some(m=>!m||typeof m.id!=='string'||!m.id||typeof m.name!=='string'||!m.name||!Number.isFinite(m.density)||m.density<=0))throw Error('재질 응답 형식이나 계산용 밀도가 올바르지 않습니다.');
    state.materials=materials;
    if(materials.length===0){
      select.innerHTML='<option value="">등록된 재질 없음</option>';
      message.textContent='사용 가능한 재질이 0건입니다. 재질정보.xlsx의 등록 내역과 사용여부(Y)를 확인하세요.';
      message.dataset.state='empty';
      retry.hidden=false;
      return;
    }
    select.innerHTML='<option value="">재질을 선택하세요</option>'+materials.map(m=>`<option value="${safe(m.id)}">${safe(m.name)}</option>`).join('');
    if(materials.some(m=>m.id===previous))select.value=previous;
    select.disabled=false;
    $('saveButton').disabled=false;
    message.textContent=`재질 ${materials.length}건을 불러왔습니다.`;
    message.dataset.state='ready';
  }catch(e){
    select.innerHTML='<option value="">재질 조회 실패</option>';
    message.textContent=`재질 목록 조회에 실패했습니다. 서버 연결을 확인하고 다시 조회하세요. (${e.message})`;
    message.dataset.state='error';
    retry.hidden=false;
  }finally{
    updateReferenceCount();
    preview();
  }
}
$('retryMaterialsButton').addEventListener('click',()=>busy($('retryMaterialsButton'),loadMaterials));
async function init(){
  renderDimensions();
  // Load materials independently so a health/history error cannot hide its result.
  const materialsReady=loadMaterials();
  try{
    const [health,customers,items]=await Promise.all(['/api/health','/api/customers','/api/items'].map(url=>api(url)));
    Object.assign(state,{customers,items,smtp:health.smtpConfigured,mailMode:health.mailMode || 'preview',smtpIssue:health.smtpIssue});
    $('connection').textContent='Excel 연결됨';updateReferenceCount();
    $('mailStatus').textContent=state.mailMode==='preview'?'PREVIEW 모드':state.smtp?'SMTP 설정됨':'SMTP 미설정';$('mailHint').textContent=state.mailMode==='preview'?'파일만 생성 · 실제 발송 아님':(state.smtpIssue || '실제 전송 모드 · 수신 확인 필요');
    await loadOrders();
  }catch(e){$('connection').textContent='연결 확인 필요';$('banner').hidden=false;$('banner').textContent=e.message;toast(e.message,true);}
  await materialsReady;
}
init();










