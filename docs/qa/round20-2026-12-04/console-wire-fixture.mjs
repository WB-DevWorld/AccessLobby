import assert from 'node:assert/strict';
import https from 'node:https';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { createConnectProxy } from '../../../infra/private-iam/connect-proxy.mjs';
import { browserOperationFailureEvidence } from '../../../infra/private-iam/diagnostics.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.AL_PLAYWRIGHT_MODULE || 'playwright');
if (!process.env.AL_BROWSER_EXECUTABLE) throw new Error('Owned browser executable is required');
const work = await mkdtemp(join(tmpdir(), 'al-owned-console-wire-'));
const host = 'iam.debug-fixture.test', origin = `https://${host}:8443`;
let server, proxy, browser;
const report = { contract: 'accesslobby.round20-connect-browser-diagnostic.v1',
  parentSource: 'b20afa7c47212dd8e99328963b3a560eaeaec79b',
  startedAt: new Date().toISOString(),
  scope: 'owned_loopback_https_chromium_connect_only', passed: false,
  installedIamContacted: false, nativeIamAuthenticated: false, productionQualified: false };
report.inputSha256={};
for(const path of ['infra/private-iam/connect-proxy.mjs','infra/private-iam/diagnostics.mjs','docs/qa/round20-2026-12-04/console-wire-fixture.mjs']){
  report.inputSha256[path]=createHash('sha256').update(await readFile(new URL('../../../'+path,import.meta.url))).digest('hex');
}
const command = (program, args) => execFileSync(program, args, { stdio: 'ignore' });
try {
  command('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','2','-keyout',join(work,'ca.key'),'-out',join(work,'ca.crt'),'-subj','/CN=Owned Console Wire CA']);
  command('openssl', ['req','-newkey','rsa:2048','-nodes','-keyout',join(work,'tls.key'),'-out',join(work,'leaf.csr'),'-subj','/CN='+host]);
  await writeFile(join(work,'leaf.ext'),'subjectAltName=DNS:'+host+'\nextendedKeyUsage=serverAuth\n');
  command('openssl', ['x509','-req','-in',join(work,'leaf.csr'),'-CA',join(work,'ca.crt'),'-CAkey',join(work,'ca.key'),'-CAcreateserial','-out',join(work,'tls.crt'),'-days','2','-extfile',join(work,'leaf.ext')]);
  const home = join(work,'browser-home'), nss=join(home,'.pki/nssdb');
  await mkdir(nss,{recursive:true});
  command('certutil',['-N','--empty-password','-d','sql:'+nss]);
  command('certutil',['-A','-d','sql:'+nss,'-t','C,,','-n','owned-console-wire','-i',join(work,'ca.crt')]);
  server=https.createServer({key:await readFile(join(work,'tls.key')),cert:await readFile(join(work,'tls.crt'))},(_req,res)=>{
    res.writeHead(200,{'content-type':'text/html'});res.end('<html><body>Owned wire diagnostic</body></html>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port;
  proxy=await createConnectProxy({canonicalOrigin:origin,tunnelPort:port});
  browser=await chromium.launch({executablePath:process.env.AL_BROWSER_EXECUTABLE,
    headless:true,args:['--no-sandbox','--disable-dev-shm-usage'],env:{...process.env,HOME:home},
    proxy:{server:'http://127.0.0.1:'+proxy.port}});
  report.browserVersion=browser.version();
  const context=await browser.newContext(), page=await context.newPage();
  const response=await page.goto(origin+'/',{waitUntil:'domcontentloaded',timeout:15000});
  assert.equal(response.status(),200);
  const details=await response.securityDetails();
  assert.equal(details.subjectName,host);assert.equal(details.issuer,'Owned Console Wire CA');assert.match(details.protocol,/^TLS 1\.[23]$/);
  report.trustedTlsDocument=true;
  report.positiveCounters=proxy.diagnostics();
  assert.ok(report.positiveCounters.acceptedTunnels>=1 && report.positiveCounters.upstreamConnected>=1);
  const denied=await context.newPage();
  let deniedError;
  try { await denied.goto('https://other.debug-fixture.test:8443/',{timeout:15000}); }
  catch(error){ deniedError=error; }
  assert.ok(deniedError,'Denied authority unexpectedly completed');
  assert.ok(proxy.diagnostics().authorityRefused>=1);
  report.deniedAuthority=browserOperationFailureEvidence(deniedError);
  assert.ok(report.deniedAuthority.networkCodes.includes('ERR_TUNNEL_CONNECTION_FAILED'));
  await context.close();
  await new Promise(resolve=>setTimeout(resolve,25));
  report.afterClientCloseCounters=proxy.diagnostics();
  assert.ok(report.afterClientCloseCounters.clientTunnelCloses>=1);
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));server=null;
  const fresh=await browser.newContext(), unavailable=await fresh.newPage();
  let upstreamError;
  try { await unavailable.goto(origin+'/',{timeout:15000}); }
  catch(error){ upstreamError=error; }
  assert.ok(upstreamError,'Refused upstream unexpectedly completed');
  assert.ok(proxy.diagnostics().upstreamErrors.ECONNREFUSED>=1);
  report.upstreamRefused=browserOperationFailureEvidence(upstreamError);
  assert.ok(report.upstreamRefused.networkCodes.includes('ERR_TUNNEL_CONNECTION_FAILED'));
  report.finalCounters=proxy.diagnostics();
  report.passed=true;
} catch(error){report.failure=browserOperationFailureEvidence(error);process.exitCode=1;}
finally{
  await browser?.close();await proxy?.close();if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  await rm(work,{recursive:true,force:true});report.ownedResourcesCleaned=true;
  const raw=JSON.stringify(report,null,2)+'\n';
  for(const marker of ['https://','iam.debug-fixture.test','other.debug-fixture.test',work]) assert.equal(raw.includes(marker),false);
  console.log(raw);
}
