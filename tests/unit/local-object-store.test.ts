import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,writeFile,rm,symlink} from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
// @ts-expect-error Node SDK deliberately has no build dependency
import {LocalObjectStore,projectSnapshot} from '../../packages/icloud-object-sdk/index.mjs';
test('object SDK supports bounded ranges, registered roots, fingerprint and symlink protection',async()=>{const root=await mkdtemp(path.join(os.tmpdir(),'reels-sdk-'));try{const f=path.join(root,'a.mp4');await writeFile(f,'abcdefgh');const s=new LocalObjectStore();const meta=await s.register(f);assert.equal((await s.getObject({key:meta.key,start:2,end:4,ifMatch:meta.etag})).body.toString(),'cde');await assert.rejects(s.getObject({key:'bad',start:0,end:1}),/NOT_LOCAL/);await assert.rejects(s.getObject({key:meta.key,start:0,end:99}),/INVALID_RANGE/);await writeFile(f,'changed!');await assert.rejects(s.getObject({key:meta.key,start:0,end:1}),/SOURCE_CHANGED/);await s.register(f);await rm(f);await symlink('/etc/hosts',f);await assert.rejects(s.getObject({key:meta.key,start:0,end:1}),/SOURCE_UNAVAILABLE/);}finally{await rm(root,{recursive:true,force:true});}});
test('owner-private metadata includes unshared progress but never local paths or private notes',async()=>{const root=await mkdtemp(path.join(os.tmpdir(),'reels-projection-'));try{const f=path.join(root,'cover.png');await writeFile(f,'fixture');const {snapshot}=await projectSnapshot({updatedAt:'2026-10-28T00:00:00.000Z',projects:[{id:'example',title:'Example',date:'2026-10-27',stage:'review',nextAction:'Review',publicURL:'',shared:false,localNotes:'secret note',resources:[{path:f,role:'cover',label:'Cover'}]}]});assert.equal(snapshot.contents.length,1);assert.equal(snapshot.assets.length,1);assert.equal(JSON.stringify(snapshot).includes(root),false);assert.equal(JSON.stringify(snapshot).includes('secret note'),false);}finally{await rm(root,{recursive:true,force:true});}});

import {bridgeConnected, publicWorkflowProgress, revisionState, workflowProgressLabel} from '../../packages/briefing/model';

test('mobile sync preserves manual and publication state separately from workflow state', async () => {
 const card = {id:'fixture',title:'Fixture',date:'2026-11-30',stage:'editing',nextAction:'클립 컷 선별',publicURL:'',publications:[{channel:'blog',status:'planned',url:''}]};
 const dashboard = {updatedAt:'2026-11-30T00:00:00.000Z',projects:[card]};
 const base = {channel:'blog', runId:'private-workflow-id',summary:'author private note',link:'/private/path',updatedAt:'2026-11-30T01:00:00.000Z'};
 const project = async (entry: Parameters<typeof publicWorkflowProgress>[0], workflowVersion?: number) => {
  const progress=publicWorkflowProgress(entry);
  const workflows=new Map(progress?[[card.id,{progress,label:workflowProgressLabel(progress)}]]:[]);
  return (await projectSnapshot(dashboard,'Mac',{workflows,workflowVersion})).snapshot;
 };
 const [waiting, ready, absent, legacy] = await Promise.all([
  project({...base,status:'waiting',waitingOn:'input'},2),
  project({...base,status:'ready'},2),
  project({...base,status:'cancelled'},2),
  project({...base,status:'ready'}),
 ]);
 assert.equal(workflowProgressLabel(waiting.contents[0].workflow),'블로그 워크플로: 입력 대기');
 assert.deepEqual(ready.contents[0].workflow,{status:'ready',waitingOn:null,updatedAt:base.updatedAt});
 assert.equal(ready.contents[0].stage,'editing');
 assert.equal(ready.contents[0].nextAction,card.nextAction);
 assert.deepEqual(ready.contents[0].publications, card.publications);
 assert.equal(ready.sourceUpdatedAt,base.updatedAt);
 assert.notEqual(waiting.sourceRevision,ready.sourceRevision);
 assert.equal(absent.contents[0].workflow,undefined);
 assert.equal(legacy.schemaVersion,undefined);
 assert.equal(legacy.contents[0].workflow,undefined);
 assert.match(legacy.contents[0].nextAction,/최종 검수 완료.*클립 컷 선별/);
 assert.doesNotMatch(JSON.stringify(ready),/author private note|private-workflow-id|private\/path/);
});

test('a connected Mac is not proof that the latest revision reached the site', () => {
 const t='2026-11-30T01:00:00.000Z',now=Date.parse(t);
 assert.equal(bridgeConnected(t,now+44999),true);
 assert.equal(bridgeConnected(t,now+45000),false);
 assert.equal(bridgeConnected(t,now-5001),false);
 assert.equal(revisionState('candidate','old',t),'pending');
 assert.equal(revisionState('candidate','candidate',t),'current');
 assert.equal(revisionState('candidate','candidate',null),'unknown');
});
