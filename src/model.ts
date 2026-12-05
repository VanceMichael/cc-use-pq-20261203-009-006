export type Track = 'ski' | 'board';
export type Level = 'first' | 'foundation' | 'turns' | 'independent';
export type Role = 'office' | 'coach' | 'finance';
export type Minute = number;
export type BookingStatus = 'held' | 'enrolled' | 'cancelled' | 'expired' | 'bumped';
export type SessionStatus = 'open' | 'running' | 'closed' | 'cancelled';
export type Outcome = 'taught' | 'interrupted' | 'excused' | 'absent';
export type FundingKind = 'pack' | 'protection';
export type SuspensionStatus = 'notified' | 'revoked';

export interface FundingSource {
    kind: FundingKind;
    id: string;
    units: number;
}

export interface Actor {
    id: string;
    role: Role;
}

export interface Product {
    id: string;
    version: number;
    track: Track;
    minimumAge: number;
    minimumLevel: Level;
    stageLabels: string[];
    stageWeights: number[];
    seatMaximum: number;
    perCoach: number;
    cashPrice: number;
    packUnits: number;
    lateMinutes: number;
    lateBps: number;
    noShowBps: number;
    holdMinutes: number;
}

export interface Venue {
    id: string;
    name: string;
    limit: number;
    closed: { from: Minute; to: Minute; reason: string }[];
}

export interface Coach {
    id: string;
    endorsements: Track[];
    highest: Level;
    availability: { from: Minute; to: Minute }[];
}

export interface Assessment {
    id: string;
    track: Track;
    level: Level;
    at: Minute;
    coach: string;
    source: string;
}

export interface Consent {
    id: string;
    guardian: string;
    from: Minute;
    until: Minute;
    revokedAt?: Minute;
}

export interface Learner {
    id: string;
    name: string;
    birth: string;
    assessments: Assessment[];
    consents: Consent[];
}

export interface Lesson {
    id: string;
    product: Product;
    venue: string;
    start: Minute;
    end: Minute;
    coaches: string[];
    seatCount: number;
    status: SessionStatus;
    rosterRevision: number;
    openedAt?: Minute;
    closedAt?: Minute;
    cancellation?: string;
}

export interface Eligibility {
    assessment?: Assessment;
    age: number;
    consent?: Consent;
}

export interface Pack {
    id: string;
    learner: string;
    track: Track;
    boughtAt: Minute;
    until: Minute;
    units: number;
    unitPrice: number;
    revision: number;
}

export interface Suspension {
    id: string;
    venue: string;
    notice: string;
    from: Minute;
    to: Minute;
    reason: string;
    status: SuspensionStatus;
    notifiedAt: Minute;
    revokedAt?: Minute;
    revokeReason?: string;
}

export interface Protection {
    id: string;
    learner: string;
    track: Track;
    sourcePack: string;
    originBooking: string;
    originLesson: string;
    venue: string;
    units: number;
    unitPrice: number;
    protectedFrom: Minute;
    protectedUntil: Minute;
    grantedAt: Minute;
    grantedBy: string;
    suspension: string;
    notice: string;
}

export interface Quote {
    productVersion: number;
    cashPrice: number;
    packUnits: number;
    method: 'cash' | 'pack';
    pack?: string;
    sources?: FundingSource[];
    total: number;
    stageWeights: number[];
    lateMinutes: number;
    lateBps: number;
    noShowBps: number;
}

export interface Booking {
    id: string;
    lesson: string;
    learner: string;
    status: BookingStatus;
    createdAt: Minute;
    expiresAt: Minute;
    eligibility: Eligibility;
    quote: Quote;
    revision: number;
    confirmedAt?: Minute;
    endedAt?: Minute;
    disposition?: string;
}

export interface Checkin {
    booking: string;
    by: string;
    at: Minute;
    eligibility: Eligibility;
}

export interface Mark {
    stage: number;
    units: number;
    by: string;
    at: Minute;
    note: string;
}

export interface FieldRecord {
    booking: string;
    checkin?: Checkin;
    marks: Mark[];
    resolution?: {
        kind: Outcome;
        at: Minute;
        by: string;
        reason: string;
    };
    revision: number;
}

export interface Invoice {
    id: string;
    booking: string;
    lesson: string;
    learner: string;
    reason: 'teaching' | 'withdrawal' | 'operator' | 'protected_stop' | 'absent';
    amount: number;
    cash: number;
    units: number;
    sources?: FundingSource[];
    recognized: number;
    refunded: number;
    createdAt: Minute;
    issuedBy: string;
}
export interface Payment {
    id: string;
    invoice: string;
    amount: number;
    at: Minute;
    clerk: string;
}
export interface Credit {
    id: string;
    invoice: string;
    payment: string;
    amount: number;
    at: Minute;
    reason: string;
    clerk: string;
}

export interface Period {
    id: string;
    from: Minute;
    to: Minute;
    closedAt: Minute;
    issuedBy: string;
    invoices: string[];
    payments: string[];
    credits: string[];
    cashBilled: number;
    cashReceived: number;
    cashReturned: number;
    packageUnits: number;
    carries: number;
}

export interface State {
    products: Record<string, Product[]>;
    venues: Record<string, Venue>;
    coaches: Record<string, Coach>;
    learners: Record<string, Learner>;
    lessons: Record<string, Lesson>;
    packs: Record<string, Pack>;
    bookings: Record<string, Booking>;
    field: Record<string, FieldRecord>;
    invoices: Record<string, Invoice>;
    payments: Record<string, Payment>;
    credits: Record<string, Credit>;
    periods: Record<string, Period>;
    suspensions: Record<string, Suspension>;
    protections: Record<string, Protection>;
}

export function emptyState(): State {
    return {
        products: {},
        venues: {},
        coaches: {},
        learners: {},
        lessons: {},
        packs: {},
        bookings: {},
        field: {},
        invoices: {},
        payments: {},
        credits: {},
        periods: {},
        suspensions: {},
        protections: {},
    };
}

export const levels: Level[] = ['first', 'foundation', 'turns', 'independent'];

export class DeskError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) {
        super(message);
    }
}

export function refuse(code: string, message: string): never {
    throw new DeskError(422, code, message);
}

export function conflict(code: string, message: string): never {
    throw new DeskError(409, code, message);
}

export function missing(code: string, message: string): never {
    throw new DeskError(404, code, message);
}

export function authorize(actor: Actor, ...roles: Role[]): void {
    if (!roles.includes(actor.role)) {
        throw new DeskError(403, 'role', '该岗位无权办理');
    }
}

export function find<T>(index: Record<string, T>, id: string, name: string): T {
    if (!Object.hasOwn(index, id)) {
        return missing('missing_' + name, '找不到记录 ' + id);
    }
    return index[id];
}

export function insert<T>(index: Record<string, T>, id: string, value: T): T {
    if (Object.hasOwn(index, id)) {
        conflict('identifier_used', '编号已经使用 ' + id);
    }
    index[id] = value;
    return value;
}

export function overlapping(a: {from: Minute; to: Minute}, b: {from: Minute; to: Minute}) {
    return a.from < b.to && b.from < a.to;
}

export function active(b: Booking, now: Minute) {
    return b.status === 'enrolled' || (b.status === 'held' && now < b.expiresAt);
}

export function participants(state: State, lesson: string, now: Minute) {
    return Object.values(state.bookings).filter(value => value.lesson === lesson && active(value, now));
}

export function expectRevision(actual: number, expected: number) {
    if (actual !== expected) {
        conflict('revision', '资料已有更新，请重新读取');
    }
}

export function addAmounts<T>(values: T[], value: (item: T) => number) {
    return values.reduce((total, row) => total + value(row), 0);
}

export function rounded(amount: number, bps: number) {
    return Math.floor((amount * bps + 5000) / 10000);
}

export function same<T>(value: T[]): T[] {
    return [...new Set(value)];
}

export interface Clock {
    now(): Minute;
}

export const actualClock: Clock = {
    now() { return Math.floor(Date.now() / 60000); },
};

export function interval(from: Minute, to: Minute) {
    if (to <= from) {
        refuse('window', '结束时间须晚于开始时间');
    }
    return { from, to };
}
