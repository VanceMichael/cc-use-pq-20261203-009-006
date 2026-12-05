import { active, conflict, expectRevision, find, insert, participants, refuse,
    type Actor,type Booking,type FundingSource,type Minute,type State } from '../model.js';
import { eligibility } from '../program/eligibility.js';
import { overlapsLearner } from '../program/planner.js';
import { buildQuote, recheckQuoteFunding } from './funding.js';
import { issueInvoice } from '../finance/billing.js';

export function flushExpired(state:State,now:Minute,only?:string) {
    const released=[];
    for (const row of Object.values(state.bookings)) {
        if (row.status!=='held' || row.expiresAt>now || (only!==undefined && row.lesson!==only)) {
            continue;
        }
        row.status='expired';
        row.endedAt=now;
        row.disposition='hold_expired';
        row.revision+=1;
        const lesson=find(state.lessons,row.lesson,'lesson');
        lesson.rosterRevision+=1;
        released.push(row.id);
    }
    return released;
}

export function hold(state:State, id:string, lessonId:string, learnerId:string, pack:string|undefined,
    now:Minute, funding?:FundingSource[]) {
    const lesson=find(state.lessons,lessonId,'lesson');
    const learner=find(state.learners,learnerId,'learner');
    if (lesson.status!=='open' || lesson.start<=now) {
        conflict('enrollment_closed','课次已停止受理学位预约');
    }
    if (pack && funding?.length) {
        refuse('funding_shape','传统课包编号与出资凭据只能选择一种方式');
    }
    flushExpired(state,now,lessonId);
    if (participants(state,lessonId,now).length>=lesson.seatCount) {
        conflict('lesson_full','当前可用学位不足');
    }
    if (overlapsLearner(state,learnerId,lesson,now)) {
        conflict('learner_overlap','学员已有全部或局部重叠的课程预约');
    }
    const qualification=eligibility(learner,lesson.product,lesson.start,lesson.end,now);
    const quote=buildQuote(state,lesson,learnerId,pack,funding,now);
    const booking:Booking={
        id,lesson:lessonId,learner:learnerId,status:'held',createdAt:now,
        expiresAt:Math.min(lesson.start,now+lesson.product.holdMinutes),
        eligibility:structuredClone(qualification),quote,revision:1,
    };
    insert(state.bookings,id,booking);
    lesson.rosterRevision+=1;
    return booking;
}

export function confirmBooking(state:State,id:string,expected:number,now:Minute) {
    const booking=find(state.bookings,id,'booking');
    const lesson=find(state.lessons,booking.lesson,'lesson');
    expectRevision(booking.revision,expected);
    if (booking.status!=='held' || booking.expiresAt<=now || lesson.status!=='open' || now>=lesson.start) {
        conflict('hold_inactive','暂留学位已不可确认');
    }
    if (participants(state,lesson.id,now).length>lesson.seatCount) {
        conflict('lesson_full','场地容量不能兑现该预留');
    }
    if (overlapsLearner(state,booking.learner,lesson,now,booking.id)) {
        conflict('learner_overlap','学员还有同一时间的课程');
    }
    const learner=find(state.learners,booking.learner,'learner');
    const updated=eligibility(learner,lesson.product,lesson.start,lesson.end,now);
    recheckQuoteFunding(state,booking,now);
    booking.eligibility=structuredClone(updated);
    booking.status='enrolled';
    booking.confirmedAt=now;
    booking.revision+=1;
    lesson.rosterRevision+=1;
    return booking;
}

export function withdrawBooking(state:State,id:string,expected:number,reason:string, actor:Actor, now:Minute) {
    const booking=find(state.bookings,id,'booking');
    const lesson=find(state.lessons,booking.lesson,'lesson');
    expectRevision(booking.revision,expected);
    if (!active(booking,now) || lesson.status!=='open' || now>=lesson.start) {
        conflict('late_withdrawal','已停办、开课后的离场须由现场登记');
    }
    const bill=booking.status==='enrolled'
        ? issueInvoice(state,booking,'withdrawal',lesson.start-now<=booking.quote.lateMinutes
            ? booking.quote.lateBps : 0,actor,now)
        : undefined;
    booking.status='cancelled';
    booking.disposition=reason;
    booking.endedAt=now;
    booking.revision+=1;
    lesson.rosterRevision+=1;
    return {booking,invoice:bill};
}

export function cancelLesson(state:State,id:string,expected:number,reason:string,actor:Actor,now:Minute) {
    const lesson=find(state.lessons,id,'lesson');
    expectRevision(lesson.rosterRevision,expected);
    if (lesson.status!=='open' || (lesson.start<=now && now<lesson.end)) {
        conflict('cancel_after_start','班次授课期间不能按未开课取消，开课之后须登记实际交付和中断');
    }
    const affected=participants(state,id,now);
    const invoices=[];
    for (const entry of affected) {
        if (entry.status==='enrolled') {
            invoices.push(issueInvoice(state,entry,'operator',0,actor,now));
        }
        entry.status='cancelled';
        entry.disposition=reason;
        entry.endedAt=now;
        entry.revision+=1;
    }
    lesson.status='cancelled';
    lesson.cancellation=reason;
    lesson.closedAt=now;
    lesson.rosterRevision+=1;
    return {lesson,cancelled:affected.map(value=>value.id),invoices};
}
