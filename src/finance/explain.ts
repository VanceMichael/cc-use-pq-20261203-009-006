import {
    addAmounts, find, type Booking,type FieldRecord,type Invoice,type Lesson,type State,
} from '../model.js';import { priced } from '../sales/entitlements.js';
import { balanceInvoice } from './billing.js';

interface Proof {
    type:'stage'|'charged_absence'|'withdrawal'|'provider_stop'|'protected_stop';
    recognized:number;
    explanation:string;
    at:number;
    actor?:string;
}

function attendance(lesson:Lesson,field:FieldRecord) {
    const marks=field.marks.map(mark=>({
        ...mark,
        label:lesson.product.stageLabels[mark.stage],
        weight:lesson.product.stageWeights[mark.stage],
        rawRecognition:mark.units*lesson.product.stageWeights[mark.stage],
    }));
    return {
        stages:marks,
        total:Math.floor(addAmounts(marks,m=>m.rawRecognition)/10000),
        outcome:field.resolution,
        checkin:field.checkin,
    };
}

function reasonFor(invoice:Invoice,booking:Booking,lesson:Lesson,state:State,field?:FieldRecord):Proof {
    if (invoice.reason==='withdrawal') {
        const ended=booking.endedAt??invoice.createdAt;
        return {
            type:'withdrawal',
            recognized:lesson.start-ended<=booking.quote.lateMinutes?booking.quote.lateBps:0,
            explanation:booking.disposition??'学员退出',
            at:ended,
        };
    }
    if (invoice.reason==='operator') {
        return {
            type:'provider_stop',recognized:0,explanation:lesson.cancellation??'未开课取消',
            at:lesson.closedAt??invoice.createdAt,
        };
    }
    if (invoice.reason==='protected_stop') {
        const granted=Object.values(state.protections)
            .filter(item=>item.originBooking===booking.id);
        return {
            type:'protected_stop',recognized:0,
            explanation:lesson.cancellation??'教学点停课',
            at:lesson.closedAt??invoice.createdAt,
            actor:granted[0]?.grantedBy,
        };
    }
    if (invoice.reason==='absent') {
        return {
            type:'charged_absence',recognized:booking.quote.noShowBps,
            explanation:field?.resolution?.reason??'教学记录缺少已判缺勤',
            at:field?.resolution?.at??invoice.createdAt,
            actor:field?.resolution?.by,
        };
    }
    return {
        type:'stage',
        recognized:field?attendance(lesson,field).total:0,
        explanation:field?.resolution?.reason??'教学记录缺少出勤结果',
        at:field?.resolution?.at??invoice.createdAt,
        actor:field?.resolution?.by,
    };
}

export function explainCharge(state:State,id:string) {
    const view=balanceInvoice(state,id);
    const invoice=view.invoice;
    const booking=find(state.bookings,invoice.booking,'booking');
    const lesson=find(state.lessons,invoice.lesson,'lesson');
    const field=state.field[booking.id];
    const proof=reasonFor(invoice,booking,lesson,state,field);
    const expected=priced(booking.quote,proof.recognized);
    const issues:string[]=[];
    if (invoice.reason==='teaching'&&!field?.resolution) {
        issues.push('missing_outcome');
    }
    if (invoice.reason==='absent'&&field?.resolution?.kind!=='absent') {
        issues.push('missing_absence');
    }
    if (invoice.recognized!==proof.recognized) {
        issues.push('recognition_changed');
    }
    if (invoice.cash!==expected.cash||invoice.units!==expected.units||invoice.amount!==expected.effective) {
        issues.push('frozen_price_changed');
    }
    if (invoice.learner!==booking.learner||invoice.lesson!==booking.lesson) {
        issues.push('subject_changed');
    }
    return {
        quote:booking.quote,
        enrollment:{booking:booking.id,learner:booking.learner,lesson:booking.lesson,status:booking.status},
        teaching:field?attendance(lesson,field):undefined,
        proof,
        funding:{
            quoted:booking.quote.sources??(booking.quote.pack
                ?[{kind:'pack',id:booking.quote.pack,units:booking.quote.packUnits}]:[]),
            charged:invoice.sources??[],
        },
        cash:view.paid-view.returned,
        remaining:view.remaining,
        issues,
        invoice,
        payments:view.payments.map(payment=>({
            ...payment,
            returned:addAmounts(view.credits.filter(credit=>credit.payment===payment.id),row=>row.amount),
        })),
        credits:view.credits,
    };
}

export function classCharges(state:State,id:string) {
    const lesson=find(state.lessons,id,'lesson');
    const bookings=Object.values(state.bookings).filter(booking=>booking.lesson===id);
    const results=bookings.map(booking=>{
        const invoice=Object.values(state.invoices).find(item=>item.booking===booking.id);
        const detail=invoice?explainCharge(state,invoice.id):undefined;
        const field=state.field[booking.id];
        return {
            booking:booking.id,
            learner:booking.learner,
            enrollment:booking.status,
            outcome:field?.resolution?.kind,
            reason:detail?.proof.type,
            invoiced:detail?.invoice.cash??0,
            units:detail?.invoice.units??0,
            paid:detail?.cash??0,
            remaining:detail?.remaining??0,
            issues:detail?.issues??(lesson.status==='closed'&&booking.status==='enrolled'?['missing_invoice']:[]),
        };
    }).sort((a,b)=>a.booking.localeCompare(b.booking));
    return {
        lesson:id,
        phase:lesson.status,
        rows:results,
        invoiced:addAmounts(results,row=>row.invoiced),
        units:addAmounts(results,row=>row.units),
        outstanding:addAmounts(results,row=>row.remaining),
        flagged:results.filter(row=>row.issues.length).map(row=>row.booking),
    };
}
