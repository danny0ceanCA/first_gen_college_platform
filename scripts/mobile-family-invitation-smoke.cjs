// Exercise the mobile settings component with its web renderer and delayed local API replies.
const assert = require('node:assert/strict');
const path = require('node:path');
const {build} = require('esbuild');
const {chromium} = require('playwright');

async function main() {
  const mobile = path.resolve(__dirname, '../mobile');
  const bundle = await build({
    absWorkingDir: mobile, bundle: true, write: false, jsx: 'automatic',
    stdin: {resolveDir: mobile, loader: 'tsx', contents: `
      import {createRoot} from 'react-dom/client';
      import AccountLinks from './src/AccountLinks';
      const students=[{id:'first',name:'Alex'},{id:'second',name:'Sam'}];
      createRoot(document.getElementById('root')).render(<AccountLinks students={students} es={location.hash==='#es'} onChange={()=>{}}/>);
    `},
    alias: {'react-native': 'react-native-web'},
    define: {'process.env.NODE_ENV': '"production"', 'process.env.EXPO_PUBLIC_WEB_URL': '"https://family.invalid"'},
    plugins: [{name: 'local-session', setup(builder) {
      const stubs = {
        './Session': "export const useSession=()=>({subject:'parent',getToken:async()=>'test'});",
        './authConfig': "export const authConfig={apiUrl:''};",
        '@react-native-async-storage/async-storage': 'export default {};'
      };
      builder.onResolve({filter: /.*/}, ({path}) => Object.hasOwn(stubs, path) ? {path, namespace: 'stub'} : undefined);
      builder.onLoad({filter: /.*/, namespace: 'stub'}, ({path}) => ({contents: stubs[path]}));
    }}]
  });
  const browser = await chromium.launch({headless: true, executablePath: process.env.ORIGEN_BROWSER_EXECUTABLE});
  try {
    for (const es of [false, true]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(4500);
      const release = Promise.withResolvers();
      let invites = [], created = 0;
      await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== 'http://127.0.0.1:9876') return route.abort();
        if (url.pathname === '/app.js') return route.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text});
        if (url.pathname !== '/api/account-links') return route.fulfill({contentType:'text/html',body:'<div id="root"></div><script src="/app.js"></script>'});
        const {action,studentId,role} = route.request().postDataJSON();
        let generated = {};
        if (action === 'create') {
          created++;
          const invite = {id:String(created), studentId, role, studentName:studentId==='first'?'Alex':'Sam', expiresAt:'2099-01-01'};
          invites = [...invites.filter(i => i.studentId!==studentId || i.role!==role), invite];
          generated = {inviteId:invite.id,token:String(created).repeat(43)};
          if (created===1) await release.promise;
        }
        return route.fulfill({json:{links:[],invites,...generated}});
      });
      await page.goto('http://127.0.0.1:9876/'+(es?'#es':''));
      const button = name => page.getByRole('button',{name,exact:true});
      const create = button(es?'Crear enlace de invitación':'Create invitation link');
      const share = button(es?'Compartir invitación':'Share invitation');
      await Promise.all([
        page.waitForRequest(req=>req.url().endsWith('/api/account-links') && req.postDataJSON()?.action==='create'),
        create.click()
      ]);
      if(es) await button('Invitar padre o madre').click();
      else await button('Sam').click();
      release.resolve();
      await page.getByText(es?'Alex · Invitación pendiente':'Alex · Pending invitation').waitFor();
      assert.equal(await share.count(),0,'An invitation for the previous selection appeared.');
      await create.click();
      await share.waitFor();
      await page.getByText('https://family.invalid/#invite/'+'2'.repeat(43),{exact:true}).waitFor();
      assert.deepEqual([invites[1].studentId,invites[1].role],es?['first','parent']:['second','student']);
      await button(es?'Sam':'Invite parent').click();
      assert.equal(await share.count(),0);
      await page.close();
    }
    console.log('PASS: delayed mobile invitations and selected student/role in English and Spanish.');
  } finally {
    await browser.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
