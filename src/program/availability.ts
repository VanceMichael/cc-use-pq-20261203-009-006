import {
    DeskError, find, interval, levels, overlapping, participants, refuse, same,
    type FundingSource, type Lesson,type Minute,type State,
} from '../model.js';
import { chooseProduct } from './catalog.js';
import { eligibility } from './eligibility.js';
import { overlapsLearner } from './planner.js';
import { verifyPack } from '../sales/entitlements.js';
import { lessonCoverage, verifyFunding } from '../sales/funding.js';

interface Request {
    learner:string;
    from:Minute;
    to:Minute;
    pack?:string;
    sources?:FundingSource[];
    venue?:string;
    product?:string;
}

function issuesFor(state:State,lesson:Lesson,request:Request,now:Minute) {
    const problems:string[]=[];
    const active=participants(state,lesson.id,now);
    const remaining=lesson.seatCount-active.length;
    if (remaining<=0) {
        problems.push('lesson_full');
    }
    const overlap=overlapsLearner(state,request.learner,lesson,now);
    if (overlap) {
        problems.push('learner_overlap');
    }
    const learner=find(state.learners,request.learner,'learner');
    try {
        eligibility(learner,lesson.product,lesson.start,lesson.end,now);
    } catch (error) {
        if (!(error instanceof DeskError)) {
            throw error;
        }
        problems.push(error.code);
    }
    if (request.sources?.length) {
        try {
            verifyFunding(state,request.sources,lesson,request.learner,lesson.product.packUnits,now);
        } catch (error) {
            if (!(error instanceof DeskError)) {
                throw error;
            }
            problems.push(error.code);
        }
    } else if (request.pack) {
        try {
            verifyPack(state,request.pack,lesson,request.learner,lesson.product.packUnits,now);
        } catch (error) {
            if (!(error instanceof DeskError)) {
                throw error;
            }
            problems.push(error.code);
        }
    }
    const coverage=lessonCoverage(state,lesson,request.learner,now);
    return {
        id:lesson.id,
        start:lesson.start,
        end:lesson.end,
        venue:lesson.venue,
        cashPrice:lesson.product.cashPrice,
        packUnits:request.pack||request.sources?.length?lesson.product.packUnits:undefined,
        priceVersion:lesson.product.version,
        seats:Math.max(remaining,0),
        canCover:coverage.canCover,
        problems,
        available:!problems.length,
    };
}

export function enrollmentOptions(state:State,request:Request,now:Minute) {
    interval(request.from,request.to);
    if (request.to-request.from>31*1440) {
        refuse('search_window','请将课次查询限于 31 天以内');
    }
    find(state.learners,request.learner,'learner');
    if (request.pack) {
        find(state.packs,request.pack,'pack');
    }
    if (request.venue) {
        find(state.venues,request.venue,'venue');
    }
    if (request.product) {
        chooseProduct(state,request.product);
    }
    const found=Object.values(state.lessons).filter(row=>row.status==='open' && row.start>now
        && request.from<=row.start && row.end<=request.to
        && (!request.venue||row.venue===request.venue)
        && (!request.product||row.product.id===request.product));
    const options=found.map(row=>issuesFor(state,row,request,now))
        .sort((a,b)=>Number(b.available)-Number(a.available)||a.start-b.start||a.id.localeCompare(b.id));
    return {learner:request.learner,options};
}

type Window={from:Minute;to:Minute};
type Load=Window&{seats:number};

function cut(source:Window[], stops:Window[]):Window[] {
    const result:Window[]=[];
    const ordered=stops.slice().sort((a,b)=>a.from-b.from||a.to-b.to);
    for (const item of source) {
        let begin=item.from;
        for (const stop of ordered) {
            if (stop.to<=begin || stop.from>=item.to) {
                continue;
            }
            if (stop.from>begin) {
                result.push({from:begin,to:stop.from});
            }
            begin=Math.max(begin,stop.to);
        }
        if (begin<item.to) {
            result.push({from:begin,to:item.to});
        }
    }
    return result;
}

function trim(one:Window,two:Window):Window[] {
    const from=Math.max(one.from,two.from);
    const to=Math.min(one.to,two.to);
    return from<to?[{from,to}]:[];
}

function contested(window:Window,load:Load[],limit:number,seats:number):Window[] {
    const moments=same([window.from,window.to,...load.flatMap(entry=>[entry.from,entry.to])]).sort((a,b)=>a-b);
    const blocked:Window[]=[];
    for (let index=0;index<moments.length-1;index+=1) {
        const from=moments[index];
        const to=moments[index+1];
        const used=load.filter(entry=>entry.from<=from && from<entry.to).reduce((sum,row)=>sum+row.seats,0);
        if (used+seats>limit) {
            blocked.push({from,to});
        }
    }
    return blocked;
}

interface PlanningRequest {
    venue:string;
    product:string;
    version?:number;
    from:Minute;
    to:Minute;
    duration:number;
    seats:number;
}

export function availablePlanning(state:State,request:PlanningRequest,now:Minute) {
    const span=interval(request.from,request.to);
    if (span.from<now || span.to-span.from>14*1440 || request.duration>span.to-span.from) {
        refuse('planning_window','排班试算需要在未来的 14 天之内，并能容纳整段课程');
    }
    const product=chooseProduct(state,request.product,request.version);
    const venue=find(state.venues,request.venue,'venue');
    if (request.seats>Math.min(venue.limit,product.seatMaximum,product.perCoach)) {
        refuse('single_coach_plan','此试算仅覆盖一名教练和该教练可承担的名额');
    }
    const existing=Object.values(state.lessons).filter(row=>row.status!=='cancelled' && row.status!=='closed'
        && overlapping({from:row.start,to:row.end},span));
    const venueLoad=existing.filter(row=>row.venue===venue.id).flatMap(row=>
        trim(span,{from:row.start,to:row.end}).map(window=>({...window,seats:row.seatCount})));
    const venueBlocked=[...venue.closed,...contested(span,venueLoad,venue.limit,request.seats)];
    const candidates=Object.values(state.coaches).filter(coach=>coach.endorsements.includes(product.track));
    const qualified=candidates.filter(coach=>levels.indexOf(coach.highest)>=levels.indexOf(product.minimumLevel));
    const slots=qualified.flatMap(coach=>{
        const onDuty=coach.availability.flatMap(window=>trim(span,window));
        const assignments=existing.filter(row=>row.coaches.includes(coach.id))
            .map(row=>({from:row.start,to:row.end}));
        const open=cut(onDuty,[...venueBlocked,...assignments]);
        return open.filter(window=>window.to-window.from>=request.duration).map(window=>({
            coach:coach.id,earliest:window.from,lastStart:window.to-request.duration,endOfWindow:window.to,
        }));
    }).sort((a,b)=>a.earliest-b.earliest||a.coach.localeCompare(b.coach));
    return {venue:venue.id,product:product.id,version:product.version,duration:request.duration,seats:request.seats,slots};
}
