import assert from 'node:assert/strict';
import test from 'node:test';
import { classEnd, classStart, fixture, slot } from './support.js';

test('停课保护与接续凭据在服务重启后完整保留，通知重放仍只一次', async t => {
    const app = await fixture(t);
    await app.defaults();
    await app.command('/lessons', slot);
    await app.sell('pack', 'a', 40, day3000());
    await app.enroll('seat', 'a', 'one', 'pack');
    await app.command('/venues/north/suspensions', {
        id: 'sus', notice: 'N-PERSIST', from: classStart, to: classEnd, reason: '持久化演练',
    });
    const before = await app.command('/lessons/one/suspension', {
        suspension: 'sus', expected: (await app.query('/lessons/one/roster')).revision,
    });
    assert.equal(before.protections[0], 'seat-protection');
    await app.restart();
    const protections = await app.query('/learners/a/protections');
    assert.equal(protections.length, 1);
    assert.equal(protections[0].id, 'seat-protection');
    assert.equal(protections[0].initial, 20);
    const suspensions = await app.query('/venues/north/suspensions');
    assert.equal(suspensions[0].notice, 'N-PERSIST');
    assert.equal(suspensions[0].status, 'notified');
    // 重启后同一通知重放仍然幂等。
    const replay = await app.command('/venues/north/suspensions', {
        id: 'sus', notice: 'N-PERSIST', from: classStart, to: classEnd, reason: '持久化演练',
    });
    assert.equal(replay.replayed, true);
    assert.equal((await app.query('/venues/north/suspensions')).length, 1);
    const itinerary = await app.query('/learners/a/itinerary');
    const row = itinerary.calendar.find((r: { booking: string }) => r.booking === 'seat');
    assert.equal(row.invoiceReason, 'protected_stop');
    assert.equal(row.disposition, 'suspension:sus');
    const reconcile = await app.query('/finance/reconcile', 'finance');
    assert.equal(reconcile.ok, true);
});

function day3000() {
    return classStart + 3000;
}
