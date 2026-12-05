import { DeskError, find, participants, type Lesson,type Minute,type State } from '../model.js';
import { eligibility } from '../program/eligibility.js';
import { packBalance, quoteSources } from '../sales/entitlements.js';
import { learnerProtections } from '../sales/protection.js';
import { unfinished } from './delivery.js';

interface PendingApproval {
    booking:string;
    learner:string;
    issue:string;
    next:'renew_consent'|'review_assessment'|'check_profile';
}

function checkRoster(state:State,lesson:Lesson,now:Minute) {
    const pending:PendingApproval[]=[];
    const ready:string[]=[];
    const enrolled=participants(state,lesson.id,now).filter(row=>row.status==='enrolled');
    for (const row of enrolled) {
        const learner=find(state.learners,row.learner,'learner');
        try {
            eligibility(learner,lesson.product,lesson.start,lesson.end,now);
            ready.push(row.id);
        } catch (error) {
            if (!(error instanceof DeskError)) {
                throw error;
            }
            pending.push({
                booking:row.id,learner:learner.id,issue:error.code,
                next:error.code==='guardian_required'?'renew_consent'
                    :error.code==='required_level'?'review_assessment':'check_profile',
            });
        }
    }
    return {ready,pending};
}

export function brief(state:State,lesson:Lesson,now:Minute) {
    const people=participants(state,lesson.id,now);
    const before=lesson.status==='open'?checkRoster(state,lesson,now):undefined;
    const records=people.flatMap(row=>Object.hasOwn(state.field,row.id)?[state.field[row.id]]:[]);
    const unresolved=unfinished(state,lesson);
    const expired=Object.values(state.bookings).filter(row=>row.lesson===lesson.id
        && row.status==='held' && row.expiresAt<=now);
    const facts=records.filter(record=>record.checkin).length;
    const next=lesson.status==='cancelled'||lesson.status==='closed'?'read_history'
        :lesson.status==='running'?(now<lesson.end?'continue_visit':unresolved.length?'resolve_roster':'close_class')
        :now<lesson.start?'prepare_roster':now>=lesson.end?'window_passed'
        :before?.ready.length?'open_for_ready':'review_learner_eligibility';
    return {
        lesson:lesson.id,
        rosterRevision:lesson.rosterRevision,
        state:lesson.status,
        before,
        unresolved,
        checkedIn:facts,
        confirmed:people.filter(row=>row.status==='enrolled').length,
        holds:people.filter(row=>row.status==='held').length,
        expiredHolds:expired.map(row=>row.id),
        next,
    };
}

export function atVenue(state:State,id:string,from:Minute,to:Minute,now:Minute) {
    const venue=find(state.venues,id,'venue');
    const classes=Object.values(state.lessons).filter(lesson=>lesson.venue===id && lesson.start<to && lesson.end>from);
    classes.sort((a,b)=>a.start-b.start||a.id.localeCompare(b.id));
    return {
        venue:id,
        capacity:venue.limit,
        blockedWindows:venue.closed.filter(row=>row.from<to && from<row.to),
        courses:classes.map(row=>({start:row.start,end:row.end,coaches:row.coaches,brief:brief(state,row,now)})),
    };
}

export function learnerItinerary(state:State,id:string,now:Minute) {
    find(state.learners,id,'learner');
    const bookings=Object.values(state.bookings).filter(row=>row.learner===id);
    const invoices=new Map(Object.values(state.invoices).map(value=>[value.booking,value]));
    const calendar=bookings.map(booking=>{
        const lesson=find(state.lessons,booking.lesson,'lesson');
        const bill=invoices.get(booking.id);
        const operational=booking.status==='held' && booking.expiresAt<=now?'hold_elapsed':booking.status;
        return {booking:booking.id,lesson:lesson.id,start:lesson.start,end:lesson.end,venue:lesson.venue,
            track:lesson.product.track,status:operational,lessonStatus:lesson.status,
            confirmedAt:booking.confirmedAt,field:state.field[booking.id]?.resolution?.kind,
            invoice:bill?.id,recognized:bill?.recognized,
            funding:quoteSources(booking.quote).map(source=>({...source})),
            invoiceReason:bill?.reason,
            disposition:booking.disposition};
    }).sort((a,b)=>a.start-b.start||a.booking.localeCompare(b.booking));
    return {
        learner:id,
        calendar,
        packs:Object.values(state.packs).filter(row=>row.learner===id).map(row=>packBalance(state,row.id,now)),
        protections:learnerProtections(state,id,now),
    };
}
