// A real plan editor and two tabs in a fresh browser context. The account and API are fictional.
const assert = require('node:assert/strict');
const {createServer} = require('node:http');
const {build} = require('esbuild');
const {chromium} = require('playwright');

async function main() {
  const entry = `
    import {createRoot} from 'react-dom/client';
    import {createElement} from 'react';
    import ActionPlan from './src/ActionPlan';
    import {browserPrivacy} from './src/browserPrivacy.mjs';
    browserPrivacy.start('fictional-parent');
    window.privacy=browserPrivacy;
    const root=createRoot(document.getElementById('root'));
    window.showPlan=(studentId,seed=null)=>root.render(createElement(ActionPlan,{
      scopeStudentId:studentId,studentId,name:studentId,role:'parent',language:'en',t:a=>a,seed
    }));
    window.showPlan('student-a');
  `;
  const modules = {
    '@auth0/auth0-react':`export const useAuth0=()=>({user:{sub:'fictional-parent'},getAccessTokenSilently:async()=>'x.'+btoa(JSON.stringify({sub:'fictional-parent'}))+'.x'});`,
    './api':`
      export async function apiFetch(path,options){
        const body=JSON.parse(options.body),data={plans:window.fixturePlans||[],creationIds:[],limited:false,supportsActions:true};
        if(body.action==='create'||(body.action==='load'&&window.holdLoad)){
          window.holdLoad=false;
          await new Promise(resolve=>{window.releaseRequest=resolve;});
          data.plans=[{id:'saved',studentId:'student-a',title:'Late private result',summaryIds:[],version:1,status:'active',steps:[]}];
        }
        return {ok:true,json:async()=>data};
      }
    `,
    './StudentFollowUp.tsx':'export const StudentFollowUpProvider=({children})=>children,StudentFollowUpSettings=()=>null,StudentFollowUpAction=()=>null;',
    './PrivateFollowUpUpdates':'export const PrivateFollowUpUpdates=()=>null;',
    './RecommendationSuggestion':'export default ()=>null;',
    './RecommendationEvaluation.tsx':'export default ()=>null;',
    './WorkspaceTalkButton':'export default ()=>null;'
  };
  const bundle=await build({stdin:{contents:entry,resolveDir:process.cwd()},bundle:true,write:false,jsx:'automatic',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"production"'},plugins:[{
    name:'fixture',setup(builder){
      builder.onResolve({filter:/.*/},args=>Object.hasOwn(modules,args.path)?{path:args.path,namespace:'fixture'}:undefined);
      builder.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:modules[args.path]}));
    }
  }]});
  const server=createServer((req,res)=>{
    if(req.url==='/app.js'){res.setHeader('Content-Type','text/javascript');res.end(bundle.outputFiles[0].text);}
    else{res.setHeader('Content-Type','text/html');res.end('<div id="root"></div><script src="/app.js"></script>');}
  });
  let browser;
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    browser=await chromium.launch({headless:true,executablePath:process.env.ORIGEN_BROWSER_EXECUTABLE});
    const context=await browser.newContext(),editor=await context.newPage(),other=await context.newPage();
    const url='http://127.0.0.1:'+server.address().port;
    await editor.goto(url);
    await other.goto(url);
    const title=editor.getByLabel('Action title',{exact:true});
    const add=editor.getByRole('button',{name:'Add an action'});
    await add.click();
    await title.fill('Handwritten family action');
    const emit=async target=>{
      await editor.evaluate(()=>{window.sawForget=false;const off=window.privacy.subscribe(()=>{off();window.sawForget=true;});});
      await other.evaluate(value=>window.privacy.forget(value),target);
      await editor.waitForFunction(()=>window.sawForget);
    };
    await emit({studentId:'student-b',id:'sibling-call'});
    assert.equal(await title.count(),1,'forgetting a sibling call erased the open action editor');
    assert.equal(await title.inputValue(),'Handwritten family action');
    await emit({id:'unrelated-call'});
    assert.equal(await title.inputValue(),'Handwritten family action','legacy ID-only forget erased manual work');
    await emit({studentId:'student-a',mode:'planning'});
    assert.equal(await title.inputValue(),'Handwritten family action','clearing conversation history erased manual work');
    await emit({studentId:'student-a',studentRemoved:false});
    assert.equal(await title.inputValue(),'Handwritten family action','clearing all conversation history erased manual work');
    await add.waitFor({state:'visible'});
    await editor.waitForFunction(()=>!document.querySelector('.action-plan-toolbar .button.primary')?.disabled);
    assert.equal(await editor.getByRole('alert').count(),0);
    await editor.evaluate(()=>window.showPlan('student-b'));
    await editor.waitForFunction(()=>document.querySelector('form.action-editor')===null);
    await editor.evaluate(()=>window.showPlan('student-a'));
    assert.equal(await title.inputValue(),'Handwritten family action');
    editor.on('dialog',dialog=>dialog.accept());
    await editor.evaluate(()=>window.showPlan('student-a',{serial:'seed',studentId:'student-a',noteId:'note',version:1,content:'Private call takeaway',topic:'transfer'}));
    await editor.getByText('Turn this note into an action').waitFor();
    await title.fill('Saved from the note');
    await editor.getByRole('checkbox').check();
    await editor.getByRole('button',{name:'Accept and save actions'}).click();
    await editor.waitForFunction(()=>!!window.releaseRequest);
    await emit({id:'same-student-call',studentId:'student-a'});
    await editor.evaluate(()=>{window.releaseRequest();window.releaseRequest=null;});
    await editor.waitForFunction(()=>!document.querySelector('.action-plan-toolbar .button.primary')?.disabled);
    assert.equal(await title.count(),0);
    assert.equal(await editor.getByText('Late private result').count(),0);
    assert.equal(await editor.getByText('Saved to your account.').count(),0);
    await editor.evaluate(()=>{window.fixturePlans=[{id:'linked-plan',studentId:'student-a',title:'A saved plan',version:1,
      status:'active',category:'transfer',summaryIds:['original-call'],steps:[{id:'step',title:'Call the registrar',action:'Ask about enrollment',status:'not-started',sources:[]}]}];});
    await editor.getByRole('button',{name:'Refresh plan'}).click();
    await editor.getByRole('button',{name:'Edit action'}).click();
    await title.fill('Edited registrar action');
    await emit({id:'different-call',studentId:'student-a'});
    assert.equal(await title.inputValue(),'Edited registrar action','known unrelated source must survive');
    await emit({id:'original-call',studentId:'student-a'});
    await title.waitFor({state:'detached'});
    await add.click();
    await title.fill('Remove with this student');
    await emit({studentId:'student-a',studentRemoved:true});
    await title.waitFor({state:'detached'});
    await add.click();
    await title.fill('Discard at logout');
    await editor.evaluate(()=>{window.holdLoad=true;});
    await editor.getByRole('button',{name:'Refresh plan'}).click();
    await editor.waitForFunction(()=>!!window.releaseRequest);
    await other.evaluate(()=>window.privacy.stop('logout'));
    await editor.waitForFunction(()=>!window.privacy.valid());
    await editor.evaluate(()=>window.releaseRequest());
    await editor.getByRole('alert').waitFor();
    assert.equal(await title.count(),0);
    assert.equal(await editor.getByText('Late private result').count(),0);
    console.log('PASS: sibling and legacy forget preserve manual work, source forget invalidates a pending save, logout clears drafts and rejects a late load.');
  } finally{if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
