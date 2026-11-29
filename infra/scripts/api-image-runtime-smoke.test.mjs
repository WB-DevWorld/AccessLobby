import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ciProfile, validateInventory, validateCliRefusal, closedExitCode } from './api-image-runtime-smoke.mjs';

const dependencies = {jose:'6.2.12',pg:'8.16.3'};
const inventory = () => ({nodeVersion:'v24.22.3',applicationVersion:'0.1.0',names:['jose','pg'],direct:dependencies,
  sourcePresent:false,testsPresent:false,compilerConfigPresent:false,migrationPresent:true,privateCliPresent:true});

test('production inventory needs exact runtime/direct versions and complete compiled operator tools', () => {
  validateInventory(inventory(),dependencies,'0.1.0');
  for (const change of [x=>x.nodeVersion='v24.22.2',x=>x.direct={jose:'0',pg:'8.16.3'},
    x=>x.sourcePresent=true,x=>x.testsPresent=true,x=>x.compilerConfigPresent=true,
    x=>x.migrationPresent=false,x=>x.privateCliPresent=false]) {
    const value=inventory();change(value);assert.throws(()=>validateInventory(value,dependencies,'0.1.0'));
  }
});
test('development binaries are refused even when hoisted in the virtual store', () => {
  for(const name of ['esbuild','@esbuild/linux-x64','tsx','typescript','next','playwright','playwright-core','@playwright/test']) {
    const value=inventory();value.names.push(name);assert.throws(()=>validateInventory(value,dependencies,'0.1.0'));
  }
});
test('only the exact named CLI refusal can pass; arbitrary exit1 is not packaging proof', () => {
  const name='provision-app', expected='Usage: provision-app <application-uuid> --plan | --activate-first-party <review-reference>\n';
  validateCliRefusal(name,{code:1,stdout:'',stderr:expected});
  for(const value of [{code:0,stdout:'',stderr:''},{code:null,stdout:'',stderr:''},{code:137,stdout:'',stderr:''},{code:1,stdout:'',stderr:'Error [ERR_MODULE_NOT_FOUND]: module missing'},
    {code:1,stdout:'',stderr:'SyntaxError: unexpected token'},{code:1,stdout:'Cannot find module',stderr:''},
    {code:1,stdout:'',stderr:'TypeError: arbitrary failure\n'},{code:1,stdout:'',stderr:'unrelated failure\n'},
    {code:1,stdout:'unexpected',stderr:expected},{code:1,stdout:'',stderr:expected+'extra output\n'}]) assert.throws(()=>validateCliRefusal(name,value));
  assert.throws(()=>validateCliRefusal('suspend-app',{code:1,stdout:'',stderr:expected}));
  assert.throws(()=>validateCliRefusal('toString',{code:1,stdout:'',stderr:expected}));
});
test('temporary storage must be outside the candidate in both directions; siblings pass', () => {
  const base=mkdtempSync(join(tmpdir(),'api-image-profile-'));
  try {
    const candidate=join(base,'candidate'),sibling=join(base,'temporary'),child=join(candidate,'nested');
    for(const path of [candidate,sibling,child])mkdirSync(path,{recursive:true});
    const env={CI:'true',GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',RUNNER_OS:'Linux',GITHUB_WORKSPACE:candidate,GITHUB_SHA:'a'.repeat(40),TEST_DATABASE_URL:'postgres://fixture@127.0.0.1/owned',RUNNER_TEMP:sibling};
    assert.equal(ciProfile(env,candidate).temporary,sibling);
    for(const path of [candidate,base,child])assert.throws(()=>ciProfile({...env,RUNNER_TEMP:path},candidate));
  } finally {rmSync(base,{recursive:true,force:true});}
});
test('child output inherited by a later writer is drained before result validation', {timeout:5000}, async () => {
  const source="require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>process.stdout.write(\"owned-tail\"),40)'],{stdio:['ignore',1,2]});process.exit(0);";
  const child=spawn(process.execPath,['-e',source],{stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',chunk=>output+=chunk);child.stderr.resume();
  assert.equal(await closedExitCode(child),0);assert.equal(output,'owned-tail');
});
test('the actual entry point refuses outside hosted CI before image/database operations', () => {
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('./api-image-runtime-smoke.mjs',import.meta.url))],{env:{PATH:process.env.PATH},encoding:'utf8'});
  assert.equal(result.status,1);assert.deepEqual(JSON.parse(result.stdout),{contract:'accesslobby.api-image-runtime.v1',passed:false,failure:'preflight'});
  assert.throws(()=>ciProfile({CI:'true',GITHUB_ACTIONS:'true'},'/owned/not-configured'));
});
