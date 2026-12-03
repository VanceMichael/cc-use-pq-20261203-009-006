import assert from 'node:assert/strict';
import test from 'node:test';
import { classEnd,classStart,day,fixture,slot,template } from './support.js';

test('同场地容量按重叠时点判断，教练不得重复排班',async t=>{
    const app=await fixture(t);
    await app.defaults();
    await app.command('/lessons',{...slot,seatCount:6});
    const overlap=await app.request('/lessons',{
        ...slot,id:'two',venue:'south',start:classStart+25,
    },{expected:409});
    assert.equal(overlap.code,'coach_double_booked');
    const venueCapacity=await app.request('/lessons',{
        ...slot,id:'two',coaches:['song'],seatCount:4,start:classStart+15,
    },{expected:409});
    assert.equal(venueCapacity.code,'venue_capacity');
    const boundary=await app.command('/lessons',{
        ...slot,id:'two',start:classEnd,end:classEnd+50,seatCount:6,
    });
    assert.equal(boundary.start,classEnd);
    assert.equal(boundary.product.version,1);
    const blocked=await app.request('/venues/north/closures',{
        from:classStart,to:classEnd,reason:'场地维护',
    },{expected:409});
    assert.equal(blocked.code,'scheduled_lessons');
    const after=await app.command('/venues/north/closures',{
        from:classEnd+50,to:classEnd+80,reason:'例行维护',
    });
    assert.equal(after.closed.length,1);
    assert.equal(after.closed[0].from,classEnd+50);
    const roster=await app.query('/venues/north/board?from='+classStart+'&to='+(classEnd+80));
    assert.deepEqual(roster.courses.map((row:{brief:{lesson:string}})=>row.brief.lesson),['one','two']);
    assert.deepEqual(roster.blockedWindows,after.closed);
});

test('排班试算同时避开教练占用、关闭区间与场地满额',async t=>{
    const app=await fixture(t);
    await app.defaults();
    await app.command('/lessons',{...slot,seatCount:6});
    await app.command('/lessons',{...slot,id:'south',venue:'south',coaches:['song'],
        start:classStart+15,end:classEnd-15});
    await app.command('/venues/north/closures',{from:classEnd,to:classEnd+20,reason:'换场'});
    const options=await app.query('/lessons/planning?venue=north&product=ski&from='+(classStart-30)
        +'&to='+(classEnd+60)+'&duration=30&seats=4');
    assert.ok(options.slots.some((r:{coach:string;earliest:number;lastStart:number})=>
        r.coach==='lin'&&r.earliest===classStart-30&&r.lastStart===classStart-30));
    assert.ok(options.slots.some((r:{coach:string;earliest:number;endOfWindow:number})=>
        r.coach==='song'&&r.earliest===classEnd+20&&r.endOfWindow===classEnd+60));
    assert.ok(options.slots.every((r:{lastStart:number;earliest:number;endOfWindow:number})=>
        r.earliest<=r.lastStart&&r.lastStart+30===r.endOfWindow));
    assert.equal(options.slots.filter((r:{earliest:number})=>r.earliest>=classStart&&r.earliest<classEnd+20).length,0);
    const rejected=await app.request('/lessons/planning?venue=north&product=ski&from='+classStart+
        '&to='+classEnd+'&duration=30&seats=7',undefined,{expected:422});
    assert.equal(rejected.code,'single_coach_plan');
});

test('更换教练值班须保留已有班次覆盖，课型发布不覆盖旧班次',async t=>{
    const app=await fixture(t);
    await app.defaults();
    await app.command('/lessons',slot);
    const failed=await app.request('/coaches',{id:'lin',endorsements:['ski'],highest:'independent',
        availability:[{from:day,to:classEnd-1}]},{expected:409});
    assert.equal(failed.code,'assigned_shift');
    const update=await app.command('/products',{...template,expected:1,cashPrice:24000,stageWeights:[1000,2000,7000]});
    assert.equal(update.version,2);
    const old=await app.enroll('old','a');
    assert.equal(old.quote.cashPrice,20000);
    assert.deepEqual(old.quote.stageWeights,[2500,5000,2500]);
    const next=await app.command('/lessons',{...slot,id:'next',start:classEnd,end:classEnd+70});
    assert.equal(next.product.cashPrice,24000);
    assert.equal(next.product.version,2);
    const explicit=await app.command('/lessons',{...slot,id:'explicit',venue:'south',coaches:['song'],productVersion:1});
    assert.equal(explicit.product.version,1);
    assert.equal((await app.request('/products',{...template,expected:1},{expected:409})).code,'product_revision');
});

test('未成年授权必须跨整段，水平只能用正确板种的当时记录',async t=>{
    const app=await fixture(t);
    await app.defaults([]);
    await app.command('/products',{...template,id:'advanced',minimumLevel:'turns',expected:0});
    await app.command('/learners',{id:'junior',name:'小郑',birth:'2011-12-19'});
    await app.command('/lessons',{...slot,product:'advanced'});
    const hold={id:'visit',learner:'junior',lesson:'one'};
    assert.equal((await app.request('/bookings',hold,{expected:422})).code,'required_level');
    const board={id:'a1',track:'board',level:'independent',at:day,source:'单板课程'};
    await app.command('/learners/junior/assessments',board,{role:'coach'});
    assert.equal((await app.request('/bookings',hold,{expected:422})).code,'required_level');
    const ski={id:'a2',track:'ski',level:'turns',at:day,source:'双板核对'};
    const denied=await app.request('/learners/junior/assessments',ski,{role:'coach',actor:'guo',expected:422});
    assert.equal(denied.code,'assessment_authority');
    await app.command('/learners/junior/assessments',ski,{role:'coach'});
    await app.command('/learners/junior/consents',{
        id:'short',guardian:'parent',from:classStart-10,until:classEnd-1,
    });
    assert.equal((await app.request('/bookings',hold,{expected:422})).code,'guardian_required');
    await app.command('/learners/junior/consents',{
        id:'valid',guardian:'parent',from:classStart,until:classEnd,
    });
    const saved=await app.command('/bookings',hold);
    assert.equal(saved.eligibility.assessment.id,'a2');
    assert.equal(saved.eligibility.consent.id,'valid');
    assert.equal(saved.eligibility.age,14);
    assert.equal((await app.query('/learners/junior')).consents.length,2);
});
