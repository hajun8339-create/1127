const fs=require('node:fs');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const source=fs.readFileSync('public/app.js','utf8').replace(/init\(\);\s*$/, '');
const elements=new Map();
function el(id){if(!elements.has(id))elements.set(id,{value:'',innerHTML:'',textContent:'',disabled:false,hidden:false,dataset:{},addEventListener(){}});return elements.get(id);}
const context=vm.createContext({document:{getElementById:el,querySelectorAll:()=>[]},console,setTimeout,clearTimeout,Number,String,Error,Promise});
vm.runInContext(source,context);
(async()=>{
  const material={id:'M001',name:'탄소강(교육용)',density:7.85};
  context.fetch=async()=>({ok:true,json:async()=>[material]});
  await vm.runInContext('loadMaterials()',context);
  assert.equal(el('material').innerHTML,'<option value="">재질을 선택하세요</option><option value="M001">탄소강(교육용)</option>');
  el('material').value='M001';vm.runInContext('preview()',context);
  assert.equal(el('density').value,'7.85');
  el('material').value='';vm.runInContext('preview()',context);assert.equal(el('density').value,'');
  context.fetch=async()=>({ok:true,json:async()=>[]});
  await vm.runInContext('loadMaterials()',context);
  assert.equal(el('materialMessage').dataset.state,'empty');assert.ok(el('materialMessage').textContent.includes('0건'));assert.equal(el('material').disabled,true);assert.equal(el('saveButton').disabled,true);
  context.fetch=async()=>({ok:false,json:async()=>({error:'파일을 읽을 수 없습니다.'})});
  await vm.runInContext('loadMaterials()',context);
  assert.equal(el('materialMessage').dataset.state,'error');assert.ok(el('materialMessage').textContent.includes('실패'));assert.equal(el('retryMaterialsButton').hidden,false);
  context.fetch=async()=>({ok:true,json:async()=>[material]});
  await vm.runInContext('loadMaterials()',context);
  assert.equal(el('materialMessage').dataset.state,'ready');assert.equal(el('material').disabled,false);assert.equal(el('saveButton').disabled,false);
  console.log('PASS: code/name options, density selection/reset, empty/error states and retry recovery');
})().catch(e=>{console.error(e);process.exitCode=1});
