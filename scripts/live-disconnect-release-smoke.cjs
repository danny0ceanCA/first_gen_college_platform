// Drive the Home call screen with a real Chrome media track and local provider fixtures.
const assert=require('node:assert/strict');
const {createRequire}=require('node:module');
const browserRequire=process.env.ORIGEN_BROWSER_MODULE_ROOT?createRequire(process.env.ORIGEN_BROWSER_MODULE_ROOT+'/package.json'):require;
const {chromium}=browserRequire('playwright');
const {setup}=require('./student-memory-smoke.cjs');

async function check(browser,language){
 const {page,state}=await setup(browser,{language,configurePage:async p=>{
  await p.route('**/api/review-requests',r=>r.fulfill({json:{enabled:false,available:false,requests:[],nextCursor:null,activity:[]}}));
  await p.route('**/api/profile-voice',r=>r.fulfill({json:r.request().postDataJSON().sdp?
   {sdp:'v=0\r\n',voiceProvider:'live',voiceControl:{protocol:'server-v1',id:'fixture'},voiceSession:{model:'gpt-live-1.1',language},playWelcome:false}:{}}));
 }});
 try{
  await page.evaluate(()=>{
   navigator.mediaDevices.getUserMedia=async()=>{
    const context=new AudioContext();
    const stream=context.createMediaStreamDestination().stream;
    window.capturedTrack=stream.getAudioTracks()[0];window.testAudioContext=context;return stream;
   };
   const OriginalSocket=window.WebSocket;
   window.WebSocket=class{
    constructor(url,...args){
     if(new URL(url).pathname!=='/api/voice-control')return new OriginalSocket(url,...args);
     this.readyState=0;window.control=this;queueMicrotask(()=>{this.readyState=1;this.onopen();});
    }
    send(text){
     const packet=JSON.parse(text);
     if(packet.type==='authenticate')queueMicrotask(()=>this.onmessage({data:JSON.stringify({type:'ready'})}));
     if(packet.type==='close')throw new DOMException('Could not send on closing socket','InvalidStateError');
    }
    close(){this.readyState=3;}
   };
  });
  await page.locator('.shared-voice .voice-origen-button').first().click();
  await page.waitForFunction(()=>window.connections.at(-1)?.connectionState==='connected'&&window.control?.readyState===1);
  assert.equal(await page.evaluate(()=>window.capturedTrack.readyState),'live');
  await page.evaluate(()=>{
   window.dc.send=()=>{throw new DOMException('RTC send queue full','OperationError');};
   // The control path must close both transports and notify the Home screen.
   window.control.onmessage({data:'{'});
  });
  await page.waitForFunction(()=>window.capturedTrack.readyState==='ended'&&window.connections.at(-1).connectionState==='closed');
  assert.deepEqual(await page.evaluate(()=>({socket:window.control.readyState,data:window.dc.readyState,
   playbackCleared:!document.querySelector('audio')?.srcObject})),{socket:3,data:'closed',playbackCleared:true});
  await page.locator('.shared-voice .voice-origen-button').first().waitFor({state:'visible'});
  assert.deepEqual(state.errors,[]);console.log('PASS',language,'failed close signaling released microphone, playback and both transports');
 }finally{await page.close();}
}
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.ORIGEN_BROWSER_EXECUTABLE||undefined});
 try{for(const language of ['en','es'])await check(browser,language);}finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
