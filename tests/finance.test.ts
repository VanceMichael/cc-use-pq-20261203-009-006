import assert from 'node:assert/strict';
import test from 'node:test';
import { classEnd,classStart,day,fixture,slot } from './support.js';

test('账段封存后允许在新账段退款且旧凭据仍按当期原值查阅',async t=>{
    const app=await fixture(t);
    await app.defaults();
    await app.command('/lessons',slot);
    await app.enroll('exit','a');
    app.setTime(classStart-1);
    await app.command('/bookings/exit/withdraw',{expected:2,reason:'个人改期'});
    app.setTime(classStart+2);
    const invoice=await app.query('/invoices/exit','finance');
    assert.equal(invoice.remaining,4000);
    const payment=await app.command('/payments',{
        id:'paid',invoice:'exit',amount:3500,at:classStart+1,
    },{role:'finance',key:'paid-ref'});
    assert.equal(payment.amount,3500);
    const denied=await app.request('/payments',{
        id:'over',invoice:'exit',amount:1000,at:classStart+2,
    },{role:'finance',expected:409});
    assert.equal(denied.code,'amount_due');
    const from=classStart-10;
    const to=classStart+2;
    const preview=await app.query('/periods/preview?from='+from+'&to='+to,'finance');
    assert.equal(preview.cashBilled,4000);
    assert.equal(preview.cashReceived,3500);
    const outdated=await app.request('/periods',{
        id:'first',from,to,expected:{...preview,cashReceived:0},
    },{role:'finance',expected:409});
    assert.equal(outdated.code,'reconcile_preview');
    const archive=await app.command('/periods',{id:'first',from,to,expected:preview},{role:'finance'});
    assert.deepEqual(archive.payments,['paid']);
    app.setTime(classStart+5);
    const blocked=await app.request('/credits',{
        id:'backdate',payment:'paid',amount:400,at:classStart+1,reason:'退款',
    },{role:'finance',expected:409});
    assert.equal(blocked.code,'period_sealed');
    const valid=await app.command('/credits',{
        id:'part',payment:'paid',amount:1200,at:classStart+5,reason:'核对后退回部分',
    },{role:'finance'});
    assert.equal(valid.invoice,'exit');
    const big=await app.request('/credits',{
        id:'over',payment:'paid',amount:2400,at:classStart+5,reason:'退款过量',
    },{role:'finance',expected:409});
    assert.equal(big.code,'refund_excess');
    const changed=await app.query('/invoices/exit','finance');
    assert.deepEqual([changed.returned,changed.paid,changed.remaining],[1200,3500,500]);
    const next=await app.query('/periods/preview?from='+to+'&to='+(classStart+6),'finance');
    assert.deepEqual([next.cashReturned,next.carries],[1200,-1200]);
    const reread=await app.query('/periods/first','finance');
    assert.equal(reread.netCash,3500);
    assert.equal(reread.invoices[0].cash,4000);
    assert.deepEqual(reread.credits,[]);
    assert.equal((await app.query('/finance/reconcile','finance')).ok,true);
});

test('课次有待结交的现场记录时不能封存账段',async t=>{
    const app=await fixture(t);
    await app.defaults();
    await app.command('/lessons',slot);
    await app.enroll('seat','a');
    app.setTime(classStart);
    const started=await app.openClass();
    app.setTime(classEnd+2);
    const from=day;
    const to=classEnd+1;
    const path='/periods/preview?from='+from+'&to='+to;
    const preview=await app.query(path,'finance');
    assert.deepEqual(preview.invoices,[]);
    const blocked=await app.request('/periods',{id:'pending',from,to,expected:preview},{role:'finance',expected:409});
    assert.equal(blocked.code,'field_open');
    await app.resolve('seat',1,'absent');
    await app.command('/field/lessons/one/close',{expected:started.lesson.rosterRevision},{role:'coach'});
    const archived=await app.command('/periods',{id:'prior',from,to,expected:preview},{role:'finance'});
    assert.deepEqual(archived.invoices,[]);
    const next=await app.query('/periods/preview?from='+to+'&to='+(classEnd+3),'finance');
    assert.deepEqual(next.invoices,['seat']);
    assert.equal(next.cashBilled,8000);
});

test('原请求重放跨服务重启保留回执且失败事务不增加版本',async t=>{
    const app=await fixture(t);
    await app.defaults();
    const data={...slot};
    const id='create-one';
    const first=await app.request('/lessons',data,{expected:200,key:id});
    assert.equal(first.replayed,false);
    const failed=await app.request('/bookings',{id:'no',lesson:'one',learner:'foreign'},{expected:404});
    assert.equal(failed.code,'missing_learner');
    const before=await(await app.raw('/health')).json();
    assert.equal(before.version,first.version);
    await app.restart();
    const identical=await app.request('/lessons',{
        venue:data.venue,start:data.start,id:data.id,coaches:data.coaches,end:data.end,
        seatCount:data.seatCount,product:data.product,
    },{expected:200,key:id});
    assert.equal(identical.replayed,true);
    assert.equal(identical.version,first.version);
    assert.deepEqual(identical.result,first.result);
    const conflict=await app.request('/lessons',{...data,seatCount:2},{expected:409,key:id});
    assert.equal(conflict.code,'request_reused');
    const audit=await app.query('/audit?subject=one&limit=1');
    assert.equal(audit.rows.length,1);
    assert.equal(audit.rows[0].operation,'lesson_schedule');
    assert.equal(audit.next,null);
    assert.equal((await(await app.raw('/health')).json()).version,first.version);
});

test('角色越界和不合法 JSON 在开始办理前被拒绝',async t=>{
    const app=await fixture(t);
    const request=await app.raw('/lessons');
    assert.equal(request.status,401);
    assert.equal((await app.request('/venues',{
        id:'x',name:'代管场地',limit:3,
    },{role:'finance',expected:403})).code,'role');
    const headers={'x-desk-actor':'office','x-desk-role':'office','idempotency-key':'unknown'};
    const malformed=await app.raw('/venues',{
        method:'POST',headers:{...headers,'content-type':'application/json'},body:'{',
    });
    assert.equal(malformed.status,400);
    const wrongType=await app.raw('/venues',{
        method:'POST',headers,body:'{}',
    });
    assert.equal(wrongType.status,415);
    const badId=await app.request('/venues',{id:'constructor',name:'无效编号',limit:2},{expected:422});
    assert.equal(badId.code,'id');
    const date=await app.request('/learners',{id:'x',name:'无效日期',birth:'2013-02-29'},{expected:422});
    assert.equal(date.code,'date');
    assert.equal((await(await app.raw('/health')).json()).version,0);
});
