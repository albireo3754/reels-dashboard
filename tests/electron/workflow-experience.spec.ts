import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { startWorkflowServer } from '../../src/middleware/workflow-http/server';
import { workflowRequest } from '../../src/backend/workflow/client';
import { callAgent } from '../../src/middleware/agent/agent-socket';
import { launchApp, makeProfile, closeApp, cleanProfile } from './helpers';

test('a run\'s photo question opens in the input form window and submitting it advances the run',async()=>{
 const profile=await makeProfile();
 const server=await startWorkflowServer({root:path.join(profile,'workflows'),port:0,sdkEnv:{},openForm:id=>callAgent(profile,'reels_open_input_form',{formId:id})});
 let app;
 try {
  await writeFile(path.join(profile,'source.md'),'Synthetic only');
  await writeFile(path.join(profile,'photo.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l4kAAAAASUVORK5CYII=','base64'));
  await writeFile(path.join(profile,'experience-form.json'),JSON.stringify({version:1,title:'직접 경험',introduction:'한 번에 응답',facts:[],questions:[{id:'q',section:'기억',prompt:'무엇이 기억나나요?',images:[{path:'photo.png',caption:'합성 사진'}]}]}));
  let run=await workflowRequest('create',{title:'Synthetic intake',workspace:profile,instructions:'Synthetic',trackedFiles:['source.md'],collectExperience:true},server.url);
  run=await workflowRequest('submit',{runId:run.runId,taskId:run.task.taskId,outcome:'done',summary:'Prepared',evidence:['experience-form.json']},server.url);
  const formId=run.experience.formId;
  app=await launchApp(profile,false,{REELS_WORKFLOW_URL:server.url});await app.firstWindow();
  await expect.poll(async()=>{try{return (await callAgent(profile,'reels_get_app_state',{}))!==null;}catch{return false;}}).toBe(true);
  expect((await workflowRequest('form-open',{formId,surface:'desktop'},server.url)).opened).toBe(true);
  const page=app.windows().find(p=>p.url().includes('form='+formId))!;expect(page).toBeTruthy();
  await expect(page.getByRole('heading',{name:'입력폼·답변·결과',exact:true})).toBeVisible();
  await expect(page.getByAltText('합성 사진')).toBeVisible();
  await page.getByLabel('무엇이 기억나나요?',{exact:true}).fill('기억 원문!!');
  await page.getByRole('button',{name:'한 번에 제출 · 요청 확인'}).click();
  await expect(page.getByRole('region',{name:'제출된 답변'})).toBeVisible();
  await expect.poll(async()=>(await workflowRequest('get',{runId:run.runId},server.url)).stage).toBe('requests');
 }finally{await closeApp(app);await server.close();await cleanProfile(profile);}
});
