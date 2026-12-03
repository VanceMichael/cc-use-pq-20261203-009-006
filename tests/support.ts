import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp,rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { desk } from '../src/desk/server.js';
import type { Role } from '../src/model.js';

export const day=Date.parse('2026-12-17T01:00:00Z')/60000;
export const classStart=day+90;
export const classEnd=day+150;
export const template={
    id:'ski',track:'ski',minimumAge:9,minimumLevel:'first',
    stageLabels:['入门','练习','复盘'],stageWeights:[2500,5000,2500],
    seatMaximum:12,perCoach:6,cashPrice:20000,packUnits:20,lateMinutes:30,
    lateBps:2000,noShowBps:4000,holdMinutes:20,
};
export const slot={
    id:'one',product:'ski',venue:'north',start:classStart,end:classEnd,coaches:['lin'],seatCount:4,
};

type Options={role?:Role; actor?:string; key?:string; expected?:number};

export async function fixture(t:TestContext) {
    let now=day;
    const root=await mkdtemp(join(tmpdir(),'lesson-tests-'));
    const db=join(root,'desk.sqlite3');
    const servers=new Set<Server>();
    let serial=0;
    async function open() {
        const server=desk(db,{now:()=>now});
        servers.add(server);
        server.listen(0,'127.0.0.1');
        await once(server,'listening');
        const address=server.address();
        assert.ok(address&&typeof address!=='string');
        return {server,url:'http://127.0.0.1:'+address.port};
    }
    async function stop(server:Server) {
        if (server.listening) {
            server.closeAllConnections();
            await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
        }
        servers.delete(server);
    }
    let active=await open();
    const select=()=>active.url;
    const request=async (path:string,data?:unknown,options:Options={},url=select())=>{
        const role=options.role??'office';
        const response=await fetch(url+path,{
            method:data===undefined?'GET':'POST',
            headers:{
                'x-desk-actor':options.actor??(role==='coach'?'lin':role),
                'x-desk-role':role,
                'idempotency-key':options.key??('k-'+ ++serial),
                'content-type':'application/json',
            },
            body:data===undefined?undefined:JSON.stringify(data),
        });
        const result=await response.json();
        if (options.expected!==undefined) {
            assert.equal(response.status,options.expected,JSON.stringify(result));
        }
        return {status:response.status,...result};
    };
    const command=async (path:string,data:unknown,options:Options={})=>
        (await request(path,data,{expected:200,...options})).result;
    const query=async (path:string,role:Role='office')=>
        (await request(path,undefined,{expected:200,role})).result;
    t.after(async ()=>{
        await Promise.all([...servers].map(stop));
        await rm(root,{recursive:true,force:true});
    });
    return {
        db,
        setTime(value:number) { now=value; },
        async restart() {
            await stop(active.server);
            active=await open();
        },
        fork:open,
        request,command,query,
        raw:(path:string,opts?:RequestInit)=>fetch(select()+path,opts),
        async defaults(people=['a','b','c']) {
            await command('/venues',{id:'north',name:'北区',limit:9});
            await command('/venues',{id:'south',name:'南区',limit:6});
            for (const id of ['lin','song','guo']) {
                await command('/coaches',{id,highest:id==='guo'?'foundation':'independent',
                    endorsements:id==='lin'?['ski','board']:['ski'],
                    availability:[{from:day,to:day+600}]});
            }
            await command('/products',{...template,expected:0});
            for (const id of people) {
                await command('/learners',{id,name:'成员'+id,birth:'1992-09-05'});
            }
        },
        async sell(id='pack',learner='a',units=40,until=day+3000) {
            return command('/packs',{id,learner,units,until,boughtAt:day,track:'ski',unitPrice:800},{role:'finance'});
        },
        async enroll(id:string,learner:string,lesson='one',pack?:string) {
            await command('/bookings',{id,learner,lesson,pack});
            return command('/bookings/'+id+'/confirm',{expected:1});
        },
        async openClass(id='one') {
            const roster=await query('/lessons/'+id+'/roster');
            return command('/field/lessons/'+id+'/open',{expected:roster.revision},{role:'coach'});
        },
        async stage(id:string,expected:number,stage:number,units:number,note='现场完成') {
            return command('/field/bookings/'+id+'/stages',{expected,stage,units,note,at:now},{role:'coach'});
        },
        async resolve(id:string,expected:number,kind:string) {
            return command('/field/bookings/'+id+'/resolve',{expected,kind,reason:'已核对现场事实'},{role:'coach'});
        },
    };
}
