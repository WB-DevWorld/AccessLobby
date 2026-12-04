import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const req=createRequire(resolve(root,'package.json'));
const {chromium}=req('playwright');
const tsx=createRequire(req.resolve('tsx/package.json',{paths:[resolve(root,'apps/web')]}));
const {build}=tsx('esbuild');
const source=`import React from 'react';import{createRoot}from'react-dom/client';import{SkipLink}from${JSON.stringify(resolve(root,'apps/web/components/ui.tsx'))};createRoot(document.getElementById('app')).render(<><SkipLink/><header>Owned keyboard fixture</header><main id="main-content"><h1>Owned content</h1><button type="button">Continue</button></main></>);`;
const compiled=await build({stdin:{contents:source,resolveDir:resolve(root,'apps/web'),loader:'tsx'},bundle:true,platform:'browser',jsx:'automatic',tsconfig:resolve(root,'apps/web/tsconfig.json'),define:{'process.env.NODE_ENV':'"production"'},write:false});
const cssFiles=['style.css','alignment.css','refinement.css'];
const css=cssFiles.map(p=>readFileSync(resolve(root,'apps/web/app',p),'utf8')).join('\n');
const server=createServer((req,res)=>{if(req.url==='/bundle.js'){res.setHeader('Content-Type','text/javascript');return res.end(compiled.outputFiles[0].contents);}const theme=new URL(req.url,'http://owned.test').searchParams.get('theme');res.setHeader('Content-Type','text/html');res.end(`<!doctype html><html lang="en"${['dark','light'].includes(theme)?` data-theme="${theme}"`:''}><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><div id="app"></div><script>window.process={env:{NODE_ENV:'production'}};</script><script defer src="/bundle.js"></script></body></html>`);});
server.listen(0,'127.0.0.1');await once(server,'listening');
if(!process.env.AL_BROWSER_EXECUTABLE)throw new Error('Owned Chromium executable required');
const browser=await chromium.launch({executablePath:process.env.AL_BROWSER_EXECUTABLE,args:['--no-sandbox','--disable-dev-shm-usage']});
const checks=[];
try{
 const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);page.on('pageerror',error=>console.error('Owned fixture error:',error.message));
 for(const [scheme,theme]of[['light',null],['dark',null],['light','dark'],['dark','light']]){
  await page.emulateMedia({colorScheme:scheme});await page.goto(`http://127.0.0.1:${server.address().port}/`+(theme?'?theme='+theme:''));await page.locator('.skip-link').waitFor({state:'attached'});await page.keyboard.press('Tab');
  const observation=await page.locator('.skip-link').evaluate(link=>{
   const style=getComputedStyle(link),box=link.getBoundingClientRect();
   const lum=value=>{const c=value.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});return c[0]*.2126+c[1]*.7152+c[2]*.0722;};
   const a=lum(style.color),b=lum(style.backgroundColor);
   return{keyboardFocused:document.activeElement===link,visibleInViewport:box.top>=0&&box.left>=0&&box.right<=innerWidth&&box.bottom<=innerHeight,color:style.color,backgroundColor:style.backgroundColor,contrastRatio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
  });
  checks.push({scheme,theme:theme??'system',...observation,pass:observation.keyboardFocused&&observation.visibleInViewport&&observation.contrastRatio>=4.5});
 }
 const result={contract:'accesslobby.focused-skip-link-browser.v1',browser:browser.version(),scope:'actual_SkipLink_component_and_all_three_actual_CSS_layers_owned_loopback_not_full_Next_or_installed_device',componentSha256:createHash('sha256').update(readFileSync(resolve(root,'apps/web/components/ui.tsx'))).digest('hex'),cssSha256:Object.fromEntries(cssFiles.map(p=>[p,createHash('sha256').update(readFileSync(resolve(root,'apps/web/app',p))).digest('hex')])),checks,passed:checks.every(c=>c.pass),physicalDeviceAccepted:false,productionReady:false};
 const output=process.argv[2];if(output)writeFileSync(output,JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));assert(result.passed,'Keyboard-focused skip link must remain readable in light, dark and explicit themes');
}finally{await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
