import { authorize, find, interval, type Actor,type Minute,type Role,type State } from '../model.js';
import { profile } from '../program/eligibility.js';
import { availablePlanning, enrollmentOptions } from '../program/availability.js';
import { roster } from '../program/planner.js';
import { packBalance } from '../sales/entitlements.js';
import { learnerProtections, venueSuspensions } from '../sales/protection.js';
import { lessonCoverage } from '../sales/funding.js';
import { atVenue, brief, learnerItinerary } from '../field/gate.js';
import { aging, balanceInvoice } from '../finance/billing.js';
import { previewPeriod, receiptBook } from '../finance/periods.js';
import { classCharges, explainCharge } from '../finance/explain.js';
import { reconcile } from '../finance/reconcile.js';
import type { Journal } from '../storage/journal.js';
import * as input from './input.js';

interface Query {
    roles:Role[];
    path:RegExp;
    view:(s:State,p:URLSearchParams,now:Minute,id:string,j:Journal,a:Actor)=>unknown;
}

export const queries:Query[]=[
    {
        roles:['office','coach','finance'],path:/^\/products$/,
        view:s=>Object.values(s.products).map(rows=>rows.at(-1)),
    },
    {
        roles:['office','coach'],path:/^\/products\/([^/]+)$/,
        view:(s,_p,_n,id)=>find(s.products,id,'product'),
    },
    {
        roles:['office','coach'],path:/^\/lessons$/,
        view:(s,p)=> {
            const venue=input.optional(p.get('venue')??undefined,v=>input.id(v,'场地'));
            return Object.values(s.lessons).filter(row=>!venue||row.venue===venue)
                .sort((a,b)=>a.start-b.start||a.id.localeCompare(b.id));
        },
    },
    {
        roles:['office'],path:/^\/lessons\/options$/,
        view:(s,p,n)=>enrollmentOptions(s,{
            learner:input.id(p.get('learner'),'学员'),
            from:input.moment(p,'from'),
            to:input.moment(p,'to'),
            venue:input.optional(p.get('venue')??undefined,v=>input.id(v)),
            pack:input.optional(p.get('pack')??undefined,v=>input.id(v)),
            sources:input.optional(p.getAll('source').length||undefined,()=>p.getAll('source').map(raw=>{
                const [kind,id,units]=String(raw).split(':');
                return {kind:input.choice(kind,'凭据种类',['pack','protection']),
                    id:input.id(id,'凭据编号'),
                    units:input.whole(Number(units),'承担课时单位',1,100000)};
            })),
            product:input.optional(p.get('product')??undefined,v=>input.id(v)),
        },n),
    },
    {
        roles:['office'],path:/^\/lessons\/planning$/,
        view:(s,p,n)=>availablePlanning(s,{
            venue:input.id(p.get('venue'),'场地'),
            product:input.id(p.get('product'),'课型'),
            version:input.since(p,'version',0,1,10000)||undefined,
            from:input.moment(p,'from'),
            to:input.moment(p,'to'),
            duration:input.since(p,'duration',90,1,480),
            seats:input.since(p,'seats',1,1,120),
        },n),
    },
    {
        roles:['office','coach'],path:/^\/lessons\/([^/]+)\/roster$/,
        view:(s,_p,n,id,_j,a)=>{
            const lesson=find(s.lessons,id,'lesson');
            if (a.role==='coach'&&!lesson.coaches.includes(a.id)) {
                authorize(a,'office');
            }
            return roster(s,lesson,n);
        },
    },
    {
        roles:['office','coach'],path:/^\/lessons\/([^/]+)\/brief$/,
        view:(s,_p,n,id,_j,a)=>{
            const lesson=find(s.lessons,id,'lesson');
            if (a.role==='coach'&&!lesson.coaches.includes(a.id)) {
                authorize(a,'office');
            }
            return brief(s,lesson,n);
        },
    },
    {
        roles:['office'],path:/^\/venues\/([^/]+)\/board$/,
        view:(s,p,n,id)=>{
            const {from,to}=interval(input.moment(p,'from'),input.moment(p,'to'));
            return atVenue(s,id,from,to,n);
        },
    },
    {
        roles:['office'],path:/^\/learners\/([^/]+)$/,
        view:(s,_p,_n,id)=>profile(s,id),
    },
    {
        roles:['office'],path:/^\/learners\/([^/]+)\/itinerary$/,
        view:(s,_p,n,id)=>learnerItinerary(s,id,n),
    },
    {
        roles:['office','finance'],path:/^\/packs\/([^/]+)$/,
        view:(s,_p,n,id)=>({pack:find(s.packs,id,'pack'),balance:packBalance(s,id,n)}),
    },
    {
        roles:['office','finance'],path:/^\/bookings\/([^/]+)$/,
        view:(s,_p,n,id)=>{
            const booking=find(s.bookings,id,'booking');
            return {
                booking,
                remainingHold:booking.status==='held'?Math.max(0,booking.expiresAt-n):0,
                visit:s.field[id],
                invoice:s.invoices[id],
            };
        },
    },
    {
        roles:['finance'],path:/^\/invoices\/([^/]+)$/,
        view:(s,_p,_n,id)=>balanceInvoice(s,id),
    },
    {
        roles:['finance'],path:/^\/invoices\/([^/]+)\/explain$/,
        view:(s,_p,_n,id)=>explainCharge(s,id),
    },
    {
        roles:['finance'],path:/^\/lessons\/([^/]+)\/charges$/,
        view:(s,_p,_n,id)=>classCharges(s,id),
    },
    {
        roles:['finance'],path:/^\/finance\/aging$/,
        view:(s,p,n)=>aging(s,n,input.optional(p.get('learner')??undefined,v=>input.id(v))),
    },
    {
        roles:['finance'],path:/^\/finance\/reconcile$/,
        view:s=>reconcile(s),
    },
    {
        roles:['finance'],path:/^\/periods\/preview$/,
        view:(s,p)=>previewPeriod(s,input.moment(p,'from'),input.moment(p,'to')),
    },
    {
        roles:['finance'],path:/^\/periods\/([^/]+)$/,
        view:(s,_p,_n,id)=>receiptBook(s,id),
    },
    {
        roles:['office'],path:/^\/venues\/([^/]+)\/suspensions$/,
        view:(s,_p,_n,id)=>{
            find(s.venues,id,'venue');
            return venueSuspensions(s,id);
        },
    },
    {
        roles:['office'],path:/^\/learners\/([^/]+)\/protections$/,
        view:(s,_p,n,id)=>learnerProtections(s,id,n),
    },
    {
        roles:['office'],path:/^\/lessons\/([^/]+)\/coverage$/,
        view:(s,p,n,id)=>{
            const lesson=find(s.lessons,id,'lesson');
            const learner=input.id(p.get('learner'),'学员');
            find(s.learners,learner,'learner');
            return lessonCoverage(s,lesson,learner,n);
        },
    },
    {
        roles:['office','finance'],path:/^\/audit$/,
        view:(_s,p,_n,_id,j)=>j.audit(input.since(p,'after',0,0,Number.MAX_SAFE_INTEGER),
            input.since(p,'limit',30,1,100),input.optional(p.get('subject')??undefined,v=>input.id(v))),
    },
];
