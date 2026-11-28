// Run the real entry route and guardian form against a fictional family and local repository.
const assert = require('node:assert/strict');
const {build} = require('esbuild');
const {chromium} = require('playwright');

async function main() {
  const {fixture} = await import('../server/family-fixture.mjs');
  const {createPermissionRepository} = await import('../server/guardian-permission.mjs');
  const bundle = await build({
    entryPoints: ['src/main.tsx'], bundle: true, write: false, jsx: 'automatic',
    define: {'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"'},
    loader: {'.css': 'empty'},
    plugins: [{name: 'offline-workspace', setup(builder) {
      const stubs = {
        './Entry': 'export default ()=> "Family workspace";',
        './NativeWelcome': 'export default ()=> null;',
        './PrivateSession': 'export default ({children})=> children;',
        './WorkspaceArrival': 'export default ({children})=> children;',
        '@auth0/auth0-react': 'export const Auth0Provider=({children})=> children;'
      };
      builder.onResolve({filter: /.*/}, ({path}) => Object.hasOwn(stubs, path) ? {path, namespace: 'stub'} : undefined);
      builder.onLoad({filter: /.*/, namespace: 'stub'}, ({path}) => ({contents: stubs[path]}));
    }}]
  });
  const f = await fixture();
  let browser;
  try {
    let lastMail;
    const permission = createPermissionRepository(f.pool, {mailer: {send: async mail => {lastMail = mail; return 'mock';}}});
    async function request(subject) {
      await permission.account(subject, {action: 'screen', ageBand: '13to17', audience: 'grade9plus'});
      await permission.account(subject, {action: 'request', guardianEmail: 'family@example.invalid'});
      return lastMail;
    }
    const first = await request('first-student');
    const second = await request('second-student');
    browser = await chromium.launch({headless: true, executablePath: process.env.ORIGEN_BROWSER_EXECUTABLE});
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const origin = 'http://127.0.0.1:9876';
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/app.js') return route.fulfill({contentType: 'application/javascript', body: bundle.outputFiles[0].text});
      if (url.pathname === '/api/guardian-permission') {
        try {
          return await route.fulfill({json: await permission.guardian(route.request().postDataJSON())});
        } catch (error) {
          return route.fulfill({status: error.status || 500, json: {error: 'permission_unavailable'}});
        }
      }
      return route.fulfill({contentType: 'text/html', body: '<div id="root"></div><script src="/app.js"></script>'});
    });
    const follow = token => page.evaluate(value => { location.hash = 'guardian/' + value; }, token);
    const view = reference => page.getByText(reference, {exact: false}).waitFor();
    const status = async subject => (await permission.account(subject, {action: 'status'})).status;
    await page.goto(origin + '/#guardian/' + first.approvalToken);
    await view(first.requestId);
    await page.getByRole('checkbox').check();
    await follow(second.approvalToken);
    await view(second.requestId);
    assert.equal(await page.getByRole('checkbox').isChecked(), false);
    assert.equal(new URL(page.url()).hash, '#guardian');
    await page.getByRole('button', {name: 'Español'}).click();
    await page.getByRole('checkbox').check();
    await page.getByRole('button', {name: 'Autorizar el uso de la cuenta'}).click();
    await page.getByText(/Permiso registrado/).waitFor();
    assert.equal(await status('first-student'), 'pending');
    assert.equal(await status('second-student'), 'approved');

    // Back and forward can traverse two entries with the identical scrubbed URL.
    const secondEntry = await page.evaluate(() => history.state.guardianEntry);
    await page.evaluate(() => history.back());
    await page.getByText(/This link is unavailable/).waitFor();
    assert.equal(await page.getByRole('checkbox').count(), 0);
    await page.evaluate(() => history.forward());
    await page.waitForFunction(entry => history.state?.guardianEntry === entry, secondEntry);
    assert.equal(await page.getByRole('checkbox').count(), 0);
    await page.evaluate(() => { location.hash = 'app'; });
    await page.getByText('Family workspace').waitFor();
    await follow(second.withdrawalToken);
    await view(second.requestId);
    await page.getByRole('checkbox').check();
    await page.getByRole('button', {name: 'Withdraw permission'}).click();
    await page.getByText(/Permission withdrawn/).waitFor();
    assert.equal(await status('second-student'), 'revoked');
    assert.equal(await status('first-student'), 'pending');
    await page.reload();
    await page.getByText(/This link is unavailable/).waitFor();
    assert.equal(await page.getByRole('checkbox').count(), 0);
    console.log('PASS: same-tab request replacement, fresh confirmation, Spanish approval, English withdrawal and scrubbed-link reload.');
  } finally {
    await browser?.close();
    await f.pool.end();
  }
}
main().catch(error => {console.error(error); process.exitCode = 1;});
