import {
    active, addAmounts, conflict, find, refuse,
    type Booking, type FundingSource, type Lesson, type Minute, type Quote, type State,
} from '../model.js';
import { makeQuote, packBalance, quoteSources } from './entitlements.js';

/** Largest-remainder split of an integer unit total across the quoted funding sources. */
export function splitAllocation(quote: Quote, units: number): FundingSource[] {
    const sources = quoteSources(quote);
    if (!sources.length || units <= 0) {
        return [];
    }
    const total = addAmounts(sources, source => source.units);
    if (sources.length === 1) {
        return [{...sources[0], units}];
    }
    const exact = sources.map(source => ({source, share: units * source.units / total}));
    const floors = exact.map(value => Math.floor(value.share));
    let remainder = units - addAmounts(floors, value => value);
    const ranked = exact.map((value, index) => ({index, frac: value.share - floors[index]}))
        .sort((a, b) => b.frac - a.frac || a.index - b.index);
    for (const pick of ranked) {
        if (remainder <= 0) {
            break;
        }
        floors[pick.index] += 1;
        remainder -= 1;
    }
    return sources.map((source, index) => ({...source, units: floors[index]}))
        .filter(source => source.units > 0);
}

export function protectionBalance(state: State, id: string, now: Minute, excludeBooking?: string) {
    const protection = find(state.protections, id, 'protection');
    const funded = Object.values(state.bookings).filter(value =>
        quoteSources(value.quote).some(source => source.kind === 'protection' && source.id === id));
    const charges = new Map<string, number>();
    for (const invoice of Object.values(state.invoices)) {
        for (const source of invoice.sources ?? []) {
            if (source.kind === 'protection' && source.id === id) {
                charges.set(invoice.id, (charges.get(invoice.id) ?? 0) + source.units);
            }
        }
    }
    const consumed = addAmounts([...charges.values()], value => value);
    const held = addAmounts(funded.filter(value => value.id !== excludeBooking && active(value, now)
        && !state.invoices[value.id]), value =>
        quoteSources(value.quote).find(source => source.kind === 'protection' && source.id === id)?.units ?? 0);
    return {
        id,
        learner: protection.learner,
        track: protection.track,
        originBooking: protection.originBooking,
        sourcePack: protection.sourcePack,
        initial: protection.units,
        consumed,
        held,
        available: protection.units - consumed - held,
        protectedFrom: protection.protectedFrom,
        protectedUntil: protection.protectedUntil,
        active: now < protection.protectedUntil,
    };
}

function verifyOne(state: State, source: FundingSource, lesson: Lesson, learner: string,
    now: Minute, excludeBooking?: string) {
    if (!Number.isInteger(source.units) || source.units < 1) {
        refuse('funding_units', '每份课时凭据至少承担一个课时单位');
    }
    if (source.kind === 'pack') {
        const pack = find(state.packs, source.id, 'pack');
        if (pack.learner !== learner || pack.track !== lesson.product.track) {
            refuse('pack_ownership', '此课包不属于该学员或板种');
        }
        if (pack.boughtAt > now || pack.until <= now || lesson.end > pack.until) {
            refuse('pack_expiry', '课包有效期须覆盖课程全段');
        }
        const balance = packBalance(state, source.id, now, excludeBooking);
        if (balance.available < source.units) {
            conflict('pack_units', '课包剩余可承诺课时不足');
        }
        return pack;
    }
    const protection = find(state.protections, source.id, 'protection');
    if (protection.learner !== learner || protection.track !== lesson.product.track) {
        refuse('protection_ownership', '此受保护课时不属于该学员或板种');
    }
    if (protection.protectedUntil <= now || lesson.end > protection.protectedUntil) {
        refuse('protection_window', '补办窗口须仍有效并覆盖课程全段');
    }
    const balance = protectionBalance(state, source.id, now, excludeBooking);
    if (balance.available < source.units) {
        conflict('protection_units', '受保护课时剩余可承诺单位不足');
    }
    return protection;
}

export function verifyFunding(state: State, funding: FundingSource[], lesson: Lesson, learner: string,
    need: number, now: Minute, excludeBooking?: string) {
    if (!funding.length) {
        return undefined;
    }
    if (lesson.product.packUnits < 1) {
        refuse('pack_disallowed', '该课型不支持课时扣除');
    }
    const seen = new Set<string>();
    let total = 0;
    for (const source of funding) {
        const key = source.kind + ':' + source.id;
        if (seen.has(key)) {
            refuse('funding_duplicate', '同一份课时凭据不能重复列出');
        }
        seen.add(key);
        verifyOne(state, source, lesson, learner, now, excludeBooking);
        total += source.units;
    }
    if (total !== need) {
        conflict('funding_total', '出资课时合计须正好覆盖本课所需课时');
    }
    return total;
}

function unitPriceOf(state: State, source: FundingSource): number {
    return source.kind === 'pack'
        ? find(state.packs, source.id, 'pack').unitPrice
        : find(state.protections, source.id, 'protection').unitPrice;
}

export function buildQuote(state: State, lesson: Lesson, learner: string,
    packId: string | undefined, funding: FundingSource[] | undefined, now: Minute): Quote {
    const need = lesson.product.packUnits;
    if (!funding || !funding.length) {
        return makeQuote(state, lesson, learner, packId, now);
    }
    verifyFunding(state, funding, lesson, learner, need, now);
    const total = addAmounts(funding, source => unitPriceOf(state, source) * source.units);
    return {
        productVersion: lesson.product.version,
        cashPrice: lesson.product.cashPrice,
        packUnits: need,
        method: 'pack',
        sources: funding.map(value => ({...value})),
        total,
        stageWeights: [...lesson.product.stageWeights],
        lateMinutes: lesson.product.lateMinutes,
        lateBps: lesson.product.lateBps,
        noShowBps: lesson.product.noShowBps,
    };
}

/** Every normal pack and protected entitlement that can cover the lesson, with blocking details. */
export function lessonCoverage(state: State, lesson: Lesson, learnerId: string, now: Minute,
    excludeBooking?: string) {
    const need = lesson.product.packUnits;
    const packs = Object.values(state.packs).filter(pack => pack.learner === learnerId).map(pack => {
        const issues: string[] = [];
        let usable = 0;
        if (pack.track !== lesson.product.track) {
            issues.push('pack_ownership');
        } else {
            const balance = packBalance(state, pack.id, now, excludeBooking);
            if (pack.boughtAt > now || pack.until <= now || lesson.end > pack.until) {
                issues.push('pack_expiry');
            } else if (balance.available <= 0) {
                issues.push('pack_units');
            } else {
                usable = balance.available;
            }
        }
        return {kind: 'pack' as const, id: pack.id, usable, until: pack.until, issues};
    });
    const protections = Object.values(state.protections)
        .filter(item => item.learner === learnerId).map(item => {
            const issues: string[] = [];
            let usable = 0;
            if (item.track !== lesson.product.track) {
                issues.push('protection_ownership');
            } else {
                const balance = protectionBalance(state, item.id, now, excludeBooking);
                if (item.protectedUntil <= now || lesson.end > item.protectedUntil) {
                    issues.push('protection_window');
                } else if (balance.available <= 0) {
                    issues.push('protection_units');
                } else {
                    usable = balance.available;
                }
            }
            return {
                kind: 'protection' as const, id: item.id, usable, until: item.protectedUntil,
                protectedFrom: item.protectedFrom, originBooking: item.originBooking,
                sourcePack: item.sourcePack, issues,
            };
        });
    const all = [...packs, ...protections];
    const usableUnits = addAmounts(all.filter(item => !item.issues.length), item => item.usable);
    return {
        lesson: lesson.id,
        venue: lesson.venue,
        start: lesson.start,
        end: lesson.end,
        requiredUnits: need,
        packFunded: need > 0,
        packs,
        protections,
        canCover: need <= 0 ? true : usableUnits >= need,
    };
}

export function recheckQuoteFunding(state: State, booking: Booking, now: Minute): void {
    const lesson = find(state.lessons, booking.lesson, 'lesson');
    const funding = quoteSources(booking.quote);
    if (funding.length) {
        verifyFunding(state, funding, lesson, booking.learner, booking.quote.packUnits, now, booking.id);
    }
}
