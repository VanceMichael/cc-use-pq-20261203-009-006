import {
    active, conflict, expectRevision, find, insert, interval, overlapping, participants, refuse, same,
    type Booking, type Lesson, type Minute, type Product, type State,
} from '../model.js';
import { canTeach, chooseProduct } from './catalog.js';
import { assertVenueOpen } from '../sales/protection.js';

export interface Slot {
    venue:string;
    start:Minute;
    end:Minute;
    coaches:string[];
    seatCount:number;
}

function validateSlot(state:State, product:Product, data:Slot, now:Minute, exclude?:string) {
    const window=interval(data.start,data.end);
    if (data.start <= now || data.end - data.start > 8 * 60) {
        refuse('lesson_window','新课次必须在未来且不超过八小时');
    }
    if (same(data.coaches).length !== data.coaches.length) {
        refuse('coach_duplicate','课次教练不能重复');
    }
    const venue=find(state.venues,data.venue,'venue');
    if (venue.closed.some(value => overlapping(value,window))) {
        conflict('venue_closed','该场地在所选时段关闭');
    }
    assertVenueOpen(state,data.venue,window);
    const limit=Math.min(venue.limit,product.seatMaximum,product.perCoach * data.coaches.length);
    if (data.seatCount > limit || data.seatCount < 1) {
        refuse('seat_capacity','名额超过场地、师资或课型允许的人数');
    }
    for (const id of data.coaches) {
        if (!canTeach(find(state.coaches,id,'coach'),product,data.start,data.end)) {
            refuse('coach_not_available','教练无对应课型资格或不能覆盖整段排班 ' + id);
        }
    }
    const clashes=Object.values(state.lessons).filter(value => value.id !== exclude
        && value.status !== 'cancelled' && value.status !== 'closed'
        && overlapping({from:value.start,to:value.end},window));
    const exclusivity=clashes.find(value => value.coaches.some(id => data.coaches.includes(id)));
    if (exclusivity) {
        conflict('coach_double_booked','教练已承担其他班次 ' + exclusivity.id);
    }
    const sameVenue=clashes.filter(value => value.venue === venue.id);
    // Half-open boundaries at the last minute of one class and first minute of another may touch.
    const moments=same([...sameVenue.map(value => Math.max(value.start,data.start)),data.start]);
    for (const at of moments) {
        const seats=sameVenue.filter(value => value.start <= at && at < value.end)
            .reduce((total,value) => total + value.seatCount,0);
        if (seats + data.seatCount > venue.limit) {
            conflict('venue_capacity','该时段的各班次名额合计超过场地上限');
        }
    }
    return limit;
}

export function createLesson(state:State, id:string, productId:string, data:Slot, now:Minute,
    version?:number) {
    const product=chooseProduct(state,productId,version);
    validateSlot(state,product,data,now);
    const lesson:Lesson={id,product,...structuredClone(data),status:'open',rosterRevision:1};
    return insert(state.lessons,id,lesson);
}

export function overlapsLearner(state:State, learner:string, lesson:Lesson, now:Minute, except?:string) {
    for (const entry of Object.values(state.bookings)) {
        if (entry.id === except || entry.learner !== learner || !active(entry,now)) {
            continue;
        }
        const other=find(state.lessons,entry.lesson,'lesson');
        if (other.status === 'cancelled' || other.status === 'closed') {
            continue;
        }
        if (overlapping({from:lesson.start,to:lesson.end},{from:other.start,to:other.end})) {
            return entry.id;
        }
    }
    return undefined;
}

export function reviseCapacity(state:State, id:string, expected:number, count:number,
    now:Minute, released:string[]) {
    const lesson=find(state.lessons,id,'lesson');
    expectRevision(lesson.rosterRevision,expected);
    if (lesson.status !== 'open' || now >= lesson.start) {
        conflict('schedule_locked','临近开课后不能改动预留名额');
    }
    const live=participants(state,id,now);
    const actual=new Map(live.map(value => [value.id,value]));
    const removed=new Set(released);
    if (removed.size !== released.length || removed.size !== Math.max(live.length - count,0)
        || released.some(key => actual.get(key)?.status !== 'held')) {
        conflict('protected_seat','容量下降时只允许明确释放所需数量的暂留名额，已确认学位保持有效');
    }
    validateSlot(state,lesson.product,{...lesson,seatCount:count},now,id);
    for (const key of removed) {
        const booking=actual.get(key)!;
        booking.status='bumped';
        booking.endedAt=now;
        booking.disposition='operator_capacity';
        booking.revision+=1;
    }
    lesson.seatCount=count;
    lesson.rosterRevision+=1;
    return {lesson,released};
}

export function changeSlot(state:State, id:string, expected:number, data:Slot, now:Minute) {
    const lesson=find(state.lessons,id,'lesson');
    expectRevision(lesson.rosterRevision,expected);
    if (lesson.status !== 'open' || lesson.start <= now) {
        conflict('schedule_locked','课次已开始或结束');
    }
    const live=participants(state,id,now);
    if (live.length && (data.start !== lesson.start || data.end !== lesson.end || data.venue !== lesson.venue
        || data.coaches.join(',') !== lesson.coaches.join(','))) {
        conflict('promised_slot','已有学位承诺时应先办理退出或由教务取消该次课程');
    }
    if (live.length > data.seatCount) {
        conflict('protected_seat','已有学位不足以缩班');
    }
    validateSlot(state,lesson.product,data,now,id);
    Object.assign(lesson,structuredClone(data));
    lesson.rosterRevision+=1;
    return lesson;
}

export function roster(state:State, lesson:Lesson, now:Minute) {
    const live=participants(state,lesson.id,now);
    const byState=(status:Booking['status']) => live.filter(value => value.status===status).map(value => ({
        booking:value.id,
        learner:value.learner,
        revision:value.revision,
        expiresAt:value.expiresAt,
    }));
    return {
        lesson:lesson.id,
        revision:lesson.rosterRevision,
        seatCount:lesson.seatCount,
        vacant:Math.max(lesson.seatCount-live.length,0),
        enrolled:byState('enrolled'),
        holding:byState('held'),
    };
}
