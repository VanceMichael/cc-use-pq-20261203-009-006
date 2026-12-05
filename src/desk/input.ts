import type { IncomingHttpHeaders } from 'node:http';
import { DeskError, levels, refuse, type Actor, type Coach, type FundingSource, type Product } from '../model.js';
import type { Slot } from '../program/planner.js';

export type Input=Record<string,unknown>;
const forbidden=new Set(Object.getOwnPropertyNames(Object.prototype));

export function record(value:unknown):Input {
    if (!value || typeof value!=='object' || Array.isArray(value)) {
        refuse('object','请求数据需要一个 JSON 对象');
    }
    return value as Input;
}

export function string(value:unknown,label:string,max=180) {
    if (typeof value!=='string' || !value.trim() || value.length>max) {
        refuse('text',label+'须是非空文字，最长 '+max+' 字符');
    }
    return value.trim();
}

export function id(value:unknown,label='编号') {
    const key=string(value,label,64);
    if (!/^[A-Za-z0-9_-]+$/.test(key) || forbidden.has(key)) {
        refuse('id',label+'只允许字母、数字、下划线和连字符');
    }
    return key;
}

export function whole(value:unknown,label:string,min:number,max:number) {
    if (typeof value!=='number' || !Number.isSafeInteger(value) || value<min || value>max) {
        refuse('integer',label+'数字范围无效');
    }
    return value;
}

export function choice<T extends string>(value:unknown,label:string,options:readonly T[]):T {
    if (!options.includes(value as T)) {
        refuse('choice',label+'不在允许的选项中');
    }
    return value as T;
}

export function array<T>(value:unknown,label:string,parse:(value:unknown)=>T,min=0,max=30) {
    if (!Array.isArray(value) || value.length<min || value.length>max) {
        refuse('array',label+'数量不在允许范围');
    }
    return value.map(parse);
}

export function optional<T>(value:unknown,parse:(value:unknown)=>T):T|undefined {
    return value===undefined?undefined:parse(value);
}

export function time(value:unknown,label='业务时间') {
    return whole(value,label,1,68_400_000);
}

export function moment(params:URLSearchParams,key:string) {
    const supplied=params.get(key);
    if (!supplied || !/^\d+$/.test(supplied)) {
        refuse('query_time','需要有效的分钟时间参数 '+key);
    }
    return time(Number(supplied),key);
}

export function since(params:URLSearchParams,key:string,defaultValue:number,min:number,max:number) {
    const value=params.get(key);
    if (value===null) {
        return defaultValue;
    }
    if (!/^\d+$/.test(value)) {
        refuse('query_number','需要整数查询参数 '+key);
    }
    return whole(Number(value),key,min,max);
}

export function date(value:unknown) {
    const s=string(value,'出生日期',10);
    if (!/^\d{4}-\d\d-\d\d$/.test(s)) {
        refuse('date','需要 YYYY-MM-DD 出生日期');
    }
    const when=new Date(s+'T00:00:00Z');
    if (!Number.isFinite(when.valueOf()) || when.toISOString().slice(0,10)!==s) {
        refuse('date','出生日期不存在');
    }
    return s;
}

export const revision=(value:unknown)=>whole(value,'版本号',1,Number.MAX_SAFE_INTEGER);
export const track=(value:unknown)=>choice(value,'板种',['ski','board']);
export const level=(value:unknown)=>choice(value,'学员等级',levels);
export const cents=(value:unknown)=>whole(value,'金额',0,2_000_000);
export const bps=(value:unknown)=>whole(value,'万分比',0,10000);
export const seats=(value:unknown)=>whole(value,'名额',1,120);
export const ids=(value:unknown)=>array(value,'编号列表',v=>id(v),0,120);

export function funding(value:unknown):FundingSource[] {
    return array(value,'出资凭据',raw=>{
        const row=record(raw);
        return {
            kind:choice(row.kind,'凭据种类',['pack','protection']),
            id:id(row.id,'凭据编号'),
            units:whole(row.units,'承担课时单位',1,100000),
        };
    },1,20);
}

export function actor(headers:IncomingHttpHeaders):Actor {
    if (!headers['x-desk-actor'] || !headers['x-desk-role']) {
        throw new DeskError(401,'actor','须声明操作员工和岗位');
    }
    return {id:id(headers['x-desk-actor'],'员工编号'),role:choice(headers['x-desk-role'],'岗位',['office','coach','finance'])};
}

export function coach(data:Input):Coach {
    return {
        id:id(data.id),
        endorsements:array(data.endorsements,'可教板种',track,1,2),
        highest:level(data.highest),
        availability:array(data.availability,'值班时间',value=>{
            const row=record(value);
            return {from:time(row.from),to:time(row.to)};
        },1,60),
    };
}

export function product(data:Input):Omit<Product,'version'> {
    return {
        id:id(data.id),
        track:track(data.track),
        minimumAge:whole(data.minimumAge,'最低年龄',3,100),
        minimumLevel:level(data.minimumLevel),
        stageLabels:array(data.stageLabels,'阶段名',value=>string(value,'阶段名',36),1,12),
        stageWeights:array(data.stageWeights,'阶段费用权重',value=>whole(value,'阶段费用权重',1,10000),1,12),
        seatMaximum:seats(data.seatMaximum),
        perCoach:seats(data.perCoach),
        cashPrice:whole(data.cashPrice,'课程价格',1,2_000_000),
        packUnits:whole(data.packUnits,'课包单位',0,10000),
        lateMinutes:whole(data.lateMinutes,'临时退出时间',0,7*1440),
        lateBps:bps(data.lateBps),
        noShowBps:bps(data.noShowBps),
        holdMinutes:whole(data.holdMinutes,'预留时限',1,360),
    };
}

export function slot(data:Input):Slot {
    return {
        venue:id(data.venue,'场地'),
        start:time(data.start,'开课时间'),
        end:time(data.end,'结束时间'),
        coaches:array(data.coaches,'教练',value=>id(value),1,12),
        seatCount:seats(data.seatCount),
    };
}

export function totals(raw:unknown) {
    const row=record(raw);
    const keys=['cashBilled','cashReceived','cashReturned','packageUnits','carries'];
    return Object.fromEntries(keys.map(key=>[
        key,whole(row[key],key,key==='carries'?-Number.MAX_SAFE_INTEGER:0,Number.MAX_SAFE_INTEGER),
    ]));
}
