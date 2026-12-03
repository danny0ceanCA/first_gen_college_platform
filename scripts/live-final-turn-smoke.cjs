// Drive the real Home voice UI with fictional data and locally intercepted services.
const assert = require('node:assert/strict');
const {createRequire} = require('node:module');
const load = process.env.ORIGEN_BROWSER_MODULE_ROOT
  ? createRequire(process.env.ORIGEN_BROWSER_MODULE_ROOT + '/package.json') : require;
const {chromium} = load('playwright');
const {setup, studentId} = require('./student-memory-smoke.cjs');

async function check(browser, language, ending) {
  const summaries = [];
  const {page, state} = await setup(browser, {language, configurePage: async page => {
    await page.route('**/api/review-requests', route => route.fulfill({
      json: {enabled:false, available:false, requests:[], nextCursor:null, activity:[]},
    }));
    await page.route('**/api/profile-voice', route => route.fulfill({
      json: route.request().postDataJSON().sdp ? {
        sdp:'v=0\r\n', voiceProvider:'live', playWelcome:false,
        voiceSession:{model:'gpt-live-1.1', language, tools:[], openingMode:'ready'},
      } : {},
    }));
    await page.route('**/api/conversation-summary', route => {
      summaries.push(route.request().postDataJSON());
      return route.fulfill({json:{summary:'Fictional call', sources:[]}});
    });
  }});
  const correction = language === 'en'
    ? 'Actually, I will rent near campus.' : 'En realidad, voy a alquilar cerca del campus.';
  try {
    await page.locator('.shared-voice .voice-origen-button').first().click();
    await page.waitForFunction(() => window.connections.at(-1)?.connectionState === 'connected');
    await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/conversation-summary', {timeout:5000}),
      page.evaluate(async ({correction, ending}) => {
        window.emit({type:'session.started'});
        window.emit({type:'session.input_transcript.delta', delta:correction, start_ms:100, end_ms:900});
        if (ending === 'settled') await new Promise(resolve => setTimeout(resolve, 1500));
        if (ending === 'manual') {
          // End the call and then disconnect without waiting for a synthetic farewell.
          const end = document.querySelector('.shared-voice .voice-end');
          end.click();
          end.click();
        } else if (ending !== 'transport') window.emit({type:'session.closed'});
        else window.dc.onclose();
      }, {correction, ending}),
    ]);
    await page.waitForFunction(() => window.connections.at(-1).connectionState === 'closed');
    assert.equal(summaries.length, 1, 'One summary submission for this call');
    assert.equal(summaries[0].studentId, studentId);
    assert.equal(summaries[0].language, language);
    assert.deepEqual(summaries[0].turns.map(({role, text}) => ({role, text})), [{role:'user', text:correction}]);
    if (ending === 'provider' || ending === 'transport') {
      assert.equal(summaries[0].turns[0].transcriptStatus, 'partial_at_close');
      assert.equal(summaries[0].qualityComplete, false);
    } else if (ending === 'settled') {
      assert.equal(summaries[0].turns[0].transcriptStatus, undefined);
      assert.equal(summaries[0].qualityComplete, true);
    }
    assert.equal(state.writes.length, 0, 'Ending a call cannot authorize a profile change');
    assert.deepEqual(state.errors, []);
    console.log('PASS', language, ending, 'sent the last words once for the selected student.');
  } finally {
    await page.close();
  }
}

(async () => {
  const browser = await chromium.launch({
    headless:true, executablePath:process.env.ORIGEN_BROWSER_EXECUTABLE || undefined,
  });
  try {
    for (const language of ['en', 'es']) {
      for (const ending of ['settled', 'provider', 'transport', 'manual']) await check(browser, language, ending);
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
