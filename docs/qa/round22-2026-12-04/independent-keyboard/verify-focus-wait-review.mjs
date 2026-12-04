import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
const sourceRepo='/workspace/scratch/ea2865d06b29/r22-integrate';
const buildRepo='/workspace/scratch/ea2865d06b29/r22-keyboard-review';
const output='/workspace/scratch/ea2865d06b29/r22-keyboard-output';
const require=createRequire(resolve(buildRepo,'package.json'));
const {chromium}=require('playwright');
const ts=require(resolve(buildRepo,'apps/web/node_modules/typescript'));
const code=readFileSync(resolve(sourceRepo,'infra/scripts/ui-browser-smoke.mjs'),'utf8');
const ast=ts.createSourceFile('ui-browser-smoke.mjs',code,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
const candidates=[];
const walk=node=>{if(ts.isCallExpression(node)&&node.expression.getText(ast)==='page.waitForFunction'&&node.getText(ast).includes('const link = document.querySelector(\'.skip-link\')'))candidates.push(node);ts.forEachChild(node,walk)};
walk(ast);assert.equal(candidates.length,1);
const call=candidates[0];assert.equal(call.arguments.length,3);
const fnSource=call.arguments[0].getText(ast),optionsSource=call.arguments[2].getText(ast);
const predicate=Function(`return (${fnSource})`)(),options=Function(`return (${optionsSource})`)();
assert.deepEqual(options,{polling:'raf',timeout:5000});
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const standalone=resolve(buildRepo,'apps/web/.next/standalone/apps/web');
const reserved=createServer();await new Promise(r=>reserved.listen(0,'127.0.0.1',r));const port=reserved.address().port;await new Promise(r=>reserved.close(r));
const origin=`http://127.0.0.1:${port}`;
const child=spawn(process.execPath,[resolve(standalone,'server.js')],{cwd:standalone,env:{...process.env,NODE_ENV:'production',HOSTNAME:'127.0.0.1',PORT:String(port),WEB_BASE_URL:origin,API_INTERNAL_URL:'http://127.0.0.1:9',OIDC_ISSUER:'http://127.0.0.1:9/realms/owned-keyboard',OIDC_CLIENT_ID:'accesslobby-web',SESSION_SECRET:randomBytes(32).toString('base64url'),NEXT_TELEMETRY_DISABLED:'1',PUBLIC_REGISTRATION_ENABLED:'false'},stdio:['ignore','pipe','pipe']});
child.stdout.resume();child.stderr.resume();
let browser;
try{
 for(let i=0;;i++){assert(i<100&&child.exitCode===null);try{if((await fetch(origin+'/manifest.webmanifest',{signal:AbortSignal.timeout(1000)})).status===200)break}catch{}await new Promise(r=>setTimeout(r,50))}
 browser=await chromium.launch({executablePath:'/workspace/scratch/fdbab9d4eb40/browser-runtime/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 const observations=[];
 for(const negative of [false,true]){
  const context=await browser.newContext({colorScheme:'light',viewport:{width:1366,height:900},serviceWorkers:'block'});
  await context.addInitScript(()=>localStorage.setItem('accesslobby-theme','dark'));
  await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const page=await context.newPage();
  await page.goto(origin+'/',{waitUntil:'networkidle'});
  await page.getByRole('button',{name:'Color theme: dark. Activate to switch theme.',exact:true}).waitFor();
  if(negative)await page.addStyleTag({content:'.skip-link, .skip-link:focus { transform:translateY(-160%) !important; }'});
  const skip=page.getByRole('link',{name:'Skip to main content',exact:true});await skip.focus();
  const started=performance.now();let timedOut=false;
  try{await page.waitForFunction(predicate,undefined,options)}catch(error){assert.equal(error.name,'TimeoutError');timedOut=true}
  const elapsed=performance.now()-started;
  const rect=await skip.evaluate(link=>{const box=link.getBoundingClientRect();return{focused:document.activeElement===link,top:box.top,bottom:box.bottom,width:box.width,height:box.height,visible:box.width>0&&box.height>0&&box.top>=0&&box.left>=0&&box.right<=innerWidth&&box.bottom<=innerHeight}});
  assert(rect.focused);assert.equal(timedOut,negative);assert.equal(rect.visible,!negative);
  if(negative)assert(elapsed>=4500&&elapsed<7500,'Never-visible input must retain the actual bounded5000ms refusal');
  observations.push({case:negative?'owned_never_visible_negative':'actual_compiled_positive',actualProductionPredicateUsed:true,timedOut,elapsedMilliseconds:elapsed,...rect});
  await context.close();
 }
 const version=browser.version();await browser.close();browser=null;child.kill('SIGTERM');await new Promise(r=>child.once('exit',r));
 const result={contract:'accesslobby.round22-independent-focus-wait-review.v1',reviewedSource:'d2e5664f10978fadb48342c5ad3bb054193e9958',reviewedTree:'9c869a5901fdad96b4d9e218703c4a4cd7a65838',runtimeBuildSource:'67dff00fa0988c927989698d1236deef3c38ebb0',runtimeSourceUnchangedByTestCorrection:true,reviewedScriptSha256:digest(Buffer.from(code)),extractedPredicateSha256:digest(Buffer.from(fnSource)),actualWaitOptions:options,browser:version,observations,passed:true,fullUiMatrixRepeated:false,originalCiCauseEstablished:false,localTimingPreconditionOnly:true,physicalDeviceAccepted:false,installedAcceptance:false,productionReady:false,cleanup:{browserClosed:true,ownedServerStopped:child.exitCode!==null||child.signalCode!==null}};
 writeFileSync(resolve(output,'independent-focus-wait-review.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
}finally{if(browser)await browser.close();if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await new Promise(r=>child.once('exit',r))}}
