// Exercise the actual Home call button and playback recovery with fictional data.
const assert=require('node:assert/strict');
const {createRequire}=require('node:module');
const browserRequire=process.env.ORIGEN_BROWSER_MODULE_ROOT?createRequire(process.env.ORIGEN_BROWSER_MODULE_ROOT+'/package.json'):require;
const {chromium}=browserRequire('playwright');
const {setup}=require('./student-memory-smoke.cjs');

async function check(browser,language,scenario){
 const legacy=scenario==='legacy',onboarding=scenario==='onboarding';
 const openingLine=language==='en'?'Hi. What’s on your mind today?':'Hola. ¿De qué te gustaría hablar hoy?';
 const {page,state}=await setup(browser,{language,configurePage:async p=>{
  await p.route('**/api/review-requests',r=>r.fulfill({json:{enabled:false,available:false,requests:[],nextCursor:null,activity:[]}}));
  await p.route('**/api/profile-voice',r=>r.fulfill({json:r.request().postDataJSON().sdp?
   {sdp:'v=0\r\n',voiceProvider:'live',playWelcome:onboarding,voiceSession:{model:legacy?'gpt-live-1':'gpt-live-1.1',language,onboarding,
    ...(onboarding||legacy?{}:{openingMode:'ready',openingLine})}}:{}}));
 }});
 try{
  await page.evaluate(scenario=>{
   window.allowAudio=scenario==='media-first';
   const play=HTMLMediaElement.prototype.play;
   HTMLMediaElement.prototype.play=function(){
    if(window.allowAudio)Object.defineProperty(this,'paused',{configurable:true,value:false});
    return play.call(this);
   };
   RTCPeerConnection.prototype.setRemoteDescription=async function(){
    const context=new AudioContext(),stream=context.createMediaStreamDestination().stream;
    const attach=()=>this.ontrack({streams:scenario==='streamless'?[]:[stream],track:stream.getAudioTracks()[0]});
    if(scenario==='media-first')attach();
    this.connectionState='connected';this.onconnectionstatechange();this.dc.onopen();
    window.emit({type:'session.started',session:{model:'gpt-live-1.1'}});
    if(scenario!=='media-first')attach();
   };
  },scenario);
  await page.locator('.shared-voice .voice-origen-button').first().click();
  const cues=()=>page.evaluate(()=>window.sent.filter(e=>e.type==='session.commentary.append'||e.type==='session.instructions.append').map(e=>e.content));
  if(scenario!=='media-first')await page.locator('.voice-audio-recovery').waitFor();
  if(scenario==='media-first'){
   await page.waitForFunction(()=>window.sent.some(e=>e.type==='session.instructions.append'));
   assert.equal((await cues()).filter(text=>text.includes(openingLine)).length,1);
  }else if(onboarding||legacy){
   assert.ok((await cues()).length,`original ${scenario} opening was lost`);
  }else{
   assert.deepEqual(await cues(),[],`greeting sent while browser audio was blocked (${language}/${scenario})`);
   if(scenario==='caller')await page.evaluate(language=>window.emit({type:'session.input_transcript.delta',delta:language==='en'?'I have a question.':'Tengo una pregunta.',start_ms:10,end_ms:400}),language);
   if(scenario==='closed'){
    await page.evaluate(()=>window.dc.onclose());
    await page.waitForFunction(()=>window.connections.at(-1).connectionState==='closed');
    await page.evaluate(()=>document.querySelector('audio')?.dispatchEvent(new Event('playing')));
    assert.deepEqual(await cues(),[]);
   }else{
    await page.evaluate(()=>{window.allowAudio=true;});
    await page.locator('.voice-audio-recovery').click();
    await page.waitForFunction(()=>window.mediaPlays>=2);
    await page.evaluate(()=>{document.querySelector('audio').dispatchEvent(new Event('playing'));});
    if(scenario==='caller')assert.deepEqual(await cues(),[]);
    else{
     assert.equal((await cues()).filter(text=>text.includes(openingLine)).length,1);
     assert.equal(await page.evaluate(()=>document.querySelector('audio').srcObject.getAudioTracks().length),1);
    }
   }
  }
  assert.deepEqual(state.errors,[]);
  console.log('PASS',language,scenario);
 }finally{await page.close();}
}
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.ORIGEN_BROWSER_EXECUTABLE||undefined});
 try{for(const language of ['en','es'])for(const scenario of ['resume','media-first','streamless','caller','closed','legacy','onboarding'])await check(browser,language,scenario);}
 finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
