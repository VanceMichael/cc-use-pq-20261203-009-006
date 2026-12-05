import assert from 'node:assert/strict';
import test from 'node:test';
import { classEnd, classStart, day, fixture, slot } from './support.js';

const hour = 60;

async function seedLesson(app: Awaited<ReturnType<typeof fixture>>, overrides: Partial<typeof slot> = {}) {
    const data = {...slot, ...overrides};
    await app.command('/lessons', data);
    return data;
}

test('教学点停课保护已确认学位：普通课包不延寿，保护课时进入独立窗口', async t => {
    const app = await fixture(t);
    await app.defaults();
    await seedLesson(app);
    await app.sell('pack', 'a', 40, day + 500);
    await app.enroll('seat', 'a', 'one', 'pack');

    const notice = await app.command('/venues/north/suspensions', {
        id: 'sus-1', notice: 'N-1', from: classStart, to: classEnd, reason: '雪道维护',
    });
    assert.equal(notice.suspension.status, 'notified');
    assert.equal(notice.replayed, false);
    // 通知生效前，受影响时段不能再排新课。
    const blocked = await app.request('/lessons', {
        ...slot, id: 'two', start: classStart + 5, end: classEnd + 5,
    }, {expected: 409});
    assert.equal(blocked.code, 'venue_suspended');

    const roster = await app.query('/lessons/one/roster');
    const stopped = await app.command('/lessons/one/suspension', {
        suspension: 'sus-1', expected: roster.revision,
    });
    assert.equal(stopped.lesson.status, 'cancelled');
    assert.deepEqual(stopped.protections, ['seat-protection']);
    const protection = await app.query('/learners/a/protections');
    assert.equal(protection.length, 1);
    assert.deepEqual(
        [protection[0].id, protection[0].initial, protection[0].available, protection[0].protectedFrom],
        ['seat-protection', 20, 20, classStart],
    );
    // 原课包到期日不变，未受影响的普通课时没有被延寿；20 个保护课时不回流普通余额。
    const pack = await app.query('/packs/pack');
    assert.equal(pack.pack.until, day + 500);
    assert.deepEqual([pack.balance.available, pack.balance.held, pack.balance.consumed], [20, 0, 0]);
    assert.equal(protection[0].protectedUntil, day + 500 + (classEnd - classStart));
    const invoice = await app.query('/invoices/seat/explain', 'finance');
    assert.equal(invoice.proof.type, 'protected_stop');
    assert.equal(invoice.invoice.reason, 'protected_stop');
    assert.equal(invoice.invoice.units, 0);
});

test('只有停课通知送达时仍未履约且受该教学点影响的学位获得保护', async t => {
    const app = await fixture(t);
    await app.defaults();
    await seedLesson(app);
    await app.sell('pa', 'a', 40);
    await app.sell('pb', 'b', 40);
    await app.enroll('kept', 'a', 'one', 'pa');
    await app.enroll('gone', 'b', 'one', 'pb');
    await app.command('/venues/north/suspensions', {
        id: 'sus', notice: 'N-2', from: classStart, to: classEnd, reason: '设备检修',
    });
    // 学员在停课开始前自愿退出，按原约定扣费，不产生保护。
    app.setTime(classStart - 10);
    const withdrawn = await app.command('/bookings/gone/withdraw', {expected: 2, reason: '个人行程变化'});
    assert.equal(withdrawn.invoice.reason, 'withdrawal');
    assert.equal(withdrawn.invoice.units, 4);
    app.setTime(day);
    const result = await app.command('/lessons/one/suspension', {
        suspension: 'sus', expected: (await app.query('/lessons/one/roster')).revision,
    });
    assert.deepEqual(result.cancelled, ['kept']);
    const protections = await app.query('/learners/a/protections');
    assert.deepEqual(protections.map((p: { id: string }) => p.id), ['kept-protection']);
    const noProtectionForB = await app.query('/learners/b/protections');
    assert.equal(noProtectionForB.length, 0);
    const packB = await app.query('/packs/pb');
    assert.equal(packB.balance.consumed, 4);
    assert.equal(packB.balance.available, 36);
});

test('多次重叠停课按并集延长，同一份权益不会重复延寿且通知重放只生效一次', async t => {
    const app = await fixture(t);
    await app.defaults();
    await seedLesson(app, {start: day + 200, end: day + 260});
    await app.sell('pack', 'a', 40, day + 400);
    await app.enroll('seat', 'a', 'one', 'pack');
    // 两段重叠停课，通知 60 分钟 + 通知 90 分钟，重叠 30 分钟 => 并集 120 分钟。
    await app.command('/venues/north/suspensions', {
        id: 's1', notice: 'N-A', from: day + 200, to: day + 260, reason: '停电',
    });
    await app.command('/venues/north/suspensions', {
        id: 's2', notice: 'N-B', from: day + 230, to: day + 320, reason: '续停',
    });
    await app.command('/lessons/one/suspension', {
        suspension: 's1', expected: (await app.query('/lessons/one/roster')).revision,
    });
    const first = await app.query('/learners/a/protections');
    assert.equal(first[0].protectedUntil, day + 400 + 120);
    // 同一停课通知重新送达，只取回原回执，不产生第二份保护。
    const replay = await app.command('/venues/north/suspensions', {
        id: 's1', notice: 'N-A', from: day + 200, to: day + 260, reason: '停电',
    });
    assert.equal(replay.replayed, true);
    const again = await app.query('/learners/a/protections');
    assert.equal(again.length, 1);
    // 同编号送达不同内容被拒绝。
    const altered = await app.request('/venues/north/suspensions', {
        id: 's1', notice: 'N-A', from: day + 201, to: day + 260, reason: '停电',
    }, {expected: 409});
    assert.equal(altered.code, 'suspension_notice_conflict');
});

test('普通课包先到期后，受保护课时仍可按其窗口约新课，并标明由哪笔承诺支持', async t => {
    const app = await fixture(t);
    await app.defaults();
    await seedLesson(app);
    await app.sell('pack', 'a', 20, classEnd + 30);
    await app.enroll('origin', 'a', 'one', 'pack');
    await app.command('/venues/north/suspensions', {
        id: 'sus', notice: 'N-3', from: classStart, to: classEnd, reason: '天气',
    });
    await app.command('/lessons/one/suspension', {
        suspension: 'sus', expected: (await app.query('/lessons/one/roster')).revision,
    });
    // 恢复后的新课，晚于原课包到期日（原课包在保护窗口内先到期）。
    // 保护窗口 = (classEnd+30) + 停课60分钟 = classEnd+90。
    const restartStart = classEnd + 20;
    const restartEnd = restartStart + 60;
    await app.command('/lessons', {
        ...slot, id: 'makeup', start: restartStart, end: restartEnd,
    });
    // 推进到原课包已过期、但恢复课仍未开课的时点。
    app.setTime(restartStart - 10);
    // 普通课包已过期，无法独立覆盖。
    const expiredPack = await app.request('/bookings', {
        id: 'by-pack', lesson: 'makeup', learner: 'a', pack: 'pack',
    }, {expected: 422});
    assert.equal(expiredPack.code, 'pack_expiry');
    const coverage = await app.query('/lessons/makeup/coverage?learner=a');
    assert.equal(coverage.canCover, true);
    assert.equal(coverage.protections[0].id, 'origin-protection');
    assert.equal(coverage.protections[0].originBooking, 'origin');
    // 用保护凭据接续确认。
    await app.command('/bookings', {
        id: 'next', lesson: 'makeup', learner: 'a',
        funding: [{kind: 'protection', id: 'origin-protection', units: 20}],
    });
    const confirmed = await app.command('/bookings/next/confirm', {expected: 1});
    assert.equal(confirmed.quote.sources[0].id, 'origin-protection');
    const itinerary = await app.query('/learners/a/itinerary');
    const makeupRow = itinerary.calendar.find((r: { booking: string }) => r.booking === 'next');
    assert.deepEqual(makeupRow.funding, [{kind: 'protection', id: 'origin-protection', units: 20}]);
    // 普通余额查询不含保护课时。
    const pack = await app.query('/packs/pack');
    assert.equal(pack.balance.available, 0);
    const remaining = await app.query('/learners/a/protections');
    assert.equal(remaining[0].held, 20);
    assert.equal(remaining[0].available, 0);
});

test('跨恢复边界或另一个教学点时核对全部可用课时，支持多凭据组合覆盖', async t => {
    const app = await fixture(t);
    await app.defaults();
    await seedLesson(app);
    await app.sell('pack', 'a', 40, classStart + 200);
    await app.enroll('origin', 'a', 'one', 'pack');
    await app.command('/venues/north/suspensions', {
        id: 'sus', notice: 'N-4', from: classStart, to: classEnd, reason: '索道检修',
    });
    await app.command('/lessons/one/suspension', {
        suspension: 'sus', expected: (await app.query('/lessons/one/roster')).revision,
    });
    // 另一个教学点的恢复课，需要 20 个课时；保护只剩部分，由普通课包补足。
    // 保护窗口 = (classStart+200) + 60 = classStart+260，普通课包在 classStart+200 到期。
    const restartStart = classStart + 90;
    const restartEnd = restartStart + 60;
    await app.command('/lessons', {
        ...slot, id: 'south-class', venue: 'south', coaches: ['song'],
        start: restartStart, end: restartEnd,
    });
    app.setTime(classStart + 30);
    const coverage = await app.query('/lessons/south-class/coverage?learner=a');
    assert.equal(coverage.canCover, true);
    assert.equal(coverage.packs[0].usable, 20);
    assert.equal(coverage.protections[0].usable, 20);
    // 出资合计与课型所需不一致时拒绝。
    const wrong = await app.request('/bookings', {
        id: 'bad', lesson: 'south-class', learner: 'a',
        funding: [{kind: 'protection', id: 'origin-protection', units: 19}],
    }, {expected: 409});
    assert.equal(wrong.code, 'funding_total');
    await app.command('/bookings', {
        id: 'mix', lesson: 'south-class', learner: 'a',
        funding: [
            {kind: 'protection', id: 'origin-protection', units: 12},
            {kind: 'pack', id: 'pack', units: 8},
        ],
    });
    const booked = await app.command('/bookings/mix/confirm', {expected: 1});
    assert.equal(booked.quote.packUnits, 20);
    const pack = await app.query('/packs/pack');
    assert.equal(pack.balance.held, 8);
    const protection = await app.query('/learners/a/protections');
    assert.equal(protection[0].held, 12);
    assert.equal(protection[0].available, 8);
});

test('接续确认后撤销尚未生效的停课，已确认的接续不会消失', async t => {
    const app = await fixture(t);
    await app.defaults();
    await seedLesson(app);
    await app.sell('pack', 'a', 40, day + 3000);
    await app.enroll('origin', 'a', 'one', 'pack');
    await app.command('/venues/north/suspensions', {
        id: 'sus', notice: 'N-5', from: classStart, to: classEnd, reason: '临时管制',
    });
    await app.command('/lessons/one/suspension', {
        suspension: 'sus', expected: (await app.query('/lessons/one/roster')).revision,
    });
    const restartStart = classStart + 2 * hour;
    await app.command('/lessons', {
        ...slot, id: 'makeup', start: restartStart, end: restartStart + 60,
    });
    await app.command('/bookings', {
        id: 'next', lesson: 'makeup', learner: 'a',
        funding: [{kind: 'protection', id: 'origin-protection', units: 20}],
    });
    await app.command('/bookings/next/confirm', {expected: 1});
    // 运营方在停课决定生效前撤销通知。
    const revoke = await app.command('/suspensions/sus/revoke', {reason: '管制提前解除'});
    assert.equal(revoke.status, 'revoked');
    // 已确认的接续仍然有效，保护凭据继续承担该学位。
    const booking = await app.query('/bookings/next');
    assert.equal(booking.booking.status, 'enrolled');
    const protection = await app.query('/learners/a/protections');
    assert.equal(protection[0].held, 20);
    // 已撤销通知不能再用来停课，也不能用原通知编号重建。
    const reuse = await app.request('/venues/north/suspensions', {
        id: 'sus', notice: 'N-5', from: classStart, to: classEnd, reason: '临时管制',
    }, {expected: 409});
    assert.equal(reuse.code, 'suspension_revoked');
});

test('教务可改约或取消带保护的预约，财务区分履约、运营释放与学员退出扣用', async t => {
    const app = await fixture(t);
    await app.defaults();
    await seedLesson(app);
    await app.sell('pack', 'a', 40, day + 3000);
    await app.enroll('origin', 'a', 'one', 'pack');
    await app.command('/venues/north/suspensions', {
        id: 'sus', notice: 'N-6', from: classStart, to: classEnd, reason: '雪况不足',
    });
    await app.command('/lessons/one/suspension', {
        suspension: 'sus', expected: (await app.query('/lessons/one/roster')).revision,
    });
    await app.command('/lessons', {
        ...slot, id: 'makeup', start: classStart + 2 * hour, end: classStart + 3 * hour,
    });
    // 第一个带保护的预约由教务主动取消（开课前），保护课时原样释放。
    await app.command('/bookings', {
        id: 'first', lesson: 'makeup', learner: 'a',
        funding: [{kind: 'protection', id: 'origin-protection', units: 20}],
    });
    await app.command('/bookings/first/withdraw', {expected: 1, reason: '教务改约'});
    let protection = await app.query('/learners/a/protections');
    assert.equal(protection[0].available, 20);
    // 再约一次并确认，随后现场完整授课，账单按保护凭据扣用。
    await app.command('/bookings', {
        id: 'second', lesson: 'makeup', learner: 'a',
        funding: [{kind: 'protection', id: 'origin-protection', units: 20}],
    });
    await app.command('/bookings/second/confirm', {expected: 1});
    app.setTime(classStart + 2 * hour);
    const roster = await app.query('/lessons/makeup/roster');
    const opened = await app.command('/field/lessons/makeup/open', {expected: roster.revision}, {role: 'coach'});
    await app.command('/field/bookings/second/checkin', {expected: 1}, {role: 'coach'});
    app.setTime(classStart + 2 * hour + 10);
    await app.stage('second', 2, 0, 10000);
    await app.stage('second', 3, 1, 10000);
    await app.stage('second', 4, 2, 10000);
    await app.resolve('second', 5, 'taught');
    app.setTime(classStart + 3 * hour);
    const closed = await app.command('/field/lessons/makeup/close',
        {expected: opened.lesson.rosterRevision}, {role: 'coach'});
    assert.equal(closed.invoices[0].reason, 'teaching');
    assert.equal(closed.invoices[0].units, 20);
    assert.deepEqual(closed.invoices[0].sources,
        [{kind: 'protection', id: 'origin-protection', units: 20}]);
    protection = await app.query('/learners/a/protections');
    assert.equal(protection[0].consumed, 20);
    assert.equal(protection[0].available, 0);
    const reconcile = await app.query('/finance/reconcile', 'finance');
    assert.equal(reconcile.ok, true);
    assert.equal(reconcile.protectedUnitsCharged, 20);
});

test('其他教务窗口继续查询普通课包余额，历史订单按当时凭据复读', async t => {
    const app = await fixture(t);
    await app.defaults();
    await seedLesson(app);
    await app.sell('pack', 'a', 60, day + 3000);
    await app.enroll('origin', 'a', 'one', 'pack');
    await app.command('/venues/north/suspensions', {
        id: 'sus', notice: 'N-7', from: classStart, to: classEnd, reason: '例行维护',
    });
    await app.command('/lessons/one/suspension', {
        suspension: 'sus', expected: (await app.query('/lessons/one/roster')).revision,
    });
    const pack = await app.query('/packs/pack');
    // 普通余额视图不掺入保护课时：初始 60，原预约 20 已转入保护凭据并单独列示。
    assert.deepEqual(
        [pack.balance.initial, pack.balance.available, pack.balance.held,
            pack.balance.consumed, pack.balance.protectedReserve],
        [60, 40, 0, 0, 20],
    );
    const history = await app.query('/invoices/origin/explain', 'finance');
    assert.equal(history.invoice.reason, 'protected_stop');
    assert.equal(history.invoice.units, 0);
    // 冻结的原报价仍指向原课包凭据。
    assert.equal(history.quote.pack, 'pack');
    assert.deepEqual(history.funding.quoted, [{kind: 'pack', id: 'pack', units: 20}]);
    assert.deepEqual(history.funding.charged, []);
});

test('混合出资按比例拆分账单，撤约扣用分别落在各自凭据上', async t => {
    const app = await fixture(t);
    await app.defaults();
    await seedLesson(app);
    await app.sell('pack', 'a', 40, classStart + 300);
    await app.enroll('origin', 'a', 'one', 'pack');
    await app.command('/venues/north/suspensions', {
        id: 'sus', notice: 'N-8', from: classStart, to: classEnd, reason: '封场',
    });
    await app.command('/lessons/one/suspension', {
        suspension: 'sus', expected: (await app.query('/lessons/one/roster')).revision,
    });
    await app.command('/lessons', {
        ...slot, id: 'makeup', start: classStart + 2 * hour, end: classStart + 3 * hour,
    });
    await app.command('/bookings', {
        id: 'mix', lesson: 'makeup', learner: 'a',
        funding: [
            {kind: 'protection', id: 'origin-protection', units: 12},
            {kind: 'pack', id: 'pack', units: 8},
        ],
    });
    await app.command('/bookings/mix/confirm', {expected: 1});
    // 临近开课退出，lateBps=2000 => 20 单位的 20% = 4 单位，按 12:8 拆成 2:2（最大余数法）。
    app.setTime(classStart + 2 * hour - 10);
    const withdrawn = await app.command('/bookings/mix/withdraw', {expected: 2, reason: '学员改期'});
    assert.equal(withdrawn.invoice.reason, 'withdrawal');
    assert.equal(withdrawn.invoice.units, 4);
    const byId = new Map(withdrawn.invoice.sources.map((s: { id: string; units: number }) => [s.id, s.units]));
    assert.equal(byId.get('origin-protection'), 2);
    assert.equal(byId.get('pack'), 2);
    const reconcile = await app.query('/finance/reconcile', 'finance');
    assert.equal(reconcile.ok, true);
    const protection = await app.query('/learners/a/protections');
    assert.equal(protection[0].consumed, 2);
    assert.equal(protection[0].available, 18);
    const pack = await app.query('/packs/pack');
    assert.equal(pack.balance.consumed, 2);
    // 普通可用 = 40 初始 − 2 撤约扣用 − 18 保护储备剩余；储备随保护凭据的使用而下降。
    assert.equal(pack.balance.available, 20);
    assert.equal(pack.balance.protectedReserve, 18);
});

test('暂留学位不享保护、开课后不能按停课办理、撤销通知不能再停课', async t => {
    const app = await fixture(t);
    await app.defaults();
    await seedLesson(app);
    await app.sell('pack', 'a', 40, day + 3000);
    await app.enroll('confirmed', 'a', 'one', 'pack');
    // 仅暂留、未确认的学位在停课时只释放，不形成保护。
    await app.command('/bookings', {id: 'holding', lesson: 'one', learner: 'b'});
    await app.command('/venues/north/suspensions', {
        id: 'sus', notice: 'N-9', from: classStart, to: classEnd, reason: '演练封场',
    });
    const stopped = await app.command('/lessons/one/suspension', {
        suspension: 'sus', expected: (await app.query('/lessons/one/roster')).revision,
    });
    assert.deepEqual(stopped.protections, ['confirmed-protection']);
    assert.deepEqual(stopped.cancelled.sort(), ['confirmed', 'holding']);
    const holding = await app.query('/bookings/holding');
    assert.equal(holding.booking.disposition, 'suspension:sus');
    assert.equal(holding.invoice, undefined);
    const protections = await app.query('/learners/a/protections');
    assert.equal(protections.length, 1);
    // 开课后的课不能按未开课停课办理。
    const lateStart = classStart + 200;
    const lateEnd = classStart + 260;
    await app.command('/lessons', {...slot, id: 'late', start: lateStart, end: lateEnd});
    await app.enroll('late-seat', 'a', 'late');
    await app.command('/venues/north/suspensions', {
        id: 'sus-2', notice: 'N-10', from: lateStart, to: lateEnd, reason: '二次封场',
    });
    app.setTime(lateStart);
    const denied = await app.request('/lessons/late/suspension', {
        suspension: 'sus-2', expected: (await app.query('/lessons/late/roster')).revision,
    }, {expected: 409});
    assert.equal(denied.code, 'lesson_started');
    // 已开始生效的停课通知不能撤销。
    const noRevoke = await app.request('/suspensions/sus-2/revoke', {reason: '误操作'}, {expected: 409});
    assert.equal(noRevoke.code, 'suspension_started');
    // 未生效的通知撤销后不能再用于停课。
    app.setTime(day);
    await app.command('/lessons', {...slot, id: 'fresh', start: classStart + 300, end: classStart + 360});
    await app.command('/venues/north/suspensions', {
        id: 'future-sus', notice: 'N-11', from: classStart + 300, to: classStart + 360, reason: '远期维护',
    });
    await app.command('/suspensions/future-sus/revoke', {reason: '维护取消'});
    const cannotStop = await app.request('/lessons/fresh/suspension', {
        suspension: 'future-sus', expected: (await app.query('/lessons/fresh/roster')).revision,
    }, {expected: 409});
    assert.equal(cannotStop.code, 'suspension_revoked');
    // 教学点停课视图同时呈现有效与已撤销通知。
    const board = await app.query('/venues/north/suspensions');
    assert.deepEqual(board.map((s: { id: string; status: string }) => [s.id, s.status]),
        [['sus', 'notified'], ['sus-2', 'notified'], ['future-sus', 'revoked']]);
});
