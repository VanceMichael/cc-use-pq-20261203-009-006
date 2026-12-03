import assert from 'node:assert/strict';
import test from 'node:test';
import { classEnd,classStart,day,fixture,slot } from './support.js';

test('两个独立数据库连接竞争最后一席只有一份预留生效',async t=>{
    const app=await fixture(t);
    await app.defaults();
    await app.command('/lessons',{...slot,seatCount:1});
    const other=await app.fork();
    const results=await Promise.all([
        app.request('/bookings',{id:'ha',lesson:'one',learner:'a'},{key:'hold-a'}),
        app.request('/bookings',{id:'hb',lesson:'one',learner:'b'},{key:'hold-b'},other.url),
    ]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    const winner=results.find(r=>r.status===200);
    const loser=results.find(r=>r.status===409);
    assert.equal(loser.code,'lesson_full');
    const roster=await app.query('/lessons/one/roster');
    assert.equal(roster.holding.length,1);
    assert.equal(roster.holding[0].booking,winner.result.id);
    assert.equal(roster.vacant,0);
    const confirmed=await app.command('/bookings/'+winner.result.id+'/confirm',{expected:1});
    assert.equal(confirmed.status,'enrolled');
    assert.equal((await app.query('/lessons/one/roster')).enrolled.length,1);
});

test('预留到期后名额和课包权利同时可用，陈旧确认不能复活',async t=>{
    const app=await fixture(t);
    await app.defaults();
    await app.command('/lessons',{...slot,seatCount:1});
    await app.sell('p','a',20);
    const first=await app.command('/bookings',{id:'expired',lesson:'one',learner:'a',pack:'p'});
    assert.equal(first.expiresAt,day+20);
    const held=await app.query('/packs/p');
    assert.equal(held.balance.held,20);
    assert.equal(held.balance.available,0);
    app.setTime(first.expiresAt);
    const stale=await app.request('/bookings/expired/confirm',{expected:1},{expected:409});
    assert.equal(stale.code,'hold_inactive');
    const options=await app.query('/lessons/options?learner=a&pack=p&from='+day+'&to='+classEnd);
    assert.equal(options.options[0].available,true);
    const replacement=await app.command('/bookings',{id:'second',lesson:'one',learner:'a',pack:'p'});
    assert.equal(replacement.status,'held');
    assert.equal((await app.query('/bookings/expired')).booking.status,'expired');
    const now=await app.query('/packs/p');
    assert.equal(now.balance.held,20);
    assert.equal(now.balance.consumed,0);
    assert.equal((await app.query('/lessons/one/roster')).holding[0].booking,'second');
});

test('容量只能释放指定预留，保持已确认承诺和课包余额',async t=>{
    const app=await fixture(t);
    await app.defaults();
    await app.command('/lessons',{...slot,seatCount:3});
    await app.sell('pack-a','a',30);
    await app.sell('pack-b','b',30);
    await app.enroll('enrolled','a','one','pack-a');
    await app.command('/bookings',{id:'waiting',lesson:'one',learner:'b',pack:'pack-b'});
    await app.command('/bookings',{id:'other',lesson:'one',learner:'c'});
    const before=await app.query('/lessons/one/roster');
    assert.equal(before.vacant,0);
    const denied=await app.request('/lessons/one/capacity',{expected:before.revision,seats:2,released:['enrolled']},{expected:409});
    assert.equal(denied.code,'protected_seat');
    const after=await app.command('/lessons/one/capacity',{expected:before.revision,seats:2,released:['waiting']});
    assert.equal(after.lesson.seatCount,2);
    assert.deepEqual(after.released,['waiting']);
    assert.equal((await app.query('/bookings/waiting')).booking.status,'bumped');
    assert.equal((await app.query('/packs/pack-b')).balance.available,30);
    assert.equal((await app.query('/packs/pack-a')).balance.held,20);
    const roster=await app.query('/lessons/one/roster');
    assert.deepEqual(roster.enrolled.map((r:{booking:string})=>r.booking),['enrolled']);
    assert.deepEqual(roster.holding.map((r:{booking:string})=>r.booking),['other']);
});

test('课包校验不接受别人的权益或过期跨课，学员不能占重叠课程',async t=>{
    const app=await fixture(t);
    await app.defaults();
    await app.command('/lessons',slot);
    await app.command('/lessons',{...slot,id:'second',venue:'south',coaches:['song'],start:classStart+25});
    await app.sell('short','a',30,classEnd-1);
    await app.sell('full','a',30,classEnd);
    const stolen=await app.request('/bookings',{id:'b-test',lesson:'one',learner:'b',pack:'full'},{expected:422});
    assert.equal(stolen.code,'pack_ownership');
    const partial=await app.request('/bookings',{id:'a-test',lesson:'one',learner:'a',pack:'short'},{expected:422});
    assert.equal(partial.code,'pack_expiry');
    await app.enroll('first','a','one','full');
    const overlap=await app.request('/bookings',{id:'again',lesson:'second',learner:'a'},{expected:409});
    assert.equal(overlap.code,'learner_overlap');
    const itinerary=await app.query('/learners/a/itinerary');
    assert.equal(itinerary.calendar.length,1);
    assert.equal(itinerary.calendar[0].status,'enrolled');
    assert.equal(itinerary.packs.find((row:{id:string})=>row.id==='full').available,10);
});

test('临时退出按冻结比例扣课时，运营停班不消费其他课包',async t=>{
    const app=await fixture(t);
    await app.defaults();
    await app.command('/lessons',slot);
    await app.sell('pack-a','a',30);
    await app.sell('pack-b','b',30);
    await app.enroll('late','a','one','pack-a');
    await app.enroll('no-class','b','one','pack-b');
    app.setTime(classStart-30);
    const withdrawn=await app.command('/bookings/late/withdraw',{expected:2,reason:'旅客临时改期'});
    assert.equal(withdrawn.invoice.recognized,2000);
    assert.equal(withdrawn.invoice.units,4);
    assert.equal(withdrawn.invoice.cash,0);
    const roster=await app.query('/lessons/one/roster');
    const cancelled=await app.command('/lessons/one/cancel',{expected:roster.revision,reason:'场地暂停营业'});
    assert.equal(cancelled.lesson.status,'cancelled');
    assert.deepEqual(cancelled.cancelled,['no-class']);
    assert.equal(cancelled.invoices[0].units,0);
    assert.equal((await app.query('/packs/pack-a')).balance.available,26);
    assert.equal((await app.query('/packs/pack-b')).balance.available,30);
    const explanation=await app.query('/invoices/late/explain','finance');
    assert.equal(explanation.proof.type,'withdrawal');
    assert.deepEqual(explanation.issues,[]);
});
