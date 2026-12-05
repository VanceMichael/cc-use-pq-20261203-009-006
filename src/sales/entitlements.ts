import {
    active, addAmounts, conflict, find, insert, refuse, rounded,
    type FundingSource, type Lesson, type Minute, type Pack, type Quote, type State,
} from '../model.js';

export function sellPack(state:State,value:Omit<Pack,'revision'>, now:Minute) {
    find(state.learners,value.learner,'learner');
    if (value.boughtAt > now || value.until <= now || value.boughtAt >= value.until) {
        refuse('pack_window','可售课包的有效期必须覆盖当前办理并在未来结束');
    }
    return insert(state.packs,value.id,{...value,revision:1});
}

export function quoteSources(quote: Quote): FundingSource[] {
    if (quote.sources && quote.sources.length) {
        return quote.sources.map(value => ({...value}));
    }
    return quote.pack ? [{kind: 'pack', id: quote.pack, units: quote.packUnits}] : [];
}

/** All units actually charged against a funding ledger entry, split by booking invoice sources. */
export function invoiceUnits(state: State): Map<string, number> {
    const totals = new Map<string, number>();
    const key = (kind: FundingSource['kind'], id: string) => kind + ':' + id;
    for (const invoice of Object.values(state.invoices)) {
        const sources = invoice.sources ?? (invoice.units > 0 && state.bookings[invoice.booking]?.quote.pack
            ? [{kind: 'pack' as const, id: state.bookings[invoice.booking].quote.pack!, units: invoice.units}]
            : []);
        for (const source of sources) {
            totals.set(key(source.kind, source.id), (totals.get(key(source.kind, source.id)) ?? 0) + source.units);
        }
    }
    return totals;
}

export function packBalance(state:State,id:string,now:Minute,excludeBooking?:string) {
    const pack=find(state.packs,id,'pack');
    const funded=Object.values(state.bookings).filter(value =>
        value.quote.pack===id || quoteSources(value.quote).some(source => source.kind==='pack' && source.id===id));
    const charges=invoiceUnits(state);
    const consumed=charges.get('pack:'+id) ?? 0;
    const held=addAmounts(funded.filter(value => value.id!==excludeBooking && active(value,now)
        && !state.invoices[value.id]), value =>
        quoteSources(value.quote).find(source => source.kind==='pack' && source.id===id)?.units ?? 0);
    // Units already moved into protected entitlements no longer belong to the ordinary balance.
    const protectedReserve=Object.values(state.protections)
        .filter(protection => protection.sourcePack===id)
        .reduce((total,protection) => {
            const spent=addAmounts(Object.values(state.invoices),invoice =>
                addAmounts(invoice.sources ?? [],source =>
                    source.kind==='protection' && source.id===protection.id ? source.units : 0));
            return total + protection.units - spent;
        },0);
    return {id,initial:pack.units,consumed,held,protectedReserve,
        available:pack.units-consumed-held-protectedReserve,until:pack.until};
}

export function extendPack(state:State,id:string,expected:number,until:Minute,now:Minute) {
    const pack=find(state.packs,id,'pack');
    if (expected!==pack.revision) {
        conflict('pack_revision','课包已变更');
    }
    if (pack.until <= now || until <= pack.until) {
        refuse('extension_window','只能为仍有效的课包延后有效期');
    }
    pack.until=until;
    pack.revision+=1;
    return pack;
}

export function verifyPack(state:State,id:string,lesson:Lesson, learner:string, need:number,
    now:Minute, excludeBooking?:string) {
    const pack=find(state.packs,id,'pack');
    if (pack.learner!==learner || pack.track!==lesson.product.track) {
        refuse('pack_ownership','此课包不属于该学员或板种');
    }
    if (pack.boughtAt>now || pack.until<=now || lesson.end>pack.until) {
        refuse('pack_expiry','课包有效期须覆盖课程全段');
    }
    if (need<1) {
        refuse('pack_disallowed','该课型不支持课时扣除');
    }
    const balance=packBalance(state,id,now,excludeBooking);
    if (balance.available<need) {
        conflict('pack_units','课包剩余可承诺课时不足');
    }
    return pack;
}

export function makeQuote(state:State,lesson:Lesson,learner:string,packId:string|undefined,now:Minute):Quote {
    const rules=lesson.product;
    const pack=packId ? verifyPack(state,packId,lesson,learner,rules.packUnits,now) : undefined;
    return {
        productVersion:rules.version,
        cashPrice:rules.cashPrice,
        packUnits:pack ? rules.packUnits : 0,
        method:pack ? 'pack' : 'cash',
        pack:pack?.id,
        total:pack ? pack.unitPrice * rules.packUnits : rules.cashPrice,
        stageWeights:[...rules.stageWeights],
        lateMinutes:rules.lateMinutes,
        lateBps:rules.lateBps,
        noShowBps:rules.noShowBps,
    };
}

export function priced(quote:Quote,weighted:number) {
    const units=quote.method==='pack' ? rounded(quote.packUnits,weighted) : 0;
    const cash=quote.method==='cash' ? rounded(quote.cashPrice,weighted) : 0;
    const effective=quote.method==='pack' ? Math.floor(quote.total/quote.packUnits)*units : cash;
    return {units,cash,effective};
}
