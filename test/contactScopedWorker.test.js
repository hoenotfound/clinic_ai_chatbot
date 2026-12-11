const test = require('node:test');
const assert = require('node:assert/strict');
const {createContactScopedWorker, normalizeContactIds} = require('../src/utils/contactScopedWorker');
function harness(run, options={}) {
  let time=0,id=0;
  const timers=new Map(),calls=[];
  const worker=createContactScopedWorker({
    ...options,
    now:()=>time, setTimeoutImpl(fn,ms){const h=++id;timers.set(h,{fn,at:time+ms});return h;},
    clearTimeoutImpl:h=>timers.delete(h), logger:{error(){}},errorRetryDelayMs:60,
    run:async scope=>{calls.push({time,...scope});return run(scope,time);},
    delayForResult:result=>result.delay,
  });
  function fire(){const [h,t]=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];timers.delete(h);time=t.at;return t.fn();}
  async function advance(ms){const end=time+ms;while([...timers.values()].some(t=>t.at<=end))await fire();time=end;}
  return {worker,calls,advance,fire,setTime:value=>{time=value;}};
}
test('contact events coalesce and cannot erase or postpone another contact due time',async()=>{
 const h=harness(({contactIds})=>({delay:contactIds?null:1000}));
 h.worker.start();await h.advance(0);
 await h.advance(100);h.worker.wakeContact(1);h.worker.wakeContact(2);h.worker.wakeContact(1);
 await h.advance(0);
 assert.deepEqual(h.calls.at(-1),{time:100,contactIds:[1,2]});
 assert.equal(h.worker.state().dueAt,1000);
 await h.advance(900);assert.deepEqual(h.calls.at(-1),{time:1000,contactIds:undefined});h.worker.stop();
});
test('a changed contact can bring a due time forward and same-time events cannot defer the global sweep',async()=>{
 const h=harness(({contactIds})=>({delay:contactIds?100:1000}));
 h.worker.start();await h.advance(0);await h.advance(50);h.worker.wakeContact(1);await h.advance(0);
 assert.equal(h.worker.state().dueAt,150);h.setTime(150);h.worker.wakeContact(2);await h.advance(0);
 assert.equal(h.calls.at(-1).contactIds,undefined);h.worker.stop();
});
test('events and configuration changes arriving during a run are retained',async()=>{
 let release,block=false;
 const h=harness(async()=>{if(block){block=false;await new Promise(r=>release=r);}return {delay:null};});
 h.worker.start();await h.advance(0);block=true;h.worker.wakeContact(1);const pending=h.fire();
 h.worker.wakeContact(2);h.worker.wakeContact(3);release();await pending;await h.advance(0);
 assert.deepEqual(h.calls.at(-1).contactIds,[2,3]);
 block=true;h.worker.wakeContact(4);const pending2=h.fire();h.worker.wake();release();await pending2;await h.advance(0);
 assert.equal(h.calls.at(-1).contactIds,undefined);h.worker.stop();
});
test('missing contact identity and restart require full recovery; failed scoped reads retry globally',async()=>{
 let fail=false;
 const h=harness(()=>{if(fail){fail=false;throw Error('read failed');}return {delay:null};});
 h.worker.start();await h.advance(0);h.worker.wakeContact(undefined);await h.advance(0);
 assert.equal(h.calls.at(-1).contactIds,undefined);
 fail=true;h.worker.wakeContact(8);await h.advance(0);await h.advance(60);
 assert.equal(h.calls.at(-1).contactIds,undefined);
 h.worker.stop();h.worker.start();await h.advance(0);assert.equal(h.calls.at(-1).contactIds,undefined);h.worker.stop();
});
test('contact scopes reject malformed IDs and preserve an explicitly empty scope',()=>{
 assert.deepEqual(normalizeContactIds([1,'1',2]),[1,2]);
 assert.deepEqual(normalizeContactIds([]),[]);
 assert.equal(normalizeContactIds(undefined),undefined);
 for(const invalid of [null,[0],[-1],['x']])assert.throws(()=>normalizeContactIds(invalid));
});

test('bounded batching groups spaced contact events without restarting the first deadline',async()=>{
 const h=harness(({contactIds})=>({delay:contactIds?null:1000}),{contactWakeDelayMs:250});
 h.worker.start();await h.advance(0);await h.advance(100);
 h.worker.wakeContact(1);await h.advance(100);h.worker.wakeContact(2);
 await h.advance(149);assert.equal(h.calls.length,1);
 h.worker.wakeContact(1);await h.advance(1);
 assert.deepEqual(h.calls.at(-1),{time:350,contactIds:[1,2]});
 assert.equal(h.calls.length,2);
 assert.equal(h.worker.state().dueAt,1000);h.worker.stop();
});
test('an earlier real deadline or unknown contact wins over the batch window',async()=>{
 const h=harness(()=>({delay:100}),{contactWakeDelayMs:250});
 h.worker.start();await h.advance(0);await h.advance(50);h.worker.wakeContact(2);
 assert.equal(h.worker.state().dueAt,100);
 await h.advance(50);assert.deepEqual(h.calls.at(-1),{time:100,contactIds:undefined});
 await h.advance(10);h.worker.wakeContact(3);h.worker.wakeContact(undefined);
 await h.advance(0);assert.deepEqual(h.calls.at(-1),{time:110,contactIds:undefined});h.worker.stop();
});
test('batching retains trailing contact events while a read is in flight',async()=>{
 let release,block=false;
 const h=harness(async()=>{if(block){block=false;await new Promise(r=>release=r);}return {delay:null};},
  {contactWakeDelayMs:250});
 h.worker.start();await h.advance(0);block=true;h.worker.wakeContact(1);
 const pending=h.fire();h.setTime(300);h.worker.wakeContact(2);
 h.setTime(400);h.worker.wakeContact(3);release();await pending;
 assert.equal(h.worker.state().dueAt,550);
 await h.advance(150);assert.deepEqual(h.calls.at(-1),{time:550,contactIds:[2,3]});h.worker.stop();
});
test('batched failed reads retain full recovery and malformed identities never become scoped IDs',async()=>{
 let fail=false;
 const h=harness(()=>{if(fail){fail=false;throw Error('read failed');}return {delay:null};},
  {contactWakeDelayMs:250});
 h.worker.start();await h.advance(0);fail=true;h.worker.wakeContact(2);
 await h.advance(250);await h.advance(60);
 assert.deepEqual(h.calls.at(-1),{time:310,contactIds:undefined});
 for(const invalid of [true,[1],2147483648]){
   h.worker.wakeContact(invalid);await h.advance(0);
   assert.equal(h.calls.at(-1).contactIds,undefined);
 }
 h.worker.stop();
});
