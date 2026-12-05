import { addAmounts, conflict, find, insert, refuse,
    type Actor,type Booking,type Credit,type Invoice,type Minute,type Payment,type State } from '../model.js';
import { priced } from '../sales/entitlements.js';
import { splitAllocation } from '../sales/funding.js';

export function accountingWritable(state:State,at:Minute) {
    const closed=Object.values(state.periods).find(value=>value.from<=at && at<value.to);
    if (closed) {
        conflict('period_sealed','该业务时间所在账段已结账 ' + closed.id);
    }
}

export function issueInvoice(state:State,booking:Booking,reason:Invoice['reason'],weight:number,
    actor:Actor,now:Minute) {
    accountingWritable(state,now);
    if (!Number.isInteger(weight) || weight<0 || weight>10000) {
        refuse('billing_weight','费用权重须在 0 到 10000 之间');
    }
    const amount=priced(booking.quote,weight);
    const bill:Invoice={
        id:booking.id, booking:booking.id,lesson:booking.lesson,learner:booking.learner,
        reason,amount:amount.effective,cash:amount.cash,
        units:amount.units,
        sources:splitAllocation(booking.quote,amount.units),
        recognized:weight,refunded:0,createdAt:now,issuedBy:actor.id,
    };
    return insert(state.invoices,bill.id,bill);
}

function paymentsFor(state:State,bill:string) {
    return Object.values(state.payments).filter(p=>p.invoice===bill);
}

function creditsFor(state:State,bill:string) {
    return Object.values(state.credits).filter(p=>p.invoice===bill);
}

export function balanceInvoice(state:State,bill:string) {
    const invoice=find(state.invoices,bill,'invoice');
    const payments=paymentsFor(state,bill);
    const credits=creditsFor(state,bill);
    const paid=addAmounts(payments,p=>p.amount);
    const returned=addAmounts(credits,c=>c.amount);
    if (returned!==invoice.refunded) {
        conflict('credit_total','账单退款小计与凭据不一致');
    }
    const payable=invoice.cash-invoice.refunded;
    return {invoice,payments,credits,paid,returned,remaining:payable-(paid-returned)};
}

export function collect(state:State,value:Omit<Payment,'clerk'>,actor:Actor,now:Minute) {
    if (value.amount<=0 || value.at>now) {
        refuse('payment_fields','收款金额须为正数，时间不能晚于办理时间');
    }
    accountingWritable(state,value.at);
    const detail=balanceInvoice(state,value.invoice);
    if (value.at<detail.invoice.createdAt) {
        refuse('payment_precedes','收款不能早于该账单');
    }
    if (value.amount>detail.remaining) {
        conflict('amount_due','收款高于当前应收。课包已扣课时的账单不应再收现金');
    }
    return insert(state.payments,value.id,{...value,clerk:actor.id});
}

export function refund(state:State,data:Omit<Credit,'clerk'|'invoice'>,actor:Actor,now:Minute) {
    if (data.amount<=0 || data.at>now) {
        refuse('refund_fields','退款金额须为正数，时间不能晚于办理时间');
    }
    accountingWritable(state,data.at);
    const source=find(state.payments,data.payment,'payment');
    const invoice=find(state.invoices,source.invoice,'invoice');
    if (data.at<source.at) {
        refuse('before_payment','退款不能早于原付款');
    }
    const used=addAmounts(Object.values(state.credits).filter(row=>row.payment===source.id),row=>row.amount);
    if (data.amount>source.amount-used || data.amount>invoice.cash-invoice.refunded) {
        conflict('refund_excess','退款超过该实付凭据未退金额');
    }
    const credit=insert(state.credits,data.id,{...data,invoice:source.invoice,clerk:actor.id});
    invoice.refunded+=credit.amount;
    return credit;
}

export function aging(state:State,now:Minute,learner?:string) {
    return Object.values(state.invoices).filter(row=>!learner || row.learner===learner)
        .map(row=>balanceInvoice(state,row.id)).filter(row=>row.remaining>0)
        .map(row=>({
            invoice:row.invoice.id,
            learner:row.invoice.learner,
            lesson:row.invoice.lesson,
            remaining:row.remaining,
            days:Math.max(Math.floor((now-row.invoice.createdAt)/1440),0),
        })).sort((a,b)=>b.days-a.days||a.invoice.localeCompare(b.invoice));
}
