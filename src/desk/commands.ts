import {
    type Actor,type Minute,type Role,type State,
} from '../model.js';
import { addVenue, closeVenue, putCoach, removeClosure, saveProduct } from '../program/catalog.js';
import { addConsent, recordAssessment, registerLearner, revokeConsent } from '../program/eligibility.js';
import { changeSlot, createLesson, reviseCapacity } from '../program/planner.js';
import { cancelLesson, confirmBooking, flushExpired, hold, withdrawBooking } from '../sales/admission.js';
import { extendPack, sellPack } from '../sales/entitlements.js';
import {
    deliverSuspensionNotice, revokeSuspensionNotice, stopLessonForSuspension,
} from '../sales/protection.js';
import { amendUnbilledMark, closeClass, markCheckin, markStage, openClass, resolveClassVisit } from '../field/delivery.js';
import { collect, refund } from '../finance/billing.js';
import { closePeriod } from '../finance/periods.js';
import * as input from './input.js';

interface Command {
    role:Role;
    name:string;
    path:RegExp;
    process:(s:State,d:input.Input,a:Actor,now:Minute,key:string)=>unknown;
}

export const commands:Command[]=[
    {
        role:'office',name:'venue_register',path:/^\/venues$/,
        process:(state,data)=>addVenue(state,{id:input.id(data.id),name:input.string(data.name,'场地名称'),limit:input.seats(data.limit)}),
    },
    {
        role:'office',name:'venue_closure',path:/^\/venues\/([^/]+)\/closures$/,
        process:(state,data,_actor,now,id)=>closeVenue(state,id,input.time(data.from),input.time(data.to),
            input.string(data.reason,'关闭说明'),now),
    },
    {
        role:'office',name:'venue_reopen',path:/^\/venues\/([^/]+)\/reopen$/,
        process:(state,data,_actor,now,id)=>removeClosure(state,id,input.time(data.from),now),
    },
    {
        role:'office',name:'coach_schedule',path:/^\/coaches$/,
        process:(state,data)=>putCoach(state,input.coach(data)),
    },
    {
        role:'office',name:'product_publish',path:/^\/products$/,
        process:(state,data)=>saveProduct(state,input.whole(data.expected,'已发布版本',0,10000),input.product(data)),
    },
    {
        role:'office',name:'learner_register',path:/^\/learners$/,
        process:(state,data,_actor,now)=>registerLearner(state,input.id(data.id),input.string(data.name,'学员名字'),
            input.date(data.birth),now),
    },
    {
        role:'coach',name:'assessment_record',path:/^\/learners\/([^/]+)\/assessments$/,
        process:(state,data,actor,now,id)=>recordAssessment(state,id,{
            id:input.id(data.id),track:input.track(data.track),level:input.level(data.level),
            at:input.time(data.at),source:input.string(data.source,'评定出处'),
        },actor,now),
    },
    {
        role:'office',name:'consent_grant',path:/^\/learners\/([^/]+)\/consents$/,
        process:(state,data,_actor,now,id)=>addConsent(state,id,{
            id:input.id(data.id),guardian:input.id(data.guardian,'监护人'),
            from:input.time(data.from),until:input.time(data.until),
        },now),
    },
    {
        role:'office',name:'consent_revoke',path:/^\/learners\/([^/]+)\/revoke-consent$/,
        process:(state,data,_actor,now,id)=>revokeConsent(state,id,input.id(data.id),input.id(data.guardian,'监护人'),now),
    },
    {
        role:'office',name:'lesson_schedule',path:/^\/lessons$/,
        process:(state,data,_actor,now)=>createLesson(state,input.id(data.id),input.id(data.product),input.slot(data),now,
            input.optional(data.productVersion,input.revision)),
    },
    {
        role:'office',name:'lesson_reschedule',path:/^\/lessons\/([^/]+)\/schedule$/,
        process:(state,data,_actor,now,id)=>changeSlot(state,id,input.revision(data.expected),input.slot(data),now),
    },
    {
        role:'office',name:'capacity_revise',path:/^\/lessons\/([^/]+)\/capacity$/,
        process:(state,data,_actor,now,id)=>reviseCapacity(state,id,input.revision(data.expected),input.seats(data.seats),
            now,input.ids(data.released??[])),
    },
    {
        role:'finance',name:'pack_sell',path:/^\/packs$/,
        process:(state,data,_actor,now)=>sellPack(state,{
            id:input.id(data.id),learner:input.id(data.learner),track:input.track(data.track),
            boughtAt:input.time(data.boughtAt),until:input.time(data.until),
            units:input.whole(data.units,'可用课时单位',1,100000),unitPrice:input.cents(data.unitPrice),
        },now),
    },
    {
        role:'finance',name:'pack_extend',path:/^\/packs\/([^/]+)\/extend$/,
        process:(state,data,_actor,now,id)=>extendPack(state,id,input.revision(data.expected),input.time(data.until),now),
    },
    {
        role:'office',name:'booking_hold',path:/^\/bookings$/,
        process:(state,data,_actor,now)=>hold(state,input.id(data.id),input.id(data.lesson),input.id(data.learner),
            input.optional(data.pack,v=>input.id(v)),now,
            input.optional(data.funding,v=>input.funding(v))),
    },
    {
        role:'office',name:'booking_confirm',path:/^\/bookings\/([^/]+)\/confirm$/,
        process:(state,data,_actor,now,id)=>confirmBooking(state,id,input.revision(data.expected),now),
    },
    {
        role:'office',name:'booking_expire',path:/^\/maintenance\/expire-holds$/,
        process:(state,data,_actor,now)=>({released:flushExpired(state,now,input.optional(data.lesson,v=>input.id(v)))}),
    },
    {
        role:'office',name:'booking_withdraw',path:/^\/bookings\/([^/]+)\/withdraw$/,
        process:(state,data,actor,now,id)=>withdrawBooking(state,id,input.revision(data.expected),
            input.string(data.reason,'退出原因'),actor,now),
    },
    {
        role:'office',name:'lesson_cancel',path:/^\/lessons\/([^/]+)\/cancel$/,
        process:(state,data,actor,now,id)=>cancelLesson(state,id,input.revision(data.expected),
            input.string(data.reason,'停班原因'),actor,now),
    },
    {
        role:'office',name:'suspension_notice',path:/^\/venues\/([^/]+)\/suspensions$/,
        process:(state,data,_actor,now,venue)=>deliverSuspensionNotice(state,{
            id:input.id(data.id),venue,notice:input.id(data.notice,'停课通知编号'),
            from:input.time(data.from),to:input.time(data.to),
            reason:input.string(data.reason,'停课原因'),
        },now),
    },
    {
        role:'office',name:'suspension_revoke',path:/^\/suspensions\/([^/]+)\/revoke$/,
        process:(state,data,_actor,now,id)=>revokeSuspensionNotice(state,id,
            input.string(data.reason,'撤销原因'),now),
    },
    {
        role:'office',name:'lesson_suspend',path:/^\/lessons\/([^/]+)\/suspension$/,
        process:(state,data,actor,now,id)=>stopLessonForSuspension(state,id,input.id(data.suspension,'停课通知'),
            input.revision(data.expected),actor,now),
    },
    {
        role:'coach',name:'field_open',path:/^\/field\/lessons\/([^/]+)\/open$/,
        process:(state,data,actor,now,id)=>openClass(state,id,input.revision(data.expected),actor,now),
    },
    {
        role:'coach',name:'field_checkin',path:/^\/field\/bookings\/([^/]+)\/checkin$/,
        process:(state,data,actor,now,id)=>markCheckin(state,id,input.revision(data.expected),actor,now),
    },
    {
        role:'coach',name:'field_stage',path:/^\/field\/bookings\/([^/]+)\/stages$/,
        process:(state,data,actor,now,id)=>markStage(state,id,input.revision(data.expected),{
            stage:input.whole(data.stage,'阶段序号',0,11),units:input.bps(data.units),
            at:input.time(data.at),note:input.string(data.note,'现场记录'),
        },actor,now),
    },
    {
        role:'coach',name:'field_correct',path:/^\/field\/bookings\/([^/]+)\/correct-stage$/,
        process:(state,data,actor,now,id)=>amendUnbilledMark(state,id,input.revision(data.expected),
            input.whole(data.stage,'阶段序号',0,11),input.bps(data.units),input.string(data.note,'更正说明'),actor,now),
    },
    {
        role:'coach',name:'field_resolve',path:/^\/field\/bookings\/([^/]+)\/resolve$/,
        process:(state,data,actor,now,id)=>resolveClassVisit(state,id,input.revision(data.expected),
            input.choice(data.kind,'出勤结果',['taught','interrupted','excused','absent']),
            input.string(data.reason,'出勤说明'),actor,now),
    },
    {
        role:'coach',name:'field_close',path:/^\/field\/lessons\/([^/]+)\/close$/,
        process:(state,data,actor,now,id)=>closeClass(state,id,input.revision(data.expected),actor,now),
    },
    {
        role:'finance',name:'payment_collect',path:/^\/payments$/,
        process:(state,data,actor,now)=>collect(state,{
            id:input.id(data.id),invoice:input.id(data.invoice),amount:input.cents(data.amount),at:input.time(data.at),
        },actor,now),
    },
    {
        role:'finance',name:'payment_credit',path:/^\/credits$/,
        process:(state,data,actor,now)=>refund(state,{
            id:input.id(data.id),payment:input.id(data.payment),amount:input.cents(data.amount),at:input.time(data.at),
            reason:input.string(data.reason,'退款原因'),
        },actor,now),
    },
    {
        role:'finance',name:'finance_close',path:/^\/periods$/,
        process:(state,data,actor,now)=>closePeriod(state,input.id(data.id),input.time(data.from),
            input.time(data.to),input.totals(data.expected),actor,now),
    },
];
