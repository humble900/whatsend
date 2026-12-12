import postgres from 'postgres';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const db=postgres(process.env.DATABASE_URL,{prepare:false,max:1,connect_timeout:15});
const rollback=Symbol('rollback');
try{await db.begin(async tx=>{
 const a=randomUUID(),b=randomUUID(),account=randomUUID(),other=randomUUID();
 await tx`insert into tenants(id,name) values(${a},'AI rollback A'),(${b},'AI rollback B')`;
 await tx`insert into whatsapp_instances(id,tenant_id,name,evolution_instance_id,evolution_server_url,status) values(${account},${a},'A',${randomUUID()},'https://example.com','connected'),(${other},${b},'B',${randomUUID()},'https://example.com','connected')`;
 const jid='15555550123@s.whatsapp.net';
 const [settings]=await tx`insert into agent_voice_settings(tenant_id,instance_id) values(${a},${account}) returning ai_enabled,activated_at,allowed_group_jids`;
 assert.equal(settings.ai_enabled,false);assert.equal(settings.activated_at,null);assert.deepEqual(settings.allowed_group_jids,[]);
 await assert.rejects(tx.savepoint(s=>s`insert into agent_voice_settings(tenant_id,instance_id) values(${b},${account})`),e=>e.code==='23503');
 const [job]=await tx`insert into agent_inbox_jobs(tenant_id,instance_id,remote_jid,source_id,context) values(${a},${account},${jid},'source','{}') returning id`;
 const duplicate=await tx`insert into agent_inbox_jobs(tenant_id,instance_id,remote_jid,source_id,context) values(${a},${account},${jid},'source','{}') on conflict do nothing returning id`;
 assert.equal(duplicate.length,0);
 await tx`insert into agent_inbox_jobs(tenant_id,instance_id,remote_jid,source_id,context) values(${a},${account},${jid},'second','{}')`;
 await tx`update agent_inbox_jobs set status='processing' where id=${job.id}`;
 await assert.rejects(tx.savepoint(s=>s`update agent_inbox_jobs set status='processing' where tenant_id=${a} and source_id='second'`),e=>e.code==='23505');
 const taskId=randomUUID();await tx`insert into agent_tasks(id,tenant_id,instance_id,remote_jid,task_type,prompt,trigger_at,source_id) values(${taskId},${a},${account},${jid},'reminder','fixture',now()-interval '1 minute','once')`;
 const claim=()=>tx`update agent_tasks set status='processing' where id=${taskId} and status='pending' and trigger_at<=now() returning id`;
 assert.equal((await claim()).length,1);assert.equal((await claim()).length,0);
 await assert.rejects(tx.savepoint(s=>s`insert into agent_tasks(tenant_id,instance_id,remote_jid,task_type,prompt,trigger_at,source_id) values(${a},${account},${jid},'reminder','duplicate',now(),'once')`),e=>e.code==='23505');
 await tx`insert into agent_conversation_state(tenant_id,instance_id,remote_jid,paused_until) values(${a},${account},${jid},now()+interval '1 day')`;
 assert.equal((await tx`select * from agent_conversation_state where tenant_id=${b} and remote_jid=${jid}`).length,0);
 for(const table of ['agent_voice_settings','agent_tasks','contact_memories','pending_actions','agent_activity_logs','agent_inbox_jobs','agent_conversation_state']){
  const [security]=await tx`select c.relrowsecurity as rls,has_table_privilege('authenticated',${'public.'+table},'select') as browser_read,has_table_privilege('anon',${'public.'+table},'insert') as public_write from pg_class c where c.oid=to_regclass(${'public.'+table})`;
  assert.equal(security.rls,true);assert.equal(security.browser_read,false);assert.equal(security.public_write,false);
 }
 console.log('PASS: explicit activation defaults, cross-tenant FK denial, webhook deduplication, single active conversation, atomic reminder claim, reminder source uniqueness, handover scope, and browser database denial.');
 throw rollback;
});}catch(error){if(error!==rollback){console.error('AI database tests failed:',error.code||error.name,error instanceof assert.AssertionError?error.message:'Inspect connection/schema privately.');process.exitCode=1;}}
finally{await db.end();}
if(!process.exitCode)console.log('All fixtures rolled back. No AI or WhatsApp provider called.');
