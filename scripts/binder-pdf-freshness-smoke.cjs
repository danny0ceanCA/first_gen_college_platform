// Exercise the real notebook, conversation history provider and PDF download with an isolated API.
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {readFile}=require('node:fs/promises');
const {inflateSync}=require('node:zlib');
const {build}=require('esbuild');
const {chromium}=require('playwright');

async function main(){
 const app=`
  import {createElement as el} from 'react';import {createRoot} from 'react-dom/client';
  import Notebook from './src/TopicNotebook';import {ConversationHistoryProvider} from './src/ConversationHistory';
  import {browserPrivacy} from './src/browserPrivacy.mjs';browserPrivacy.start('pdf-parent');
  window.endSession=()=>browserPrivacy.stop('logout');
  window.beginDeletion=()=>browserPrivacy.forget({studentId:'alex',id:'call'},false,'pending-deletion');
  window.settleDeletion=()=>browserPrivacy.settleForget('pending-deletion',false);
  const language=location.hash==='#es'?'es':'en';
  createRoot(document.getElementById('root')).render(el(ConversationHistoryProvider,null,el(Notebook,{
   role:'parent',studentId:'alex',name:'Alex',initiallyOpen:true,language,t:(en,es)=>language==='es'?es:en,navigate:()=>{}
  })));
 `;
 const stubs={
  '@auth0/auth0-react':"export const useAuth0=()=>({isAuthenticated:true,user:{sub:'pdf-parent'},getAccessTokenSilently:async()=>'x.'+btoa(JSON.stringify({sub:'pdf-parent'}))+'.x'});",
  './api':"export const apiFetch=(path,options)=>fetch(path,options);",
  './FamilyStore':"export const useFamily=()=>({loading:false,students:[{id:'alex'}]});",
  './PersonalBinder':'export default ({children})=>children;', './useTopicRecaps':'export default ()=>({read:()=>undefined});',
  './StudentMemory':'export default ()=>null;', './StudentReviewRequests':'export const StudentReviewRequestsProvider=({children})=>children,StudentReviewRequests=()=>null,StudentReviewRequestEntry=()=>null;',
  './StudentComments':'export const useStudentComments=()=>({items:[],render:()=>null}),StudentCommentsProvider=({children})=>children,StudentEntryComments=()=>null;',
  './CoordinatorGuidance':'export const useGuidanceRequest=()=>async()=>({feedback:[]});'
 };
 const bundle=await build({stdin:{contents:app,resolveDir:process.cwd()},bundle:true,write:false,jsx:'automatic',loader:{'.css':'empty'},
  define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}'},plugins:[{name:'fixtures',setup(b){
   b.onResolve({filter:/.*/},args=>Object.hasOwn(stubs,args.path)?{path:args.path,namespace:'fixture'}:undefined);
   b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:stubs[args.path]}));
  }}]});
 const note=(id,content)=>({id,studentId:'alex',topic:'options',kind:'note',status:'saved',origin:'user',content,language:'en',translations:{},updatedAt:'2026-01-01T00:00:00Z',sources:[]});
 let notes,summary,failNotes,failOverview,hold;
 const server=createServer(async(req,res)=>{
  if(req.url==='/app.js'){res.writeHead(200,{'Content-Type':'text/javascript'});res.end(bundle.outputFiles[0].text);return;}
  if(!req.url.startsWith('/api/')){res.end('<div id="root"></div><script src="/app.js"></script>');return;}
  const chunks=[];for await(const p of req)chunks.push(p);const input=JSON.parse(Buffer.concat(chunks).toString()||'{}');
  let data={};
  if(req.url==='/api/topic-notes'){
   if(input.action==='load'&&hold){const pending=hold;hold=null;pending.entered();await pending.wait;}
   if(input.action==='load'&&failNotes)res.statusCode=503;data={notes,generatedSummaryIds:[],pendingCount:0};
  }
  if(req.url==='/api/conversation-history')data={items:[{id:'call',studentId:'alex',mode:'planning',summary:'Initial saved call',date:'2026-01-01T00:00:00Z',sources:[]}]};
  if(req.url==='/api/conversation-summary'){if(failOverview)res.statusCode=503;data={summary,sources:[],date:null};}
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));
 });
 let browser;
 try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  browser=await chromium.launch({headless:true,executablePath:process.env.ORIGEN_BROWSER_EXECUTABLE});
  for(const es of [false,true]){
   notes=[note('one','ERASEDPRIVATE'),note('two','OUTDATEDTEXT')];summary='OLDOVERVIEW';failNotes=failOverview=false;
   const page=await browser.newPage();try{
    page.on('pageerror',err=>console.error(err.message));page.setDefaultTimeout(12000);
    await page.goto('http://127.0.0.1:'+server.address().port+(es?'/#es':'/'));
    await page.locator('.notebook-options > summary').click();
    const button=topic=>page.getByRole('button',{name:es?(topic?'Guardar este tema en PDF':'Guardar carpeta en PDF'):(topic?'Save this topic as PDF':'Save binder as PDF'),exact:true});
    async function download(topic){
     const waiting=page.waitForEvent('download');await button(topic).click();const file=await waiting;
     const binary=(await readFile(await file.path())).toString('latin1');
     return [...binary.matchAll(/\/FlateDecode[^>]*>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g)].map(entry=>inflateSync(Buffer.from(entry[1],'latin1')).toString('latin1')).join('\n');
    }
    const before=await download(false);assert.match(before,/ERASEDPRIVATE/);assert.match(before,/OLDOVERVIEW/);
    // Simulate a second device deleting and correcting saved records while this tab remains open.
    notes=[note('two','CORRECTEDTEXT'),note('three','NEWENTRY')];summary='CURRENTOVERVIEW';
    for(const topic of [true,false]){
     const text=await download(topic);assert.ok(!/ERASEDPRIVATE|OUTDATEDTEXT|OLDOVERVIEW/.test(text),'PDF retained deleted or superseded text');
     assert.match(text,/CORRECTEDTEXT/);assert.match(text,/NEWENTRY/);
     if(topic)assert.doesNotMatch(text,/CURRENTOVERVIEW/);else assert.match(text,/CURRENTOVERVIEW/);
    }
    let downloads=0;page.on('download',()=>downloads++);
    await page.evaluate(()=>window.beginDeletion());
    await button(true).click();await page.locator('.notebook-export-error').waitFor();
    assert.equal(downloads,0,'A PDF was created while a matching deletion was still pending');
    await page.evaluate(()=>window.settleDeletion());
    const settled=await download(true);assert.match(settled,/CORRECTEDTEXT/);downloads=0;
    failNotes=true;await button(true).click();await page.locator('.notebook-export-error').waitFor();
    failNotes=false;failOverview=true;await button(false).click();await page.locator('.notebook-export-error').waitFor();
    assert.equal(downloads,0);
    let release,entered;const started=new Promise(r=>{entered=r;});
    hold={entered,wait:new Promise(r=>{release=r;})};
    try{
     await button(true).click();await started;await page.evaluate(()=>window.endSession());
    }finally{release();}
    await button(true).waitFor();assert.equal(downloads,0);
    console.log('PASS '+(es?'Spanish':'English')+' current binder and topic PDFs, failed reads and logout');
   }finally{await page.close();}
  }
 }finally{await browser?.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
