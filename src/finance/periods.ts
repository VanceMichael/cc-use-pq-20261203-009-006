import { addAmounts, conflict, find, insert, interval, overlapping, refuse,
    type Actor,type Minute,type Period,type State } from '../model.js';

function byDate<T>(items:T[], when:(row:T)=>Minute,from:Minute,to:Minute) {
    return items.filter(row=>from<=when(row) && when(row)<to);
}

export function previewPeriod(state:State,from:Minute,to:Minute) {
    interval(from,to);
    const invoices=byDate(Object.values(state.invoices),i=>i.createdAt,from,to);
    const payments=byDate(Object.values(state.payments),p=>p.at,from,to);
    const credits=byDate(Object.values(state.credits),c=>c.at,from,to);
    const carry=addAmounts(payments.filter(row=>find(state.invoices,row.invoice,'invoice').createdAt<from),row=>row.amount)
        -addAmounts(credits.filter(row=>find(state.invoices,row.invoice,'invoice').createdAt<from),row=>row.amount);
    return {
        from,to,
        invoices:invoices.map(row=>row.id).sort(),
        payments:payments.map(row=>row.id).sort(),
        credits:credits.map(row=>row.id).sort(),
        cashBilled:addAmounts(invoices,row=>row.cash),
        cashReceived:addAmounts(payments,row=>row.amount),
        cashReturned:addAmounts(credits,row=>row.amount),
        packageUnits:addAmounts(invoices,row=>row.units),
        carries:carry,
    };
}

function verifyPreview(actual:ReturnType<typeof previewPeriod>, issued:Record<string, number>) {
    if (Object.entries(issued).some(([key,count]) => (actual as Record<string,unknown>)[key] !== count)) {
        conflict('reconcile_preview','预核中的应收、实收、退款或课时变化，请重看账段');
    }
}

export function closePeriod(state:State,id:string,from:Minute,to:Minute,expected:Record<string,number>,
    actor:Actor,now:Minute) {
    const window=interval(from,to);
    if (to>now || to-from>31*1440) {
        refuse('period_length','只能关账已经结束且不超过 31 天的账段');
    }
    if (Object.values(state.periods).some(row=>overlapping(row,window))) {
        conflict('period_overlap','已有重叠的结账周期');
    }
    const unfinished=Object.values(state.lessons).filter(row=>row.end<to && row.end>=from
        && row.status==='running');
    if (unfinished.length) {
        conflict('field_open','账段内课程尚未交割 ' + unfinished.map(row=>row.id).join(','));
    }
    const snapshot=previewPeriod(state,from,to);
    verifyPreview(snapshot,expected);
    const period:Period={id,...snapshot,closedAt:now,issuedBy:actor.id};
    return insert(state.periods,id,period);
}

export function receiptBook(state:State,id:string) {
    const period=find(state.periods,id,'period');
    // Invoice/refund totals may evolve after closing; the period proof retains exactly
    // the booked invoice cash and performance units covered by the archived lists.
    const invoices=period.invoices.map(key=>{
        const {refunded:_future,...issued}=find(state.invoices,key,'invoice');
        return issued;
    });
    return {
        period,
        invoices,
        payments:period.payments.map(key=>find(state.payments,key,'payment')),
        credits:period.credits.map(key=>find(state.credits,key,'credit')),
        netCash:period.cashReceived-period.cashReturned,
    };
}
