import assert from 'node:assert/strict';
import test from 'node:test';
import { classEnd,classStart,fixture,slot,template } from './support.js';

test('实际授课只扣已教课时，关闭名册一并发行账单并释放剩余权益',async t=>{
    const app=await fixture(t);
    await app.defaults();
    await app.command('/lessons',slot);
    await app.sell('pack','a',60);
    await app.enroll('partial','a','one','pack');
    await app.enroll('missing','b');
    await app.command('/products',{...template,expected:1,stageWeights:[4000,5500,500],noShowBps:6000});
    app.setTime(classStart);
    const opened=await app.openClass();
    const wrong=await app.request('/field/bookings/partial/checkin',{expected:1},
        {role:'coach',actor:'song',expected:422});
    assert.equal(wrong.code,'coach_assignment');
    await app.command('/field/bookings/partial/checkin',{expected:1},{role:'coach'});
    app.setTime(classStart+5);
    await app.stage('partial',2,0,10000);
    app.setTime(classStart+20);
    await app.stage('partial',3,1,5000);
    const early=await app.request('/field/bookings/missing/resolve',{
        expected:1,kind:'absent',reason:'签到记录缺席',
    },{role:'coach',expected:409});
    assert.equal(early.code,'absence_not_proven');
    const couldFinish=await app.request('/field/bookings/partial/resolve',{
        expected:4,kind:'taught',reason:'写错结果',
    },{role:'coach',expected:409});
    assert.equal(couldFinish.code,'incomplete_teaching');
    const amended=await app.command('/field/bookings/partial/correct-stage',{
        expected:4,stage:1,units:4000,note:'复核完成量',
    },{role:'coach'});
    assert.equal(amended.previous.units,5000);
    assert.equal(amended.record.marks.at(-1).units,4000);
    const state=await app.query('/lessons/one/brief');
    assert.deepEqual(state.unresolved.find((row:{booking:string})=>row.booking==='partial'),{
        booking:'partial',checkedIn:true,lastStage:1,completedBps:4500,
    });
    await app.resolve('partial',5,'interrupted');
    app.setTime(classEnd);
    const blocked=await app.request('/field/lessons/one/close',{expected:opened.lesson.rosterRevision},{role:'coach',expected:409});
    assert.equal(blocked.code,'roster_unresolved');
    assert.equal((await app.request('/invoices/partial',undefined,{role:'finance',expected:404})).code,'missing_invoice');
    await app.resolve('missing',1,'absent');
    const result=await app.command('/field/lessons/one/close',{expected:opened.lesson.rosterRevision},{role:'coach'});
    assert.equal(result.lesson.status,'closed');
    assert.equal(result.invoices[0].units,9);
    assert.equal(result.invoices[0].cash,0);
    assert.equal(result.invoices[0].amount,7200);
    assert.equal(result.invoices[1].cash,8000);
    const pack=await app.query('/packs/pack');
    assert.deepEqual([pack.balance.held,pack.balance.consumed,pack.balance.available],[0,9,51]);
    const statement=await app.query('/lessons/one/charges','finance');
    assert.equal(statement.invoiced,8000);
    assert.equal(statement.units,9);
    assert.deepEqual(statement.flagged,[]);
});

test('报名后监护撤权不能沿用旧权限签到，仍可登记无授课并归还课时',async t=>{
    const app=await fixture(t);
    await app.defaults([]);
    await app.command('/learners',{id:'minor',name:'未成年学员',birth:'2014-03-14'});
    await app.command('/learners/minor/consents',{
        id:'initial',guardian:'q',from:classStart-60,until:classEnd,
    });
    await app.command('/lessons',slot);
    await app.sell('pack','minor');
    const booking=await app.enroll('minor-seat','minor','one','pack');
    assert.equal(booking.eligibility.consent.id,'initial');
    app.setTime(classStart-1);
    await app.command('/learners/minor/revoke-consent',{id:'initial',guardian:'q'});
    const before=await app.query('/lessons/one/brief');
    assert.equal(before.before.pending[0].next,'renew_consent');
    app.setTime(classStart);
    const opened=await app.openClass();
    const impossible=await app.request('/field/bookings/minor-seat/checkin',{expected:1},{role:'coach',expected:422});
    assert.equal(impossible.code,'guardian_required');
    const excuse=await app.resolve('minor-seat',1,'excused');
    assert.equal(excuse.resolution.kind,'excused');
    app.setTime(classEnd);
    const closed=await app.command('/field/lessons/one/close',{expected:opened.lesson.rosterRevision},{role:'coach'});
    assert.equal(closed.invoices[0].units,0);
    assert.equal((await app.query('/packs/pack')).balance.available,40);
    const history=await app.query('/bookings/minor-seat');
    assert.equal(history.booking.eligibility.consent.revokedAt,undefined);
    assert.equal(history.visit.checkin,undefined);
});

test('阶段登记拒绝倒序、先记后签以及部分完成后继续登记',async t=>{
    const app=await fixture(t);
    await app.defaults();
    await app.command('/lessons',slot);
    await app.enroll('p','a');
    app.setTime(classStart);
    await app.openClass();
    const wrong=await app.request('/field/bookings/p/stages',{
        expected:1,stage:0,units:10000,note:'未签到',at:classStart,
    },{role:'coach',expected:409});
    assert.equal(wrong.code,'stage_window');
    await app.command('/field/bookings/p/checkin',{expected:1},{role:'coach'});
    app.setTime(classStart+10);
    const leap=await app.request('/field/bookings/p/stages',{
        expected:2,stage:1,units:10000,note:'跳过第一个',at:classStart+10,
    },{role:'coach',expected:409});
    assert.equal(leap.code,'stage_sequence');
    await app.stage('p',2,0,2500);
    app.setTime(classStart+20);
    const cannot=await app.request('/field/bookings/p/stages',{
        expected:3,stage:1,units:10000,note:'前一段不完整',at:classStart+20,
    },{role:'coach',expected:409});
    assert.equal(cannot.code,'stage_sequence');
    const visit=(await app.query('/bookings/p')).visit;
    assert.equal(visit.revision,3);
    assert.equal(visit.marks.length,1);
});
