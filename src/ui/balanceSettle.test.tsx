/**
 * 잔고 정산 — 실제 화면에서 확인한다.
 *
 * 도메인 함수(`settle`)만 보면 기준일이 맞는지까지는 알 수 있어도, 그 기준일이
 * 실제로 화면에 뜨는지 · 자료가 모자랄 때 확정 차액을 감추는지 · 자정을 넘긴 뒤
 * 적은 잔고에 어느 날짜가 박히는지는 알 수 없다. 여기서는 카드를 그대로 렌더링해
 * 사람이 누르는 순서대로 누른다.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newEntry, newMoney } from '../domain/entry';
import type { Account, Budget, Entry, Reserve } from '../domain/types';
import { CALC_ERROR, CALC_LOADING, CALC_READY, CALC_UNCONFIRMED, type CalcState } from './calcState';
import { DialogHost } from './Dialog';
import { TideBar } from './TideBar';

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const account = (over: Partial<Account> = {}): Account => ({
  id: 'a1', name: '주계좌', balanceMinor: 1_000_000, currency: 'KRW',
  asOf: '2026-09-01', checkedAt: '2026-09-01T09:00:00+09:00',
  order: 0, createdAt: '', updatedAt: '', ...over,
});

const expense = (amountMinor: number, startDate: string, title: string): Entry =>
  newEntry('money', {
    title, startDate,
    money: newMoney({ amountMinor }),
  });

function mount(props: {
  todayISO: string; accounts: Account[]; entries: Entry[]; tideFrom?: string | null;
  onSaveAccount: (a: Account) => void; budgets?: Budget[]; reserves?: Reserve[];
}) {
  return render(
    <DialogHost>
      <TideBar
        todayISO={props.todayISO}
        accounts={props.accounts}
        entries={props.entries}
        tideFrom={props.tideFrom}
        budgets={props.budgets}
        reserves={props.reserves}
        hasBalance
        onSaveAccount={props.onSaveAccount}
        collapsed={false}
        onToggleCollapsed={() => {}}
      />
    </DialogHost>,
  );
}

/** 큰 숫자를 눌러 편집을 열고 새 잔고를 적은 뒤 Enter. 사람이 하는 그대로다. */
function editBalance(text: string) {
  fireEvent.click(screen.getByLabelText(/^잔고 고치기/));
  const input = screen.getByLabelText('잔고 금액');
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

describe('자료가 모자랄 때', () => {
  it('확정 차액 대신 무엇이 빠졌는지 말하고 잔고만 바꾼다', async () => {
    const saved: Account[] = [];
    // 기준일 09-01 이 계산 구간 시작(09-05)보다 앞선다 → 그 사이 한 번짜리 지출이 없다.
    mount({
      todayISO: '2026-09-10',
      accounts: [account({ asOf: '2026-09-01', checkedAt: '2026-09-01T09:00:00+09:00' })],
      entries: [expense(50_000, '2026-09-20', '보험료')],
      tideFrom: '2026-09-05',
      onSaveAccount: (a) => saved.push(a),
    });

    editBalance('850000');

    await screen.findByText('정산 금액을 확정할 수 없습니다');
    const dlg = document.querySelector('.dlg')!;
    expect(dlg.textContent).toContain('01일');
    expect(dlg.textContent).toContain('05일');
    // 그럴듯하게 틀린 숫자를 내지 않는다 — 차액도 예정 목록도 적지 않는다.
    expect(dlg.textContent).not.toContain('차이');
    expect(dlg.textContent).not.toContain('예정대로면');
    expect(saved).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: '잔고만 바꾸기' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]?.balanceMinor).toBe(850_000);
  });

  it('취소하면 잔고도 바뀌지 않는다', async () => {
    const saved: Account[] = [];
    mount({
      todayISO: '2026-09-10',
      accounts: [account({ asOf: '2026-09-01' })],
      entries: [],
      tideFrom: '2026-09-05',
      onSaveAccount: (a) => saved.push(a),
    });

    editBalance('850000');
    await screen.findByText('정산 금액을 확정할 수 없습니다');
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByText('정산 금액을 확정할 수 없습니다')).toBeNull());
    expect(saved).toHaveLength(0);
  });
});

describe('자료가 충분할 때', () => {
  it('지나간 예정을 세어 차액을 낸다', async () => {
    const saved: Account[] = [];
    mount({
      todayISO: '2026-09-10',
      accounts: [account({ asOf: '2026-09-01', balanceMinor: 1_000_000 })],
      entries: [expense(100_000, '2026-09-05', '월세')],
      tideFrom: '2026-09-01',
      onSaveAccount: (a) => saved.push(a),
    });

    editBalance('850000');

    await screen.findByText('잔고 정산');
    const dlg = document.querySelector('.dlg')!;
    // 예정대로면 1,000,000 − 100,000 = 900,000. 실제 850,000 → −50,000.
    expect(dlg.textContent).toContain('900,000');
    expect(dlg.textContent).toContain('−50,000');
    expect(dlg.textContent).toContain('예정에 없던 지출');

    fireEvent.click(screen.getByRole('button', { name: '이 금액으로 정산' }));
    await waitFor(() => expect(saved).toHaveLength(1));
  });
});

describe('기준일', () => {
  it('한국 시간 아침에 적어도 어제로 밀리지 않는다', async () => {
    // 08:00 KST 는 UTC 로 전날 23:00 이다. 예전에는 checkedAt 을 UTC 로 잘라 하루가 밀렸다.
    vi.setSystemTime(new Date('2026-09-10T08:00:00+09:00'));
    const saved: Account[] = [];
    mount({
      todayISO: '2026-09-10',
      accounts: [account({ asOf: '2026-09-01', balanceMinor: 1_000_000 })],
      entries: [expense(100_000, '2026-09-05', '월세')],
      tideFrom: '2026-09-01',
      onSaveAccount: (a) => saved.push(a),
    });

    editBalance('850000');
    await screen.findByText('잔고 정산');
    fireEvent.click(screen.getByRole('button', { name: '이 금액으로 정산' }));
    await waitFor(() => expect(saved).toHaveLength(1));

    // 화면이 내려준 오늘이 그대로 기준일이 된다.
    expect(saved[0]?.asOf).toBe('2026-09-10');
  });

  it('저장한 기준일을 카드가 그대로 보여 준다', () => {
    mount({
      todayISO: '2026-09-10',
      accounts: [account({ asOf: '2026-09-08' })],
      entries: [],
      tideFrom: '2026-09-01',
      onSaveAccount: () => {},
    });
    expect(screen.getByText('잔고 2026-09-08 기준')).toBeTruthy();
  });
});

describe('계산용 자료의 상태에 따라', () => {
  const render0 = (calcState: CalcState) => render(
    <DialogHost>
      <TideBar
        todayISO="2026-09-10"
        accounts={[account()]}
        entries={[]}
        tideFrom="2026-09-01"
        calcState={calcState}
        hasBalance
        onSaveAccount={() => {}}
        collapsed={false}
        onToggleCollapsed={() => {}}
      />
    </DialogHost>,
  );

  it('아직 못 받았으면 0원을 그리지 않고 무엇을 기다리는지 적는다', () => {
    render0(CALC_LOADING);
    expect(screen.queryByLabelText(/^잔고 고치기/)).toBeNull();
    expect(screen.getByLabelText('며칠 버티나').textContent).toContain('불러오는 중');
  });

  it('조회가 실패하면 그 사실을 적는다 — 0원으로 감추지 않는다', () => {
    render0(CALC_ERROR);
    const card = screen.getByLabelText('며칠 버티나');
    expect(card.textContent).toContain('불러오지 못했습니다');
    expect(card.textContent).not.toContain('₩ 0');
  });

  it('캐시가 비어 있으면 "예정 없음" 으로 확정하지 않는다', () => {
    render0(CALC_UNCONFIRMED);
    const card = screen.getByLabelText('며칠 버티나');
    expect(card.textContent).toContain('가릴 수 없습니다');
    expect(screen.queryByLabelText(/^잔고 고치기/)).toBeNull();
  });

  it('캐시에 자료가 있으면 숫자는 내되 완전성 한계를 적는다', () => {
    // 오프라인에서 앱을 통째로 막지 않는다. 대신 무엇을 못 봤는지 말한다.
    render0({ kind: 'ready', fromCache: true, pending: false });
    const card = screen.getByLabelText('며칠 버티나');
    expect(within(card).getByLabelText(/^생활비 외 가용/)).toHaveTextContent('1,000,000');
    expect(card.textContent).toContain('이 기기에 저장된 자료 기준입니다');
  });

  it('서버가 아직 확인하지 않은 변경이 섞이면 그 사실을 적는다', () => {
    render0({ kind: 'ready', fromCache: false, pending: true });
    expect(screen.getByLabelText('며칠 버티나').textContent)
      .toContain('아직 서버가 확인하지 않은 변경');
  });

  it('확정 상태에서는 아무 말도 덧붙이지 않는다', () => {
    render0(CALC_READY);
    const card = screen.getByLabelText('며칠 버티나');
    expect(card.textContent).not.toContain('기기에 저장된 자료 기준');
    expect(card.textContent).not.toContain('아직 서버가 확인하지 않은');
  });
});

describe('계좌가 여럿일 때', () => {
  const two = () => [
    account({ id: 'a1', name: '주계좌', balanceMinor: 600_000, asOf: '2026-09-01',
      checkedAt: '2026-09-01T09:00:00+09:00' }),
    account({ id: 'a2', name: '비상금', balanceMinor: 400_000, asOf: '2026-09-01',
      checkedAt: '2026-09-01T10:00:00+09:00' }),
  ];

  it('계좌마다 줄이 있고 합계를 보여 준다 — 첫 계좌는 그 외 잔고, 나머지는 이름 그대로', () => {
    mount({ todayISO: '2026-09-10', accounts: two(), entries: [], tideFrom: '2026-09-01',
      onSaveAccount: () => {} });

    fireEvent.click(screen.getByLabelText(/^잔고 고치기/));
    const group = screen.getByRole('group', { name: '구획별 잔고' });
    expect(within(group).queryByRole('textbox', { name: /이름/ })).toBeNull(); // 이름을 손으로 적지 않는다
    expect((within(group).getByLabelText('그 외 잔고 금액') as HTMLInputElement).value).toBe('600000');
    expect((within(group).getByLabelText('비상금 금액') as HTMLInputElement).value).toBe('400000');
    expect(within(group).getByLabelText('잔고 합계 1,000,000원')).toBeInTheDocument();

    fireEvent.change(within(group).getByLabelText('비상금 금액'), { target: { value: '250000' } });
    expect(within(group).getByLabelText('잔고 합계 850,000원')).toBeInTheDocument();
  });

  it('저장하면 통장마다 제 금액이 같은 날로 적히고, 정산은 새 총액으로 한다', async () => {
    const saved: Account[] = [];
    mount({ todayISO: '2026-09-10', accounts: two(), entries: [expense(100_000, '2026-09-05', '월세')],
      tideFrom: '2026-09-01', onSaveAccount: (a) => saved.push(a) });

    fireEvent.click(screen.getByLabelText(/^잔고 고치기/));
    fireEvent.change(screen.getByLabelText('비상금 금액'), { target: { value: '250000' } });
    fireEvent.keyDown(screen.getByLabelText('그 외 잔고 금액'), { key: 'Enter' }); // 마지막 줄의 Enter 가 저장이다

    // 총액 1,000,000 − 월세 100,000 = 900,000 이 예정. 새 총액은 600,000 + 250,000.
    await screen.findByText('잔고 정산');
    const dlg = document.querySelector('.dlg')!;
    expect(dlg.textContent).toContain('900,000');
    expect(dlg.textContent).toContain('850,000');
    expect(dlg.textContent).toContain('−50,000');

    fireEvent.click(screen.getByRole('button', { name: '이 금액으로 정산' }));
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved.map((a) => [a.id, a.name, a.balanceMinor, a.asOf, a.link ?? null])).toEqual([
      ['a2', '비상금', 250_000, '2026-09-10', null],
      ['a1', '그 외 잔고', 600_000, '2026-09-10', null],
    ]);
  });

  it('첫 줄의 Enter 는 다음 통장 금액으로 옮긴다 — 저장하지 않는다', () => {
    const saved: Account[] = [];
    mount({ todayISO: '2026-09-10', accounts: two(), entries: [], tideFrom: '2026-09-01',
      onSaveAccount: (a) => saved.push(a) });
    fireEvent.click(screen.getByLabelText(/^잔고 고치기/));
    fireEvent.keyDown(screen.getByLabelText('비상금 금액'), { key: 'Enter' });
    expect(document.activeElement).toBe(screen.getByLabelText('그 외 잔고 금액'));
    expect(saved).toHaveLength(0);
  });

  it('기준일이 다르면 확정 차액 대신 왜인지 말하고, 저장하면 모든 통장을 같은 날로 맞춘다', async () => {
    const saved: Account[] = [];
    const mixed = [
      account({ id: 'a1', name: '주계좌', balanceMinor: 600_000, asOf: '2026-09-01',
        checkedAt: '2026-09-01T09:00:00+09:00' }),
      account({ id: 'a2', name: '비상금', balanceMinor: 400_000, asOf: '2026-09-07',
        checkedAt: '2026-09-07T09:00:00+09:00' }),
    ];
    mount({ todayISO: '2026-09-10', accounts: mixed, entries: [], tideFrom: '2026-09-01',
      onSaveAccount: (a) => saved.push(a) });

    expect(screen.getByText(/잔고 2곳 · 적은 날이 서로 다름/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/^잔고 고치기/));
    const input = screen.getByLabelText('그 외 잔고 금액');
    fireEvent.change(input, { target: { value: '700000' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await screen.findByText('정산 금액을 확정할 수 없습니다');
    const dlg = document.querySelector('.dlg')!;
    expect(dlg.textContent).toContain('마지막으로 적은 날이 다릅니다');
    expect(dlg.textContent).not.toContain('차이');

    fireEvent.click(screen.getByRole('button', { name: '잔고만 바꾸기' }));
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved.map((a) => [a.id, a.balanceMinor, a.asOf])).toEqual([
      ['a2', 400_000, '2026-09-10'], ['a1', 700_000, '2026-09-10'],
    ]);
  });
});

describe('구획마다 잔고 적기', () => {
  const budget = (over: Partial<Budget> = {}): Budget => ({
    id: 'b1', name: '꿀단지', startDate: '2026-09-01', endDate: '2026-09-30', amountMinor: 300_000,
    currency: 'KRW', color: null, createdAt: '', updatedAt: '', ...over,
  } as Budget);
  const reserve = (over: Partial<Reserve> = {}): Reserve => ({
    id: 'r1', name: '세이브', amountMinor: 200_000, currency: 'KRW', protected: true,
    targetMinor: null, targetDate: null, archivedAt: null, periodStart: null, periodEnd: null,
    createdAt: '', updatedAt: '', ...over,
  } as Reserve);

  it('생활비 · 세이브가 줄이 되고 그 외 잔고가 맨 아래 — 이름을 적지 않는다', () => {
    mount({ todayISO: '2026-09-10', accounts: [account()], entries: [], tideFrom: '2026-09-01',
      onSaveAccount: () => {}, budgets: [budget(), budget({ id: 'b0', name: '지난 생활비', startDate: '2026-08-01', endDate: '2026-08-31' })],
      reserves: [reserve(), reserve({ id: 'r9', name: '보관함', archivedAt: '2026-09-01T00:00:00Z' })] });
    fireEvent.click(screen.getByLabelText(/^잔고 고치기/));
    const group = screen.getByRole('group', { name: '구획별 잔고' });
    // 끝난 생활비 · 보관한 세이브는 줄이 없다.
    expect(within(group).getAllByRole('textbox').map((el) => el.getAttribute('aria-label')))
      .toEqual(['꿀단지 금액', '세이브 금액', '그 외 잔고 금액']);
    expect(group.textContent).toContain('생활비 · 남음 300,000');
    expect(group.textContent).toContain('세이브 · 확보 200,000');
    expect((within(group).getByLabelText('꿀단지 금액') as HTMLInputElement).value).toBe('');
    expect((within(group).getByLabelText('그 외 잔고 금액') as HTMLInputElement).value).toBe('1000000');
  });

  it('적은 구획은 그 구획에 묶인 잔고로 저장되고, 비워 둔 구획은 만들지 않는다', async () => {
    const saved: Account[] = [];
    mount({ todayISO: '2026-09-10', accounts: [account()], entries: [], tideFrom: '2026-09-01',
      onSaveAccount: (a) => saved.push(a), budgets: [budget()], reserves: [reserve()] });
    fireEvent.click(screen.getByLabelText(/^잔고 고치기/));
    fireEvent.change(screen.getByLabelText('꿀단지 금액'), { target: { value: '250000' } });
    fireEvent.change(screen.getByLabelText('그 외 잔고 금액'), { target: { value: '750000' } });
    expect(screen.getByLabelText('잔고 합계 1,000,000원')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    // 총액이 그대로이고 그 사이 예정도 없으니 조용히 저장된다.
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved[0]).toMatchObject({ name: '꿀단지', balanceMinor: 250_000, link: { kind: 'budget', id: 'b1' }, asOf: '2026-09-10', order: 0 });
    expect(saved[1]).toMatchObject({ id: 'a1', name: '그 외 잔고', balanceMinor: 750_000, link: null, order: 1 });
  });

  it('다시 열면 묶인 잔고가 그 구획 줄에 채워져 있다. 이미 있는 잔고를 비우면 저장하지 않는다', () => {
    const saved: Account[] = [];
    mount({ todayISO: '2026-09-10', tideFrom: '2026-09-01', entries: [], onSaveAccount: (a) => saved.push(a),
      accounts: [
        account({ id: 'x1', name: '옛 이름', balanceMinor: 150_000, link: { kind: 'reserve', id: 'r1' } }),
        account({ id: 'a1', balanceMinor: 850_000, order: 1 }),
      ],
      budgets: [budget()], reserves: [reserve({ name: '준비금' })] });
    fireEvent.click(screen.getByLabelText(/^잔고 고치기/));
    expect((screen.getByLabelText('준비금 금액') as HTMLInputElement).value).toBe('150000');
    fireEvent.change(screen.getByLabelText('준비금 금액'), { target: { value: '' } });
    expect(screen.getByRole('alert')).toHaveTextContent('준비금의 금액을 적어 주세요 (따로 없으면 0)');
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
    expect(saved).toHaveLength(0);
  });

  it('금액에 숫자가 아닌 글자가 섞이면 저장하지 않고 짚는다 — 글자를 버리고 읽지 않는다', () => {
    const saved: Account[] = [];
    mount({ todayISO: '2026-09-10', accounts: [account()], entries: [], tideFrom: '2026-09-01',
      onSaveAccount: (a) => saved.push(a), budgets: [budget()] });
    fireEvent.click(screen.getByLabelText(/^잔고 고치기/));
    fireEvent.change(screen.getByLabelText('꿀단지 금액'), { target: { value: '465400S' } });
    expect(screen.getByRole('alert')).toHaveTextContent('꿀단지의 금액에 숫자가 아닌 글자가 있습니다 (465400S)');
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
    expect(screen.getByLabelText('잔고 합계 없음')).toBeInTheDocument();
    // 쉼표 · ₩ · 원은 받는다.
    fireEvent.change(screen.getByLabelText('꿀단지 금액'), { target: { value: '₩ 465,400원' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('잔고 합계 1,465,400원')).toBeInTheDocument();
    expect(saved).toHaveLength(0);
  });

  it('구획이 없고 계좌가 하나면 지금처럼 금액 한 칸이다', () => {
    mount({ todayISO: '2026-09-10', accounts: [account()], entries: [], tideFrom: '2026-09-01', onSaveAccount: () => {} });
    fireEvent.click(screen.getByLabelText(/^잔고 고치기/));
    expect(screen.queryByRole('group', { name: '구획별 잔고' })).toBeNull();
    expect(screen.getByLabelText('잔고 금액')).toBeInTheDocument();
  });
});

describe('통화가 섞였을 때', () => {
  it('한도를 지어내지 않고 왜인지 적는다', () => {
    mount({
      todayISO: '2026-09-10',
      accounts: [
        account({ id: 'a1', name: '원화', balanceMinor: 1_000_000, currency: 'KRW' }),
        account({ id: 'a2', name: '달러', balanceMinor: 50_000, currency: 'USD' }),
      ],
      entries: [],
      tideFrom: '2026-09-01',
      onSaveAccount: () => {},
    });

    const card = screen.getByLabelText('며칠 버티나');
    expect(card.textContent).toContain('통화가 섞여 있습니다');
    expect(card.textContent).toContain('KRW · USD');
    expect(card.textContent).toContain('환율 변환을 하지 않으므로');
    // 최소 단위가 달라 더할 수 없다 — 합계를 그리지 않는다.
    expect(card.textContent).not.toContain('1,050,000');
  });

  it('그래도 잔고는 고칠 수 있다 — 막으면 빠져나올 수가 없다', () => {
    mount({
      todayISO: '2026-09-10',
      accounts: [
        account({ id: 'a1', name: '원화', currency: 'KRW' }),
        account({ id: 'a2', name: '달러', currency: 'USD' }),
      ],
      entries: [],
      tideFrom: '2026-09-01',
      onSaveAccount: () => {},
    });
    expect(screen.getByText(/잔고 2곳 · 2026-09-01 기준/)).toBeTruthy();
  });
});

describe('잔고 반영 목록', () => {
  it('같은 날 다시 적으면 고른 것을 그대로 둔다', async () => {
    const saved: Account[] = [];
    mount({
      todayISO: '2026-09-10',
      accounts: [account({ asOf: '2026-09-10', checkedAt: '2026-09-10T09:00:00+09:00', reflectedEntryIds: ['t1'] })],
      entries: [],
      onSaveAccount: (a) => saved.push(a),
    });
    editBalance('1000000');
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]?.reflectedEntryIds).toEqual(['t1']);
  });

  it('날이 바뀌면 비운다 — 그 목록은 앞 기준일의 것이다', async () => {
    const saved: Account[] = [];
    mount({
      todayISO: '2026-09-10',
      accounts: [account({ asOf: '2026-09-09', checkedAt: '2026-09-09T09:00:00+09:00', reflectedEntryIds: ['t1'] })],
      entries: [],
      onSaveAccount: (a) => saved.push(a),
    });
    editBalance('1000000');
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]?.reflectedEntryIds).toEqual([]);
    expect(saved[0]?.asOf).toBe('2026-09-10');
  });
});

describe('오늘 거래 — 잔고에 이미 빠져 있는 것 고르기', () => {
  const coffee = newEntry('money', {
    id: 'c1', title: '커피', startDate: '2026-09-10',
    money: newMoney({ status: 'actual', amountMinor: 5_000 }),
  });
  const lunch = newEntry('money', {
    id: 'c2', title: '점심', startDate: '2026-09-10',
    money: newMoney({ status: 'actual', amountMinor: 12_000 }),
  });

  it('새 거래는 기본으로 고르지 않는다 — 고르지 않으면 한도에서 뺀다', async () => {
    const saved: Account[] = [];
    mount({
      todayISO: '2026-09-10',
      accounts: [account({ asOf: '2026-09-10', checkedAt: '2026-09-10T09:00:00+09:00' })],
      entries: [coffee],
      onSaveAccount: (a) => saved.push(a),
    });
    // 한도는 잔고 − 아직 반영 안 된 커피.
    expect(screen.getByLabelText(/^생활비 외 가용/)).toHaveTextContent('995,000');
    fireEvent.click(screen.getByLabelText(/^잔고 고치기/));
    const box = screen.getByRole('checkbox', { name: /커피/ });
    expect(box).not.toBeChecked();
    fireEvent.change(screen.getByLabelText('잔고 금액'), { target: { value: '995000' } });
    // 목록이 있으면 칸을 벗어나도 저장하지 않는다 — 목록을 누르려면 칸을 벗어나야 한다.
    fireEvent.blur(screen.getByLabelText('잔고 금액'));
    expect(saved).toHaveLength(0);
    fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    // 커피가 이번에 잔고 안으로 들어간다. 정산은 그것을 근거로 적고, 차이는 0 이다.
    await screen.findByText('잔고 정산');
    const dlg = document.querySelector('.dlg')!;
    expect(dlg.textContent).toContain('커피');
    expect(dlg.textContent).toContain('차이 0');
    fireEvent.click(screen.getByRole('button', { name: '이 금액으로 정산' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]?.reflectedEntryIds).toEqual(['c1']);
  });

  it('전체 선택 · 해제가 된다', () => {
    mount({
      todayISO: '2026-09-10',
      accounts: [account({ asOf: '2026-09-10', checkedAt: '2026-09-10T09:00:00+09:00' })],
      entries: [coffee, lunch],
      onSaveAccount: () => {},
    });
    fireEvent.click(screen.getByLabelText(/^잔고 고치기/));
    fireEvent.click(screen.getByRole('button', { name: '전체 선택' }));
    expect(screen.getByRole('checkbox', { name: /커피/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /점심/ })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '전체 해제' }));
    expect(screen.getByRole('checkbox', { name: /커피/ })).not.toBeChecked();
  });

  it('같은 날 이미 고른 것은 골라진 채로 열린다 — 이중 차감이 없다', () => {
    mount({
      todayISO: '2026-09-10',
      accounts: [account({
        balanceMinor: 995_000, asOf: '2026-09-10', checkedAt: '2026-09-10T09:00:00+09:00', reflectedEntryIds: ['c1'],
      })],
      entries: [coffee],
      onSaveAccount: () => {},
    });
    // 이미 잔고에 들어 있는 커피를 또 빼지 않는다.
    expect(screen.getByLabelText(/^생활비 외 가용/)).toHaveTextContent('995,000');
    fireEvent.click(screen.getByLabelText(/^잔고 고치기/));
    expect(screen.getByRole('checkbox', { name: /커피/ })).toBeChecked();
  });

  it('계좌를 정한 거래는 그 계좌의 반영 목록에, 정하지 않은 거래는 그 외 잔고에 담는다', async () => {
    const saved: Account[] = [];
    const other = newEntry('money', {
      id: 'c3', title: '택시', startDate: '2026-09-10',
      money: newMoney({ status: 'actual', amountMinor: 9_000, accountId: 'a2' }),
    });
    mount({
      todayISO: '2026-09-10',
      accounts: [
        account({ asOf: '2026-09-10', checkedAt: '2026-09-10T09:00:00+09:00' }),
        account({ id: 'a2', name: '부계좌', asOf: '2026-09-10', checkedAt: '2026-09-10T08:00:00+09:00' }),
      ],
      entries: [coffee, other],
      onSaveAccount: (a) => saved.push(a),
    });
    fireEvent.click(screen.getByLabelText(/^잔고 고치기/));
    fireEvent.click(screen.getByRole('checkbox', { name: /커피/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /택시/ }));
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    // 두 거래가 이미 잔고에 들어 있다고 고르면, 잔고를 그대로 둔 만큼 예정보다 남은 것으로 정산된다.
    fireEvent.click(await screen.findByRole('button', { name: '이 금액으로 정산' }));
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved.find((a) => a.id === 'a1')?.reflectedEntryIds).toEqual([coffee.id]);
    expect(saved.find((a) => a.id === 'a2')?.reflectedEntryIds).toEqual(['c3']);
  });
});
