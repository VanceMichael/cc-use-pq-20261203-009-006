import { addAmounts, type State } from '../model.js';

interface Discrepancy {
    code:string;
    reference:string;
    actual?:number;
    expected?:number;
}

export function reconcile(state:State) {
    const problems:Discrepancy[]=[];
    const cashByInvoice=new Map<string,number>();
    const returnedByInvoice=new Map<string,number>();
    const returnedByPayment=new Map<string,number>();
    const invoiceByBooking=new Map<string,number>();
    for (const row of Object.values(state.payments)) {
        const invoice=state.invoices[row.invoice];
        if (!invoice) {
            problems.push({code:'receipt_without_invoice',reference:row.id});
            continue;
        }
        if (row.at<invoice.createdAt) {
            problems.push({code:'receipt_before_invoice',reference:row.id});
        }
        cashByInvoice.set(invoice.id,(cashByInvoice.get(invoice.id)??0)+row.amount);
    }
    for (const row of Object.values(state.credits)) {
        const payment=state.payments[row.payment];
        if (!payment || payment.invoice!==row.invoice) {
            problems.push({code:'refund_without_payment',reference:row.id});
            continue;
        }
        if (row.at<payment.at) {
            problems.push({code:'refund_before_receipt',reference:row.id});
        }
        returnedByInvoice.set(row.invoice,(returnedByInvoice.get(row.invoice)??0)+row.amount);
        const sum=(returnedByPayment.get(payment.id)??0)+row.amount;
        returnedByPayment.set(payment.id,sum);
    }
    for (const [id,returned] of returnedByPayment) {
        const original=state.payments[id].amount;
        if (returned>original) {
            problems.push({code:'refund_over_paid',reference:id,actual:returned,expected:original});
        }
    }
    for (const row of Object.values(state.invoices)) {
        const booking=state.bookings[row.booking];
        if (!booking || row.lesson!==booking.lesson || row.learner!==booking.learner) {
            problems.push({code:'invoice_without_booking',reference:row.id});
            continue;
        }
        if (booking.quote.method==='pack' && row.cash!==0 || booking.quote.method==='cash' && row.units!==0) {
            problems.push({code:'invoice_method',reference:row.id});
        }
        const occurrences=(invoiceByBooking.get(row.booking)??0)+1;
        invoiceByBooking.set(row.booking,occurrences);
        if (occurrences>1) {
            problems.push({code:'multiple_invoices',reference:row.booking,actual:occurrences,expected:1});
        }
        const collected=cashByInvoice.get(row.id)??0;
        const refunded=returnedByInvoice.get(row.id)??0;
        if (collected>row.cash) {
            problems.push({code:'payment_over_charge',reference:row.id,actual:collected,expected:row.cash});
        }
        if (refunded!==row.refunded) {
            problems.push({code:'refund_sum',reference:row.id,actual:refunded,expected:row.refunded});
        }
    }
    const packUsed=new Map<string,number>();
    const protectionUsed=new Map<string,number>();
    for (const row of Object.values(state.invoices).filter(item=>item.units>0)) {
        const booking=state.bookings[row.booking];
        if (!booking) {
            problems.push({code:'invoice_without_booking',reference:row.id});
            continue;
        }
        const sources=row.sources ?? (booking.quote.pack
            ? [{kind:'pack' as const,id:booking.quote.pack,units:row.units}] : []);
        const sourceSum=sources.reduce((total,source)=>total+source.units,0);
        if (sourceSum!==row.units) {
            problems.push({code:'invoice_source_sum',reference:row.id,actual:sourceSum,expected:row.units});
        }
        for (const source of sources) {
            if (source.kind==='pack') {
                if (!Object.hasOwn(state.packs,source.id)) {
                    problems.push({code:'pack_missing',reference:row.id});
                    continue;
                }
                packUsed.set(source.id,(packUsed.get(source.id)??0)+source.units);
            } else {
                if (!Object.hasOwn(state.protections,source.id)) {
                    problems.push({code:'protection_missing',reference:row.id});
                    continue;
                }
                protectionUsed.set(source.id,(protectionUsed.get(source.id)??0)+source.units);
            }
        }
    }
    for (const [id,used] of packUsed) {
        const limit=state.packs[id].units;
        if (used>limit) {
            problems.push({code:'pack_overdraw',reference:id,actual:used,expected:limit});
        }
    }
    for (const [id,used] of protectionUsed) {
        const limit=state.protections[id].units;
        if (used>limit) {
            problems.push({code:'protection_overdraw',reference:id,actual:used,expected:limit});
        }
    }
    for (const lesson of Object.values(state.lessons).filter(row=>row.status==='closed')) {
        const absent=Object.values(state.bookings).filter(row=>row.lesson===lesson.id && row.status==='enrolled'
            && (!state.field[row.id]?.resolution || !invoiceByBooking.has(row.id)));
        for (const booking of absent) {
            problems.push({code:'closed_without_resolution',reference:booking.id});
        }
    }
    return {
        ok:!problems.length,
        problems:problems.sort((a,b)=>a.code.localeCompare(b.code)||a.reference.localeCompare(b.reference)),
        cashCollected:addAmounts(Object.values(state.payments),row=>row.amount),
        cashReturned:addAmounts(Object.values(state.credits),row=>row.amount),
        unitsCharged:addAmounts(Object.values(state.invoices),row=>row.units),
        protectedUnitsCharged:addAmounts([...protectionUsed.values()],row=>row),
    };
}
