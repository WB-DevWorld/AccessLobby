import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {cpSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';

const [repo,output,phase,source,tree]=process.argv.slice(2);
assert(repo&&output&&['before','after'].includes(phase)&&/^[a-f0-9]{40}$/.test(source)&&/^[a-f0-9]{40}$/.test(tree));
const require=createRequire(resolve(repo,'package.json'));
const {chromium}=require('playwright');
const web=resolve(repo,'apps/web'),standalone=resolve(web,'.next/standalone/apps/web');
cpSync(resolve(web,'public'),resolve(standalone,'public'),{recursive:true});
cpSync(resolve(web,'.next/static'),resolve(standalone,'.next/static'),{recursive:true});
const reserved=createServer();await new Promise(r=>reserved.listen(0,'127.0.0.1',r));
const port=reserved.address().port;await new Promise(r=>reserved.close(r));
const origin=`http://127.0.0.1:${port}`;
const child=spawn(process.execPath,[resolve(standalone,'server.js')],{cwd:standalone,env:{...process.env,
 NODE_ENV:'production',HOSTNAME:'127.0.0.1',PORT:String(port),WEB_BASE_URL:origin,
 API_INTERNAL_URL:'http://127.0.0.1:9',OIDC_ISSUER:'http://127.0.0.1:9/realms/owned-keyboard',
 OIDC_CLIENT_ID:'accesslobby-web',SESSION_SECRET:randomBytes(32).toString('base64url'),
 NEXT_TELEMETRY_DISABLED:'1',PUBLIC_REGISTRATION_ENABLED:'false'},stdio:['ignore','pipe','pipe']});
let serverTail='';for(const stream of [child.stdout,child.stderr])stream.on('data',part=>{serverTail=(serverTail+part.toString()).slice(-4096)});
let browser;const checks=[],css=new Map(),responseReads=[],requests=[];
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
try{
 for(let attempt=0;;attempt++){
  if(attempt>100||child.exitCode!==null)throw Error('owned_production_server_not_ready');
  try{const response=await fetch(origin+'/manifest.webmanifest',{signal:AbortSignal.timeout(1000)});if(response.status===200)break;}catch{}
  await new Promise(r=>setTimeout(r,50));
 }
 browser=await chromium.launch({executablePath:'/workspace/scratch/fdbab9d4eb40/browser-runtime/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 for(const [scheme,choice] of [['light','system'],['dark','system'],['light','dark'],['dark','light']]){
  const context=await browser.newContext({colorScheme:scheme,viewport:{width:1366,height:900},serviceWorkers:'block'});
  await context.addInitScript(value=>localStorage.setItem('accesslobby-theme',value),choice);
  await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const page=await context.newPage();page.setDefaultTimeout(15000);
  page.on('request',request=>requests.push({path:new URL(request.url()).pathname,method:request.method()}));
  page.on('response',response=>{if(new URL(response.url()).pathname.endsWith('.css'))responseReads.push((async()=>{
    const path=new URL(response.url()).pathname,bytes=await response.body();
    assert.equal(response.status(),200);assert.equal(digest(bytes),digest(readFileSync(resolve(web,'.next',path.slice('/_next/'.length)))));
    const name=path.split('/').at(-1);mkdirSync(resolve(output,'served-css'),{recursive:true});
    writeFileSync(resolve(output,'served-css',name),bytes);
    css.set(path,{path,sha256:digest(bytes),bytes:bytes.length});
  })());});
  const response=await page.goto(origin+'/',{waitUntil:'networkidle'});assert.equal(response.status(),200);
  await page.getByRole('button',{name:`Color theme: ${choice}. Activate to switch theme.`,exact:true}).waitFor();
  await page.evaluate(()=>document.fonts.ready);
  await page.keyboard.press('Tab');
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const result=await page.getByRole('link',{name:'Skip to main content',exact:true}).evaluate(link=>{
   const style=getComputedStyle(link),box=link.getBoundingClientRect();
   const luminance=value=>{const c=value.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4});return c[0]*.2126+c[1]*.7152+c[2]*.0722};
   const a=luminance(style.color),b=luminance(style.backgroundColor);
   return{keyboardFocused:document.activeElement===link,visibleInViewport:box.top>=0&&box.left>=0&&box.right<=innerWidth&&box.bottom<=innerHeight,
    color:style.color,backgroundColor:style.backgroundColor,contrastRatio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05),actualTheme:document.documentElement.getAttribute('data-theme')};
  });
  await page.keyboard.press('Enter');
  assert.equal(new URL(page.url()).hash,'#main-content');
  const check={scheme,choice,...result,enterReachedMainFragment:true,pass:result.keyboardFocused&&result.visibleInViewport&&result.contrastRatio>=4.5};checks.push(check);
  assert(result.keyboardFocused&&result.visibleInViewport);
  await Promise.all(responseReads);
  await context.close();
 }
 await Promise.all(responseReads);
 assert(css.size>=1,'The actual production CSS bundle must be served');
 assert(requests.every(request=>request.method==='GET'&&!request.path.startsWith('/auth/')&&!request.path.startsWith('/v1/')),
  'No authentication/API request or mutation may be used by this public presentation check');
 const report={contract:'accesslobby.production-keyboard-contrast.v1',phase,source,tree,
  scope:'actual_default_Next16.4.6_Turbopack_build_standalone_public_home_real_Chromium_Tab_four_themes_owned_loopback',
  browser:browser.version(),node:process.version,defaultNextProductionBuild:true,syntheticIdentityApiUsed:false,realIamUsed:false,
  lockSha256:digest(readFileSync(resolve(repo,'pnpm-lock.yaml'))),buildId:readFileSync(resolve(web,'.next/BUILD_ID'),'utf8').trim(),
  sourceFilesSha256:Object.fromEntries(['apps/web/app/layout.tsx','apps/web/app/style.css','apps/web/app/alignment.css','apps/web/app/refinement.css','apps/web/components/ui.tsx','apps/web/components/public-shell.tsx','infra/scripts/ui-browser-smoke.mjs'].map(path=>[path,digest(readFileSync(resolve(repo,path)))])),
  servedCss:[...css.values()],checks,passed:checks.every(check=>check.pass),physicalDeviceAccepted:false,installedAcceptance:false,productionReady:false,
  cleanup:{browserClosed:false,ownedServerStopped:false}};
 await browser.close();browser=null;report.cleanup.browserClosed=true;
 child.kill('SIGTERM');await new Promise(r=>child.once('exit',r));report.cleanup.ownedServerStopped=child.exitCode!==null||child.signalCode!==null;
 writeFileSync(resolve(output,`production-keyboard-${phase}.json`),JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify({phase,passed:report.passed,browser:report.browser,checks:checks.map(check=>({scheme:check.scheme,choice:check.choice,contrastRatio:check.contrastRatio,pass:check.pass})),cleanup:report.cleanup}));
 if(phase==='after')assert(report.passed);else assert.equal(checks.filter(check=>!check.pass).length,2,'The original dark themes must reproduce the real compiled regression');
}finally{
 if(browser)await browser.close();
 if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await new Promise(r=>child.once('exit',r));}
}
