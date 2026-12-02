/**
 * 잔고 맞춤 — 잔고 편집에서 생활비 · 세이브 줄에 적은 금액을 그 날의 남은 돈으로 믿는다.
 *
 * 사용자 화면에서 본 숫자 그대로다. 장부로는 생활비 419,100 · 꿀단지 204,000 이 남았는데, 잔고에는
 * 465,400 · 192,645 를 적었다(수수료 같은 작은 차이가 쌓였다). 적은 잔고가 확정값이므로
 * 쓸 수 있는 돈은 구획에 묶이지 않은 돈(그 외 잔고 436,130)과 같아야 한다.
 */
import { describe, expect, it } from 'vitest';
import { budgetState, newBudget, newReserve, pocketSegments, reserveRemaining, withBalanceAnchors } from './budget';
import { newEntry, newMoney } from './entry';
import { limitOn, unsettledAfter } from './tide';
import type { Account, Budget, Entry, MoneyFields } from './types';

const TODAY = '2026-11-30';

const acct = (id: string, balanceMinor: number, link: Account['link'] = null): Account => ({
  id, name: id, balanceMinor, currency: 'KRW', asOf: TODAY, checkedAt: `${TODAY}T09:00:00+09:00`,
  reflectedEntryIds: [], link, order: 0, createdAt: '', updatedAt: '',
});
const spend = (id: string, amountMinor: number, budgetId: string, date: string, m: Partial<MoneyFields> = {}): Entry =>
  newEntry('money', { id, title: id, startDate: date, money: newMoney({ status: 'actual', type: 'expense', amountMinor, budgetId, ...m }) });

const living = newBudget({ id: 'b1', name: '생활비', startDate: '2026-11-25', endDate: '2026-12-24', amountMinor: 500_000 });
const honey = newBudget({ id: 'b2', name: '꿀단지', startDate: '2026-11-25', endDate: '2026-12-24', amountMinor: 500_000 });
const save = newReserve({ id: 'r1', name: '세이브', amountMinor: 1_000_000 });
const ready = newReserve({ id: 'r2', name: '준비금', amountMinor: 2_000_000 });

// 장부: 생활비 80,900 · 꿀단지 296,000 을 썼고(모두 잔고에 반영된 지난 날), 준비금에서 114,000 을 썼다.
const entries: Entry[] = [
  spend('e1', 80_900, 'b1', '2026-11-26'),
  spend('e2', 296_000, 'b2', '2026-11-27'),
];
const reserveLinked: Entry[] = [
  newEntry('money', { id: 'e3', title: 'e3', startDate: '2026-11-28', money: newMoney({ status: 'actual', type: 'expense', amountMinor: 114_000, reserveId: 'r2' }) }),
];
const accounts: Account[] = [
  acct('x1', 465_400, { kind: 'budget', id: 'b1' }),
  acct('x2', 192_645, { kind: 'budget', id: 'b2' }),
  acct('x3', 1_000_000, { kind: 'reserve', id: 'r1' }),
  acct('x4', 1_886_000, { kind: 'reserve', id: 'r2' }),
  acct('x5', 436_130),
];
const usage = new Map([['r2', 114_000]]);

function anchored(es: Entry[] = entries, accs: Account[] = accounts) {
  return withBalanceAnchors([living, honey], [save, ready], accs, es, reserveLinked, unsettledAfter(accs, TODAY));
}

describe('잔고 맞춤', () => {
  it('생활비 · 세이브의 남은 돈이 잔고에 적은 금액이 된다 — 장부와의 차이는 맞춤으로 남는다', () => {
    const { budgets, reserves } = anchored();
    const st = budgets.map((b) => budgetState(b, entries, undefined, { accounts, today: TODAY }));
    expect(st.map((s) => s.remainingMinor)).toEqual([465_400, 192_645]);
    expect(budgets.map((b) => b.balanceAdjust?.minor)).toEqual([46_300, -11_355]);
    expect(reserves.map((r) => reserveRemaining(r, usage))).toEqual([1_000_000, 1_886_000]);
    // 원본 금액은 그대로다 — 예산 500,000 · 확보 2,000,000.
    expect(budgets.map((b) => b.amountMinor)).toEqual([500_000, 500_000]);
    expect(reserves[1]!.amountMinor).toBe(2_000_000);
  });

  it('쓸 수 있는 돈 = 그 외 잔고', () => {
    const { budgets, reserves } = anchored();
    expect(limitOn(accounts, entries, TODAY, TODAY, { budgets, reserves, reserveUsage: usage })).toBe(436_130);
  });

  it('맞추지 않으면 예전 숫자(장부 기준) 그대로다', () => {
    const plain = accounts.map((a) => ({ ...a, link: null }));
    const { budgets, reserves } = anchored(entries, plain);
    expect(budgets.every((b) => !b.balanceAdjust)).toBe(true);
    expect(limitOn(plain, entries, TODAY, TODAY, { budgets, reserves, reserveUsage: usage })).toBe(471_075);
  });

  it('그 뒤 생활비에서 쓰면 남은 돈만 줄고 쓸 수 있는 돈은 그대로다', () => {
    const more = [...entries, spend('lunch', 10_000, 'b1', '2026-12-01')];
    const { budgets, reserves } = anchored(more);
    expect(budgetState(budgets[0]!, more, undefined, { accounts, today: TODAY }).remainingMinor).toBe(455_400);
    expect(limitOn(accounts, more, '2026-12-01', TODAY, { budgets, reserves, reserveUsage: usage })).toBe(436_130);
  });

  it('다시 잔고를 적으면(점심이 빠진 뒤) 같은 숫자로 이어진다', () => {
    const more = [...entries, spend('lunch', 10_000, 'b1', '2026-12-01')];
    const next = accounts.map((a) => (a.id === 'x1'
      ? { ...a, balanceMinor: 455_400, asOf: '2026-12-02' } : { ...a, asOf: '2026-12-02' }));
    const { budgets } = withBalanceAnchors([living, honey], [save, ready], next, more, reserveLinked, unsettledAfter(next, '2026-12-02'));
    expect(budgetState(budgets[0]!, more, undefined, { accounts: next, today: '2026-12-02' }).remainingMinor).toBe(455_400);
    expect(budgets[0]!.balanceAdjust?.minor).toBe(46_300);
  });

  it('달력 막대: 잔고를 적은 날 앞은 장부, 그 날부터는 적은 금액', () => {
    const { budgets } = anchored();
    const segs = pocketSegments(budgets[0]!, entries, TODAY);
    expect(segs.find((s) => s.start <= '2026-11-27' && s.end >= '2026-11-27')!.remainingMinor).toBe(419_100);
    expect(segs.find((s) => s.start <= TODAY && s.end >= TODAY)!.remainingMinor).toBe(465_400);
  });

  it('생활비 기간 밖에 적은 잔고는 맞추지 않는다', () => {
    const later: Budget = { ...living, startDate: '2026-12-25', endDate: '2027-01-24' };
    const { budgets } = withBalanceAnchors([later], [], accounts, entries, [], unsettledAfter(accounts, TODAY));
    expect(budgets[0]!.balanceAdjust ?? null).toBeNull();
  });
});
