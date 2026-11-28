// Drop the first response after the real family repository has saved the student.
const assert = require('node:assert/strict');
const path = require('node:path');
const {build} = require('esbuild');
const {chromium} = require('playwright');

async function mobileBundle() {
  const mobile = path.resolve(__dirname, '../mobile');
  const wrapper = '({children})=>children';
  const stubs = {
    './src/Session': `export const SessionProvider=${wrapper},useSession=()=>({subject:'test-parent',getToken:async()=>'test'});`,
    './src/MobilePermission': `export default ${wrapper};export const NativeAgeScreen=()=>null;`,
    './src/AccountLinks': `export default ()=>null;export const MobileInvitations=${wrapper},useAccountInvites=()=>({revision:1});`,
    './authConfig': "export const authConfig={apiUrl:''};",
    '@react-native-async-storage/async-storage': "export default {getItem:async key=>key==='origen.mobile.language'&&location.hash==='#es'?'es':null};",
    'react-native-safe-area-context': `export const SafeAreaProvider=${wrapper},SafeAreaView=${wrapper};`,
    'expo-status-bar': 'export const StatusBar=()=>null;'
  };
  for (const name of ['Welcome','ConversationHistory','LandingStory','LandingScene']) stubs[`./src/${name}`] = 'export default ()=>null;';
  const bundle = await build({absWorkingDir:mobile, bundle:true, write:false, jsx:'automatic',
    stdin:{resolveDir:mobile,loader:'tsx',contents:"import {createRoot} from 'react-dom/client';import App from './App';createRoot(document.getElementById('root')).render(<App/>);"},
    alias:{'react-native':'react-native-web'}, define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'local-family-screen',setup(builder){
      builder.onResolve({filter:/.*/},({path})=>Object.hasOwn(stubs,path)?{path,namespace:'stub'}:undefined);
      builder.onLoad({filter:/.*/,namespace:'stub'},({path})=>({contents:stubs[path]}));
    }}]
  });
  return bundle.outputFiles[0].text;
}

async function testSave(browser, bundle, es) {
  const {fixture} = await import('../server/family-fixture.mjs');
  const {run, pool} = await fixture();
  const page = await browser.newPage();
  const parent = 'fictional-parent';
  const savedIds = [];
  try {
    await run(parent, {action:'save-account',account:{firstName:'Jamie',email:'',role:'parent'}});
    page.setDefaultTimeout(8000);
    if(es) {
      await page.addInitScript(()=>Object.defineProperty(crypto,'randomUUID',{value:undefined}));
      // Separate drafts can open at the same instant on two devices.
      await page.clock.setFixedTime(new Date('2026-09-01T12:00:00Z'));
    }
    await page.route('**/*', async route=>{
      const url = new URL(route.request().url());
      if(url.origin !== 'http://127.0.0.1:9876') return route.abort();
      if(url.pathname === '/app.js') return route.fulfill({contentType:'application/javascript',body:bundle});
      if(url.pathname !== '/api/family') return route.fulfill({contentType:'text/html',body:'<div id="root"></div><script src="/app.js"></script>'});
      const operation = route.request().postDataJSON();
      const family = await run(parent,operation);
      if(operation.action === 'save-student') {
        savedIds.push(operation.student.id);
        if(savedIds.length === 1) return route.abort('failed');
      }
      return route.fulfill({json:family});
    });
    await page.goto('http://127.0.0.1:9876/'+(es?'#es':''));
    const add = page.getByRole('button',{name:es?'Agregar estudiante':'Add student',exact:true}).first();
    const save = page.getByRole('button',{name:es?'Guardar perfil':'Save profile',exact:true});
    const name = page.getByRole('textbox',{name:es?'Nombre del estudiante':'Student name',exact:true});
    await add.click();
    await name.fill('Robin');
    await Promise.all([page.waitForEvent('requestfailed',request=>request.url().endsWith('/api/family')),save.click()]);
    assert.equal((await run(parent,{action:'load'})).students.length,1);
    await name.fill('Robin Lee');
    await save.click();
    await name.waitFor({state:'hidden'});
    assert.equal(savedIds[1],savedIds[0],'Retry submitted a different student ID after the first save committed');
    const students = async()=>(await run(parent,{action:'load'})).students;
    assert.deepEqual((await students()).map(s=>s.name),['Robin Lee']);
    await add.click();
    await name.fill('Jules');
    await save.click();
    await name.waitFor({state:'hidden'});
    assert.notEqual(savedIds[2],savedIds[0],'Two different profiles received one ID');
    await page.getByRole('button',{name:/Robin Lee/}).first().click();
    await name.fill('Robin J. Lee');
    await save.click();
    await name.waitFor({state:'hidden'});
    assert.equal(savedIds[3],savedIds[0],'Editing an existing profile changed its ID');
    assert.deepEqual((await students()).map(s=>s.name).sort(),['Jules','Robin J. Lee']);
  } finally {await page.close();await pool.end();}
}

async function main() {
  const bundle = await mobileBundle();
  const browser = await chromium.launch({headless:true,executablePath:process.env.ORIGEN_BROWSER_EXECUTABLE});
  try {for(const es of [false,true]) await testSave(browser,bundle,es);}
  finally {await browser.close();}
  console.log('PASS: English and Spanish mobile student creation, retry after commit, and profile editing.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
