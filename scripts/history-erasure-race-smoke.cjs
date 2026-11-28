// Two local tabs using the actual history provider and fictional API responses.
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {build}=require('esbuild');
const {chromium}=require('playwright');

async function main(){
  const entry=`
    import {createRoot} from 'react-dom/client';
    import {createElement} from 'react';
    import ConversationHistory,{ConversationHistoryProvider,useConversationHistory} from './src/ConversationHistory';
    import {browserPrivacy} from './src/browserPrivacy.mjs';
    browserPrivacy.start('test-parent');
    window.privacy=browserPrivacy;window.events=0;window.settled=0;
    browserPrivacy.subscribe(()=>window.events++);browserPrivacy.subscribeForgetSettlement(()=>window.settled++);
    function Reader(){const store=useConversationHistory();window.store=store;
      return createElement('output',null,store.loading?'loading':store.items.map(item=>item.id).join(','));}
    delete window.IntersectionObserver;
    const root=createRoot(document.body.appendChild(document.createElement('div')));
    const render=withOverview=>root.render(createElement(ConversationHistoryProvider,null,createElement(Reader),
      withOverview&&createElement(ConversationHistory,{studentId:'a',mode:'finance',title:'Finanzas',t:(en,es)=>es})));
    window.showOverview=()=>render(true);render(false);
  `;
  const fixtures={
    '@auth0/auth0-react':`export const useAuth0=()=>({isAuthenticated:true,user:{sub:'test-parent'},getAccessTokenSilently:async()=>{
      if(window.pauseNextToken){window.pauseNextToken=false;await new Promise(resolve=>window.resumeToken=resolve);}
      return 'x.'+btoa(JSON.stringify({sub:'test-parent'}))+'.x';}});`,
    './FamilyStore':"export const useFamily=()=>({loading:false,error:false,students:[{id:'a'},{id:'b'}]});",
    './api':"export function apiFetch(path,options){return fetch(path,{...options,headers:{...options.headers,'x-test-tab':location.pathname.slice(1)}});}"
  };
  const bundle=await build({stdin:{contents:entry,resolveDir:process.cwd()},bundle:true,write:false,jsx:'automatic',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'fixtures',setup(b){
    b.onResolve({filter:/.*/},a=>Object.hasOwn(fixtures,a.path)?{path:a.path,namespace:'stub'}:undefined);
    b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:fixtures[a.path]}));
  }}]});
  const item=(id,studentId,mode='finance')=>({id,studentId,mode,summary:id,date:'2026-01-01T10:00:00.000Z',sources:[]});
  let rows=[item('erased','a'),item('planning','a','planning'),item('sibling','b')];
  const holds=new Map(),saves=[];let rejectDelete=false,deleteRequests=0;
  function hold(tab,action){
    let entered,release;const started=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
    holds.set(tab+action,{entered,gate});return {started,release};
  }
  const server=createServer(async(req,res)=>{
    if(req.url==='/app.js'){res.writeHead(200,{'Content-Type':'text/javascript'});res.end(bundle.outputFiles[0].text);return;}
    if(!req.url.startsWith('/api/')){res.end('<body><script defer src="/app.js"></script></body>');return;}
    const parts=[];for await(const part of req)parts.push(part);
    const body=JSON.parse(Buffer.concat(parts)),key=req.headers['x-test-tab']+body.action;
    const delay=holds.get(key);holds.delete(key);
    if(body.action==='delete'||body.action==='clear'){
      deleteRequests++;
      if(delay){delay.entered();await delay.gate;}
      if(rejectDelete){rejectDelete=false;res.writeHead(503,{'Content-Type':'application/json'});res.end('{"error":"history_unavailable"}');return;}
      rows=rows.filter(row=>body.action==='delete'?row.id!==body.id:row.studentId!==body.studentId||(body.mode&&row.mode!==body.mode));
    }
    if(body.action==='save'){saves.push(body.item.id);rows=rows.filter(r=>r.id!==body.item.id).concat(body.item);}
    const visible=rows.filter(row=>body.studentId===undefined||body.studentId===row.studentId);
    const data=body.action==='overview'?{summary:visible.filter(r=>!body.mode||r.mode===body.mode).map(r=>r.summary).join(' + '),date:null,sources:[]}:{items:visible};
    if(delay&&body.action!=='delete'&&body.action!=='clear'){delay.entered();await delay.gate;}
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(data));
  });
  let browser;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const url='http://127.0.0.1:'+server.address().port;
    browser=await chromium.launch({headless:true,executablePath:process.env.ORIGEN_BROWSER_EXECUTABLE});
    const context=await browser.newContext(),a=await context.newPage(),b=await context.newPage();
    await b.goto(url+'/writer');await b.waitForFunction(()=>window.store&&!window.store.loading);
    const delayed=hold('reader','load');await a.goto(url+'/reader');await delayed.started;
    await b.evaluate(()=>window.store.remove('erased'));
    await a.waitForFunction(()=>window.settled>0);
    delayed.release();await a.waitForFunction(()=>!window.store.loading);
    assert.equal(await a.locator('output').innerText(),'planning,sibling','a late first load revived an erased ID the tab had never seen');
    const first=item('later-erased','a');await b.evaluate(x=>window.store.add(x),first);
    const save=hold('reader','save');const adding=a.evaluate(x=>window.store.add(x),item('new-sibling','b'));
    await save.started;
    const overview=hold('reader','overview');
    const reading=a.evaluate(async()=>{try{return (await window.store.overview('a',undefined,'en')).summary;}catch{return null;}});
    await overview.started;
    await a.evaluate(()=>{window.early=window.privacy.capture({id:'pending',studentId:'a',mode:'finance'});});
    const clear=hold('writer','clear'),clearing=b.evaluate(()=>window.store.clear('a','finance'));
    await clear.started;
    await a.waitForFunction(()=>window.early.signal.aborted);
    await a.evaluate(()=>{window.later=window.privacy.capture({id:'newer',studentId:'a',mode:'finance'});});
    assert.equal((await a.evaluate(()=>window.store.overview('a','finance','es'))).summary,'');
    assert.match((await a.evaluate(()=>window.store.overview('b',undefined,'es'))).summary,/sibling/);
    clear.release();await clearing;await a.waitForFunction(()=>window.settled>1);
    assert.equal(await a.evaluate(()=>window.later.valid()),true,'a commit notification cancelled new work');
    save.release();overview.release();await adding;
    assert.doesNotMatch((await reading)||'',/later-erased/,'an overview returned a forgotten discussion');
    assert.equal(await a.locator('output').innerText(),'planning,sibling,new-sibling','older save response revived a cleared mode or lost an unrelated save');
    assert.deepEqual(saves,['later-erased','new-sibling']);
    assert.equal(await a.evaluate(x=>window.store.add(x),item('local-draft','new-student')),'pending');
    await a.waitForFunction(()=>!window.store.loading&&window.store.items.some(i=>i.id==='local-draft'));
    await a.evaluate(x=>window.store.add(x),item('visible-before-delete','a'));
    await a.evaluate(()=>window.showOverview());
    await a.getByText('visible-before-delete',{exact:true}).waitFor();
    await b.evaluate(()=>window.store.remove('visible-before-delete'));
    await a.getByText('visible-before-delete',{exact:true}).waitFor({state:'hidden'});
    await a.waitForFunction(()=>window.settled===3&&!window.store.items.some(i=>i.id==='visible-before-delete'));
    assert.equal(await a.evaluate(()=>window.store.items.some(i=>i.id==='local-draft')),true,'a sibling deletion hid an unrelated pending summary');
    const restored=()=>a.waitForFunction(()=>window.store.items.some(i=>i.id==='planning'));
    rejectDelete=true;
    const failed=hold('writer','delete');
    const failure=b.evaluate(()=>window.store.remove('planning').then(()=>false,()=>true));
    await failed.started;await a.waitForFunction(()=>!window.store.items.some(i=>i.id==='planning'));
    failed.release();assert.equal(await failure,true);await restored();
    await b.clock.install();
    const beforeTimeout=deleteRequests;
    const stalled=b.evaluate(()=>{window.pauseNextToken=true;return window.store.remove('planning').then(()=>null,e=>e.name);});
    await b.waitForFunction(()=>!!window.resumeToken);
    await a.waitForFunction(()=>!window.store.items.some(i=>i.id==='planning'));
    await b.clock.fastForward(20001);
    assert.equal(await stalled,'TimeoutError');await restored();
    await b.evaluate(()=>window.resumeToken());
    assert.equal(deleteRequests,beforeTimeout,'credential timeout issued a late deletion');
    await a.clock.install();
    await b.evaluate(()=>window.privacy.forget({id:'planning'},true,'orphaned-operation'));
    await a.waitForFunction(()=>!window.store.items.some(i=>i.id==='planning'));
    await a.clock.fastForward(30001);await restored();
    console.log('Passed two-tab history deletion, scoped clear, delayed initial load, overview and unrelated save.');
  }finally{await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
