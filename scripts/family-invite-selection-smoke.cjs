// Render Settings' actual invitation form with synthetic family data and the real invitation repository.
const assert = require('node:assert/strict');
const {build} = require('esbuild');
const {chromium} = require('playwright');

async function main() {
  const {fixture} = await import('../server/family-fixture.mjs');
  const {createLinksRepository} = await import('../server/account-links.mjs');
  const students = [{id:'alex',name:'Alex'}, {id:'rosa',name:'Rosa'}];
  const bundle = await build({
    stdin: {contents: `
      import {createRoot} from 'react-dom/client';
      import LinkedAccounts from './src/LinkedAccounts';
      createRoot(document.getElementById('root')).render(<LinkedAccounts t={(en,es)=>location.search==='?es'?es:en}/>);
    `, loader:'tsx', resolveDir:process.cwd()},
    bundle:true, write:false, jsx:'automatic', loader:{'.css':'empty'},
    define:{'import.meta.env.VITE_API_URL':'""','process.env.NODE_ENV':'"production"'},
    plugins:[{name:'fictional-family', setup(builder) {
      const stubs = {
        './FamilyStore': 'export const useFamily=()=>({cloud:true,reload:()=>{},students:'+JSON.stringify(students)+'});',
        '@auth0/auth0-react': 'export const useAuth0=()=>({getAccessTokenSilently:async()=>"family-owner"});'
      };
      builder.onResolve({filter:/.*/}, ({path})=>Object.hasOwn(stubs,path)?{path,namespace:'stub'}:undefined);
      builder.onLoad({filter:/.*/,namespace:'stub'}, ({path})=>({contents:stubs[path]}));
    }}]
  });
  const f = await fixture();
  let browser;
  try {
    const run = createLinksRepository(f.pool);
    for(const student of students) await f.run('family-owner',{action:'save-student',student});
    browser = await chromium.launch({headless:true,executablePath:process.env.ORIGEN_BROWSER_EXECUTABLE});
    for(const lang of ['en','es']){
      const page = await browser.newPage();
      page.setDefaultTimeout(5000);
      const origin = 'http://127.0.0.1:9864';
      let hold;
      await page.route('**/*', async route=>{
        const url = new URL(route.request().url());
        if(url.origin!==origin)return route.abort();
        if(url.pathname==='/app.js')return route.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text});
        if(url.pathname==='/api/account-links'){
          const body=route.request().postDataJSON(), result=await run('family-owner',body);
          if(body.action==='create'&&hold)await hold.promise;
          return route.fulfill({json:result});
        }
        return route.fulfill({contentType:'text/html',body:'<div id="root"></div><script src="/app.js"></script>'});
      });
      await page.goto(origin+'/?'+lang);
      const create = page.getByRole('button',{name:lang==='en'?'Create invitation link':'Crear enlace de invitación'});
      const recipient = page.getByRole('combobox',{name:lang==='en'?/Invite a/:/Invitar a/});
      const profile = page.getByRole('combobox',{name:lang==='en'?/Student profile/:/Perfil del estudiante/});
      const urlInput = page.getByRole('textbox');
      const refresh = page.getByRole('button',{name:lang==='en'?'Refresh linked accounts':'Actualizar cuentas vinculadas'});
      for(const change of [()=>profile.selectOption('rosa'),()=>recipient.selectOption('parent')]){
        hold = Promise.withResolvers();
        const started=page.waitForRequest(r=>r.url().endsWith('/api/account-links')&&r.postDataJSON()?.action==='create');
        await create.click();
        try{await started;await change();}finally{hold.resolve();}
        await page.waitForFunction(()=>!document.querySelector('.link-invite-form button').disabled);
        assert.equal(await urlInput.count(),0,'The previous selection must never supply the share link for the current form');
        hold=undefined;
      }
      await create.click();
      const token=new URL(await urlInput.inputValue()).hash.slice('#invite/'.length);
      const {invitation}=await run('recipient',{action:'inspect',token});
      assert.equal(invitation.studentName,'Rosa');
      assert.equal(invitation.role,'parent');
      // Another session replaces this invitation. Refresh must remove its copy/share controls.
      await run('family-owner',{action:'create',studentId:'rosa',role:'parent'});
      await refresh.click();
      await urlInput.waitFor({state:'hidden'});
      await page.close();
    }
    console.log('PASS: delayed family invites stay scoped to student and role; replaced links disappear on refresh (English and Spanish).');
  }finally{
    await browser?.close();
    await f.pool.end();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
