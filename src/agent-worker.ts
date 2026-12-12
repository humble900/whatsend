import {pumpAgentInbox} from './lib/agent/inbox-jobs';
import {sweepDueAgentTasks} from './lib/agent/proactive-scheduler';
let remindersBusy=false;
const tick=()=>{void pumpAgentInbox().catch(()=>console.error('AI inbox processing failed'));if(!remindersBusy){remindersBusy=true;void sweepDueAgentTasks().catch(()=>console.error('AI reminder processing failed')).finally(()=>{remindersBusy=false;});}};
const timer=setInterval(tick,2000);tick();
console.log('AI-only worker running. Campaign processing is not started.');
for(const signal of ['SIGINT','SIGTERM'] as const)process.on(signal,()=>{clearInterval(timer);process.exit(0);});
