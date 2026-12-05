import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desk } from './server.js';
import type { Role } from '../model.js';

const home=await mkdtemp(join(tmpdir(),'winter-desk-'));
const day=Date.parse('2026-12-17T01:00:00Z')/60000;
let now=day;
const server=desk(join(home,'desk.sqlite3'),{now:()=>now});
try {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const address=server.address();
    assert.ok(address&&typeof address!=='string');
    const base='http://127.0.0.1:'+address.port;
    let key=0;
    const use=async (path:string,body?:unknown,role:Role='office')=>{
        const response=await fetch(base+path,{
            method:body===undefined?'GET':'POST',
            headers:{
                'x-desk-actor':role==='coach'?'coach-li':role,
                'x-desk-role':role,
                'content-type':'application/json',
                'idempotency-key':'demo-'+ ++key,
            },
            body:body===undefined?undefined:JSON.stringify(body),
        });
        const result=await response.json();
        assert.equal(response.status,200,JSON.stringify(result));
        return result.result;
    };
    await use('/venues',{id:'hillside',name:'山麓练习场',limit:12});
    await use('/coaches',{id:'coach-li',highest:'independent',endorsements:['ski'],
        availability:[{from:day,to:day+600}]});
    await use('/learners',{id:'lin',name:'小林',birth:'1994-07-08'});
    await use('/products',{id:'ski-intro',expected:0,track:'ski',minimumAge:8,minimumLevel:'first',
        stageLabels:['器具认识','基础练习'],stageWeights:[3000,7000],seatMaximum:8,perCoach:4,
        cashPrice:25000,packUnits:10,holdMinutes:20,lateMinutes:30,lateBps:1000,noShowBps:2500});
    const scheduled=await use('/lessons',{id:'lesson',product:'ski-intro',venue:'hillside',
        start:day+60,end:day+120,coaches:['coach-li'],seatCount:4});
    assert.equal(scheduled.status,'open');
    await use('/packs',{id:'winter-a',learner:'lin',track:'ski',boughtAt:day,until:day+2500,
        units:30,unitPrice:2000},'finance');
    await use('/bookings',{id:'seat',lesson:'lesson',learner:'lin',pack:'winter-a'});
    await use('/bookings/seat/confirm',{expected:1});
    const reserved=await use('/packs/winter-a');
    assert.equal(reserved.balance.held,10);
    now=day+60;
    const roster=await use('/lessons/lesson/roster');
    const opened=await use('/field/lessons/lesson/open',{expected:roster.revision},'coach');
    await use('/field/bookings/seat/checkin',{expected:1},'coach');
    now=day+82;
    await use('/field/bookings/seat/stages',{stage:0,expected:2,units:10000,at:now,note:'完成器具认识'},'coach');
    await use('/field/bookings/seat/resolve',{expected:3,kind:'interrupted',reason:'天气变化，后续活动中断'},'coach');
    now=day+120;
    const settled=await use('/field/lessons/lesson/close',{expected:opened.lesson.rosterRevision},'coach');
    assert.equal(settled.invoices[0].units,3);
    const pack=await use('/packs/winter-a');
    assert.equal(pack.balance.available,27);
    assert.equal(pack.balance.held,0);
    const reconcile=await use('/finance/reconcile',undefined,'finance');
    assert.equal(reconcile.ok,true);
    console.log(JSON.stringify({lesson:settled.lesson.id,invoice:settled.invoices[0],pack:pack.balance},null,2));

    // 教学点停课：受保护的已确认学位转入独立补办窗口，再用保护课时接续到恢复课。
    await use('/learners',{id:'wan',name:'小万',birth:'2010-02-11'});
    await use('/learners/wan/consents',{id:'guard',guardian:'g1',from:day,until:day+1800});
    await use('/packs',{id:'winter-w',learner:'wan',track:'ski',boughtAt:day,until:day+2000,
        units:20,unitPrice:2000},'finance');
    await use('/lessons',{id:'blocked',product:'ski-intro',venue:'hillside',
        start:day+300,end:day+360,coaches:['coach-li'],seatCount:4});
    await use('/bookings',{id:'reserved',lesson:'blocked',learner:'wan',pack:'winter-w'});
    await use('/bookings/reserved/confirm',{expected:1});
    const notice=await use('/venues/hillside/suspensions',{
        id:'sus-demo',notice:'NOTICE-1',from:day+300,to:day+360,reason:'缆车检修'});
    assert.equal(notice.suspension.status,'notified');
    const stopped=await use('/lessons/blocked/suspension',{
        suspension:'sus-demo',expected:(await use('/lessons/blocked/roster')).revision});
    assert.deepEqual(stopped.protections,['reserved-protection']);
    const ordinary=await use('/packs/winter-w');
    assert.equal(ordinary.balance.available,10);
    assert.equal(ordinary.balance.protectedReserve,10);
    await use('/lessons',{id:'recovery',product:'ski-intro',venue:'hillside',
        start:day+500,end:day+560,coaches:['coach-li'],seatCount:4});
    const coverage=await use('/lessons/recovery/coverage?learner=wan');
    assert.equal(coverage.canCover,true);
    now=day+400;
    await use('/bookings',{id:'renewed',lesson:'recovery',learner:'wan',
        funding:[{kind:'protection',id:'reserved-protection',units:10}]});
    const renewed=await use('/bookings/renewed/confirm',{expected:1});
    assert.equal(renewed.quote.sources[0].id,'reserved-protection');
    const protectedView=await use('/learners/wan/protections');
    assert.deepEqual([protectedView[0].held,protectedView[0].available],[10,0]);
    console.log(JSON.stringify({suspension:stopped.suspension,protections:stopped.protections,
        ordinaryPack:ordinary.balance,renewedBooking:renewed.id},null,2));
} finally {
    server.closeAllConnections();
    await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    await rm(home,{recursive:true,force:true});
}
