import {
    conflict, expectRevision, find, insert, interval, overlapping, refuse,
    type Actor, type Booking, type Minute, type Protection, type State, type Suspension,
} from '../model.js';
import { issueInvoice } from '../finance/billing.js';
import { quoteSources } from './entitlements.js';
import { protectionBalance } from './funding.js';

type Window = { from: Minute; to: Minute };

/** Union length of possibly overlapping windows; touching or overlapping stretches never double count. */
export function unionMinutes(windows: Window[]): number {
    const ordered = windows.filter(value => value.to > value.from)
        .slice().sort((a, b) => a.from - b.from || a.to - b.to);
    let total = 0;
    let current: Window | undefined;
    for (const window of ordered) {
        if (!current) {
            current = {...window};
            continue;
        }
        if (window.from <= current.to) {
            current.to = Math.max(current.to, window.to);
        } else {
            total += current.to - current.from;
            current = {...window};
        }
    }
    if (current) {
        total += current.to - current.from;
    }
    return total;
}

export function venueSuspensions(state: State, venue: string): Suspension[] {
    return Object.values(state.suspensions).filter(value => value.venue === venue)
        .sort((a, b) => a.from - b.from || a.id.localeCompare(b.id));
}

export function activeVenueSuspensions(state: State, venue: string): Suspension[] {
    return venueSuspensions(state, venue).filter(value => value.status === 'notified');
}

function blockingSuspensions(state: State, venue: string, window: Window): Suspension[] {
    return activeVenueSuspensions(state, venue).filter(value => overlapping(value, window));
}

export function assertVenueOpen(state: State, venue: string, window: Window): void {
    const hits = blockingSuspensions(state, venue, window);
    if (hits.length) {
        conflict('venue_suspended', '教学点在该时段停课 ' + hits.map(value => value.id).join(','));
    }
}

export function deliverSuspensionNotice(state: State, data: Omit<Suspension, 'status' | 'notifiedAt'>,
    now: Minute): { suspension: Suspension; replayed: boolean } {
    find(state.venues, data.venue, 'venue');
    interval(data.from, data.to);
    if (data.from <= now) {
        refuse('suspension_window', '停课通知只能针对尚未开始的时段');
    }
    const byId = state.suspensions[data.id];
    const byNotice = Object.values(state.suspensions).find(value =>
        value.venue === data.venue && value.notice === data.notice);
    if (byId || byNotice) {
        const prior = byId ?? byNotice!;
        const same = prior.id === data.id && prior.venue === data.venue && prior.notice === data.notice
            && prior.from === data.from && prior.to === data.to && prior.reason === data.reason;
        if (!same) {
            conflict('suspension_notice_conflict', '同一停课通知编号送达了不同内容');
        }
        if (prior.status === 'revoked') {
            conflict('suspension_revoked', '该停课通知已被撤销，不能按原通知恢复');
        }
        return {suspension: prior, replayed: true};
    }
    const suspension: Suspension = {...data, status: 'notified', notifiedAt: now};
    insert(state.suspensions, data.id, suspension);
    return {suspension, replayed: false};
}

export function revokeSuspensionNotice(state: State, id: string, reason: string, now: Minute): Suspension {
    const suspension = find(state.suspensions, id, 'suspension');
    if (suspension.status === 'revoked') {
        conflict('suspension_revoked', '该停课通知已经撤销');
    }
    if (suspension.from <= now) {
        conflict('suspension_started', '已经生效的停课决定不能撤销，保留为历史记录');
    }
    suspension.status = 'revoked';
    suspension.revokedAt = now;
    suspension.revokeReason = reason;
    return suspension;
}

/** All still-effective suspension windows touching the lesson's slot at its teaching point. */
function affectingWindows(state: State, venue: string, lessonWindow: Window): Suspension[] {
    return activeVenueSuspensions(state, venue).filter(value => overlapping(value, lessonWindow));
}

function sourceOf(booking: Booking, id: string) {
    return quoteSources(booking.quote).find(source => source.kind === 'pack' && source.id === id);
}

function grantProtection(state: State, bookingId: string, units: number, suspension: Suspension,
    window: Window, actor: Actor, now: Minute): Protection {
    const booking = find(state.bookings, bookingId, 'booking');
    const lesson = find(state.lessons, booking.lesson, 'lesson');
    const packId = booking.quote.pack
        ?? booking.quote.sources?.find(source => source.kind === 'pack')?.id;
    if (!packId) {
        refuse('protection_without_pack', '只有课包课时可形成受保护凭据');
    }
    const pack = find(state.packs, packId, 'pack');
    const others = affectingWindows(state, suspension.venue, window);
    const extension = unionMinutes(others.map(value => ({from: value.from, to: value.to})));
    const id = booking.id + '-protection';
    const protection: Protection = {
        id,
        learner: booking.learner,
        track: pack.track,
        sourcePack: pack.id,
        originBooking: booking.id,
        originLesson: booking.lesson,
        venue: suspension.venue,
        units,
        unitPrice: pack.unitPrice,
        protectedFrom: lesson.start,
        protectedUntil: pack.until + extension,
        grantedAt: now,
        grantedBy: actor.id,
        suspension: suspension.id,
        notice: suspension.notice,
    };
    return insert(state.protections, id, protection);
}

export function stopLessonForSuspension(state: State, lessonId: string, suspensionId: string,
    expected: number, actor: Actor, now: Minute) {
    const lesson = find(state.lessons, lessonId, 'lesson');
    expectRevision(lesson.rosterRevision, expected);
    const suspension = find(state.suspensions, suspensionId, 'suspension');
    if (suspension.status !== 'notified') {
        conflict('suspension_revoked', '停课通知已撤销，不能据此办理停课');
    }
    if (suspension.venue !== lesson.venue) {
        refuse('suspension_venue', '该停课通知不属于本教学点');
    }
    if (!overlapping(suspension, {from: lesson.start, to: lesson.end})) {
        refuse('suspension_mismatch', '停课时段与本节课不重叠');
    }
    if (lesson.status !== 'open' || now >= lesson.start) {
        conflict('lesson_started', '开课后的中断须由现场登记实际授课，不能按未开课停课办理');
    }
    const window = {from: lesson.start, to: lesson.end};
    const enrolled = Object.values(state.bookings).filter(value =>
        value.lesson === lessonId && value.status === 'enrolled');
    const protections: Protection[] = [];
    const invoices = [];
    for (const booking of enrolled) {
        const packInvoice = issueInvoice(state, booking, 'protected_stop', 0, actor, now);
        invoices.push(packInvoice);
        for (const source of quoteSources(booking.quote)) {
            if (source.kind !== 'pack') {
                continue;
            }
            const pack = find(state.packs, source.id, 'pack');
            const booked = sourceOf(booking, pack.id)?.units ?? booking.quote.packUnits;
            protections.push(grantProtection(state, booking.id, booked, suspension, window, actor, now));
        }
        booking.status = 'cancelled';
        booking.disposition = 'suspension:' + suspension.id;
        booking.endedAt = now;
        booking.revision += 1;
    }
    const heldCancelled = Object.values(state.bookings).filter(value =>
        value.lesson === lessonId && value.status === 'held' && value.expiresAt > now);
    for (const booking of heldCancelled) {
        booking.status = 'cancelled';
        booking.disposition = 'suspension:' + suspension.id;
        booking.endedAt = now;
        booking.revision += 1;
    }
    lesson.status = 'cancelled';
    lesson.cancellation = suspension.reason;
    lesson.closedAt = now;
    lesson.rosterRevision += 1;
    return {
        lesson,
        suspension: suspension.id,
        cancelled: [...enrolled.map(value => value.id), ...heldCancelled.map(value => value.id)],
        protections: protections.map(value => value.id),
        invoices,
    };
}

export function learnerProtections(state: State, learner: string, now: Minute) {
    find(state.learners, learner, 'learner');
    return Object.values(state.protections).filter(value => value.learner === learner)
        .map(value => protectionBalance(state, value.id, now))
        .sort((a, b) => b.protectedUntil - a.protectedUntil || a.id.localeCompare(b.id));
}
