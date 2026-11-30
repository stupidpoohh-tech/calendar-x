/**
 * 잔고 편집. 카드가 아니라 부품이다.
 *
 * 잔고를 독립 카드로 세우면 한도와 같은 금액일 때 같은 숫자가 두 번(오늘 카드까지
 * 치면 세 번) 뜬다. 예정된 입출금이 없는 구간에서는 한도가 곧 잔고라 늘 겹친다.
 * 그래서 화면에 잔고 금액을 따로 적지 않는다 — 큰 숫자 하나를 눌러 고치고,
 * 그 아래에는 "언제 적은 값인지" 만 남긴다.
 *
 * 이 파일은 그 편집 상태(useBalanceEditor)와 두 조각(입력칸·기준 줄)만 내놓는다.
 * 어떤 숫자를 눌러 편집을 여는지는 카드가 정한다.
 */
import { useRef, useState, type KeyboardEvent } from 'react';
import { activeReserves, budgetEnded, budgetState, reserveRemaining } from '../domain/budget';
import { DEFAULT_CURRENCY } from '../domain/constants';
import { fmtDayShort, todayISO as domainToday } from '../domain/date';
import { uid } from '../domain/entry';
import { formatAmount, formatSigned, minorToInput, parseAmountToMinor } from '../domain/money';
import { reflectableOn } from '../domain/ledger';
import { settle, summarize, type Settlement } from '../domain/tide';
import type { Account, AccountLink, Budget, Entry, Reserve } from '../domain/types';
import { useDialog } from './Dialog';
import { Icon } from './Icon';
import { isComposingEnter } from './ime';

/** 구획에 묶이지 않은 돈의 줄 이름. */
export const OTHER_BALANCE = '그 외 잔고';

/**
 * 편집 줄 하나 — 잔고를 적는 구획 하나(생활비 · 세이브 하나, 또는 그 외 잔고). 저장하면 계좌 하나가 된다.
 * 이미 있는 계좌면 `accountId` 가 있고, 아직 적은 적 없는 구획이면 null 이다.
 */
export interface BalanceRow {
  key: string;
  accountId: string | null;
  /** 가리키는 구획. null 이면 그 외 잔고(또는 예전에 이름으로 적은 통장). */
  link: AccountLink | null;
  /** 화면에 적는 이름. 구획이면 그 구획의 지금 이름이다 — 사용자가 따로 적지 않는다. */
  label: string;
  /** 구획 쪽 참고 숫자(예: '남음 419,100'). 잔고가 아니다. */
  hint: string | null;
  text: string;
}

/** 잔고 줄을 구획에서 만들 때 쓰는 자료. 없으면 계좌만으로 줄을 만든다(예전과 같다). */
export interface BalanceDivisions {
  budgets: readonly Budget[];
  reserves: readonly Reserve[];
  reserveUsage: ReadonlyMap<string, number>;
}

export interface BalanceEditor {
  /** 대표 계좌(목록의 첫 번째). 계좌가 없으면 null (첫 입력). '… 기준' 한 줄이 쓴다. */
  primary: Account | null;
  accounts: readonly Account[];
  editing: boolean;
  /**
   * 구획마다 한 줄 — 진행 중인 생활비 · 보관하지 않은 세이브, 그리고 맨 아래 그 외 잔고. 줄마다 그 돈이 지금
   * 얼마 있는지 적고 합계는 화면이 더한다. 예전에는 통장 이름을 손으로 적었다(사용자 지적 — 이미 나눠 둔 구획이 있다).
   */
  rows: readonly BalanceRow[];
  setRowText: (key: string, s: string) => void;
  /** 줄 금액의 합. 하나라도 금액을 읽을 수 없으면 null. */
  total: number | null;
  /** 저장하지 못하는 이유(금액을 읽을 수 없는 줄). 없으면 null. */
  problem: string | null;
  start: () => void;
  cancel: () => void;
  commit: () => void;
  /**
   * 오늘 적은 실제 거래 가운데 이 잔고들에 들어 있을 수 있는 것.
   *
   * 잔고를 오늘 적으면 오늘 거래가 그 숫자에 **이미 들어 있는지** 날짜로는 알 수 없다 —
   * 오전 커피를 오후에 적을 수 있다. 그래서 사용자가 고른다. 새 거래는 기본으로 고르지
   * 않는다(고르지 않은 것은 아직 잔고 밖으로 보고 한도에서 뺀다 — 덜 쓸 수 있다고 말하는
   * 쪽이 덜 위험하다). 같은 날 이미 골라 둔 것은 그대로 남는다.
   */
  candidates: Entry[];
  reflected: ReadonlySet<string>;
  toggleReflected: (id: string) => void;
  setAllReflected: (on: boolean) => void;
}

const linkKey = (l: AccountLink) => `${l.kind}:${l.id}`;

/**
 * 숫자 · 쉼표 · 공백 · ₩ · 원 · 앞의 − 만 받는다. `parseAmountToMinor` 는 다른 글자를 조용히 버려
 * `465400S` 를 465,400 으로 읽었다 — 오타가 그대로 잔고가 되지 않게 여기서 먼저 막는다.
 */
const AMOUNT_TEXT = /^\s*[-−]?\s*₩?\s*[0-9][0-9,\s]*\s*원?\s*$/;
const wellFormed = (r: BalanceRow) => AMOUNT_TEXT.test(r.text);

/** 줄의 금액. 비어 있거나 숫자가 아닌 글자가 섞이면 '없음' — 0원이나 글자를 뺀 값으로 넘겨짚지 않는다. */
const amountOf = (r: BalanceRow): number | null =>
  (r.text.trim() === '' || !wellFormed(r) ? null : parseAmountToMinor(r.text.replace('−', '-')));

/**
 * 줄을 만든다. 순서는 생활비(시작일 순) → 세이브 → 끝났거나 보관 · 삭제된 구획에 묶인 잔고 → 그 외 잔고.
 * 계좌는 하나도 빠뜨리지 않는다 — 줄이 없는 계좌는 저장에서도 빠져 확인 잔고가 조용히 바뀐다.
 */
export function balanceRowsOf(
  accounts: readonly Account[], entries: readonly Entry[], today: string, divisions?: BalanceDivisions,
): BalanceRow[] {
  const byLink = new Map<string, Account>();
  for (const a of accounts) if (a.link && !byLink.has(linkKey(a.link))) byLink.set(linkKey(a.link), a);
  const used = new Set<string>();
  const rowFor = (link: AccountLink, label: string, hint: string | null): BalanceRow => {
    const a = byLink.get(linkKey(link));
    if (a) used.add(a.id);
    return {
      key: a?.id ?? `${link.kind}-${link.id}`, accountId: a?.id ?? null, link, label, hint,
      text: a ? minorToInput(a.balanceMinor, a.currency) : '',
    };
  };
  const rows: BalanceRow[] = [];
  if (divisions) {
    const live = [...divisions.budgets].filter((b) => !budgetEnded(b, today))
      .sort((x, y) => x.startDate.localeCompare(y.startDate));
    for (const b of live) {
      const st = budgetState(b, entries, undefined, { accounts, today });
      const hint = st.overspentMinor > 0 ? `초과 ${formatAmount(st.overspentMinor)}` : `남음 ${formatAmount(st.remainingMinor)}`;
      rows.push(rowFor({ kind: 'budget', id: b.id }, b.name.trim() || '생활비', `생활비 · ${hint}`));
    }
    for (const r of activeReserves(divisions.reserves)) {
      const usedMinor = divisions.reserveUsage.get(r.id) ?? 0;
      const hint = usedMinor > 0 || r.periodStart || r.balanceAdjust?.minor
        ? `남음 ${formatAmount(reserveRemaining(r, divisions.reserveUsage))} / ${formatAmount(r.amountMinor)}`
        : `확보 ${formatAmount(r.amountMinor)}`;
      rows.push(rowFor({ kind: 'reserve', id: r.id }, r.name.trim() || '세이브', `세이브 · ${hint}`));
    }
  }
  const rest = accounts.filter((a) => !used.has(a.id));
  // 구획에 묶였지만 그 구획이 지금 목록에 없는 잔고(끝난 생활비 · 보관한 세이브 등). 돈은 아직 있을 수 있다.
  for (const a of rest.filter((x) => x.link)) {
    rows.push({ key: a.id, accountId: a.id, link: a.link ?? null, label: a.name, hint: '끝났거나 보관한 구획', text: minorToInput(a.balanceMinor, a.currency) });
  }
  const loose = rest.filter((x) => !x.link);
  // 묶이지 않은 계좌 가운데 첫째가 그 외 잔고다(예전의 '주계좌'). 나머지는 예전에 이름으로 적은 통장 — 이름 그대로 둔다.
  const [other, ...named] = loose;
  for (const a of named) {
    rows.push({ key: a.id, accountId: a.id, link: null, label: a.name, hint: null, text: minorToInput(a.balanceMinor, a.currency) });
  }
  rows.push(other
    ? { key: other.id, accountId: other.id, link: null, label: OTHER_BALANCE, hint: null, text: minorToInput(other.balanceMinor, other.currency) }
    : { key: uid(), accountId: null, link: null, label: OTHER_BALANCE, hint: null, text: '' });
  return rows;
}

export function useBalanceEditor(
  accounts: readonly Account[],
  entries: readonly Entry[],
  onSave: (a: Account) => void,
  /** `entries` 가 덮는 가장 이른 날. 기준일이 이보다 앞서면 정산 금액을 확정할 수 없다. */
  coveredFrom?: string | null,
  /** 오늘. 자정을 넘긴 뒤 저장해도 어제 날짜로 적히지 않도록 위에서 받는다. */
  todayISO?: string,
  /** 생활비 · 세이브. 있으면 줄을 구획마다 만든다. */
  divisions?: BalanceDivisions,
): BalanceEditor {
  /*
    편집은 **잔고 전부를 한 번에** 한다 — 구획마다 그 돈이 지금 얼마 있는지 적고, 저장하면 모든 계좌가 같은 날 ·
    같은 시각으로 적힌다. 정산은 줄의 합(새 총액)을 그 구간의 예정과 견준다. 같은 날 함께 적으므로 "계좌마다 적은
    날이 달라 차액을 못 낸다"(`Settlement.reason === 'accounts'`)가 이 저장 뒤로는 생기지 않는다.

    구획에 묶인 계좌는 그 구획을 가리키기만 한다(`Account.link`). 생활비 예산 · 세이브 확보액은 그대로이고, 확인
    잔고는 모든 계좌의 합이다 — 어느 줄에 적든 합이 같으면 계산이 같다.
  */
  const primary = accounts[0] ?? null;
  const [editing, setEditing] = useState(false);
  const [rows, setRows] = useState<readonly BalanceRow[]>([]);
  const [reflected, setReflected] = useState<ReadonlySet<string>>(new Set());
  const dialog = useDialog();
  const dayNow = todayISO ?? domainToday();

  // 오늘 거래 가운데 어느 계좌에든 들어 있을 수 있는 것 — 계좌마다 고를 수 있는 것을 합친다(겹치면 한 번).
  const seenCand = new Set<string>();
  const candidates = accounts.flatMap((a) => reflectableOn(a, accounts, entries, dayNow))
    .filter((e) => (seenCand.has(e.id) ? false : (seenCand.add(e.id), true)));

  /** 같은 날 이미 골라 둔 것만 살린다. 날이 바뀌면 앞 기준일의 목록은 뜻이 없다. */
  const initialReflected = (): ReadonlySet<string> => {
    const ok = new Set(candidates.map((e) => e.id));
    return new Set(accounts.filter((a) => a.asOf === dayNow)
      .flatMap((a) => a.reflectedEntryIds ?? []).filter((id) => ok.has(id)));
  };

  const start = () => {
    setRows(balanceRowsOf(accounts, entries, dayNow, divisions));
    setReflected(initialReflected());
    setEditing(true);
  };

  const setRowText = (key: string, text: string) =>
    setRows((cur) => cur.map((r) => (r.key === key ? { ...r, text } : r)));

  // 아직 적은 적 없는 구획을 비워 두면 없는 줄로 본다 — 모든 구획이 따로 돈을 갖고 있지는 않다.
  // 이미 있는 계좌는 비울 수 없다(비우면 그 잔고가 합에서 빠진다). 따로 없으면 0 을 적는다.
  const live = rows.filter((r) => r.accountId !== null || r.text.trim() !== '');
  const typo = live.filter((r) => r.text.trim() !== '' && !wellFormed(r));
  const bad = live.filter((r) => r.text.trim() === '');
  const problem = typo.length > 0
    ? `${typo.map((r) => r.label).join(' · ')}의 금액에 숫자가 아닌 글자가 있습니다 (${typo.map((r) => r.text.trim()).join(' · ')}).`
    : bad.length > 0
      ? `${bad.map((r) => r.label).join(' · ')}의 금액을 적어 주세요${bad.some((r) => r.accountId) ? ' (따로 없으면 0)' : ''}.`
      : rows.length > 0 && live.length === 0 ? '잔고를 한 곳 이상 적어 주세요.' : null;
  const total = problem ? null : live.reduce((t, r) => t + (amountOf(r) ?? 0), 0);

  const toggleReflected = (id: string) => setReflected((cur) => {
    const next = new Set(cur);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const setAllReflected = (on: boolean) => setReflected(on ? new Set(candidates.map((e) => e.id)) : new Set());

  /**
   * 잔고를 갈아엎는 순간이 정산이다. 예정된 것과 실제 잔고 사이 차이(diff)를
   * 사용자에게 알린 뒤 저장한다. 이 한 순간이 "과거 지출을 입력하지 않는다"의
   * 반대편 — 그 사이 실제로 쓴 돈을 여기서 청산한다.
   */
  const commit = () => {
    if (problem || live.length === 0) return;
    // prop 이 없으면(테스트 등) 그 순간에 잰다. 화면에서는 언제나 위에서 내려온다.
    const today = todayISO ?? domainToday();
    setEditing(false);

    const now = new Date().toISOString();
    const currency = primary?.currency ?? DEFAULT_CURRENCY;
    const ids = live.map((r) => r.accountId ?? r.key);
    const otherRow = live.find((r) => r.label === OTHER_BALANCE && !r.link);
    const fallback = otherRow ? (otherRow.accountId ?? otherRow.key) : ids[0]!;
    /*
      오늘 거래 중 "이미 잔고에 들어 있다" 고 고른 것을 계좌에 나눠 담는다. 계좌를 정한 거래는 그 계좌에,
      정하지 않은 거래는 그 외 잔고에(없으면 첫 계좌에) — 한 계좌의 반영 목록에 있으면 그 계좌의 것으로 판정된다
      (`balanceInclusion`). 여러 계좌에 같은 id 를 넣지 않는다.
    */
    const ownerOf = (e: Entry): string => {
      const own = e.money?.accountId;
      return own && ids.includes(own) ? own : fallback;
    };
    const chosen = candidates.filter((e) => reflected.has(e.id));

    const next: Account[] = live.map((r, i) => {
      const prev = r.accountId ? accounts.find((a) => a.id === r.accountId) : undefined;
      const id = r.accountId ?? r.key;
      return {
        id,
        name: r.label,
        link: r.link,
        balanceMinor: amountOf(r) ?? 0,
        currency: prev?.currency ?? currency,
        // 잔고를 고친 날·시각이 tide 계산의 기준점이다. 시각까지 남겨야
        // 하루 안에 두 번 갈아엎을 때도 정산이 순서대로 잡힌다.
        asOf: today,
        checkedAt: now,
        reflectedEntryIds: [
          ...chosen.filter((e) => ownerOf(e) === id).map((e) => e.id),
          // 목록에 없는 거래(이 화면이 아직 못 받았거나 다른 기기에서 적은 것)는 판정할 수
          // 없으므로 같은 날 골라 둔 상태를 그대로 둔다. 지우면 그 거래가 한도에서 또 빠진다.
          ...(prev?.asOf === today
            ? (prev.reflectedEntryIds ?? []).filter((x) => !entries.some((e) => e.id === x))
            : []),
        ],
        order: i,
        createdAt: prev?.createdAt || now,
        updatedAt: now,
      };
    });
    const saveAll = () => { for (const a of next) onSave(a); };

    // 이전 잔고가 없으면 정산할 것도 없다 — 첫 입력.
    if (accounts.length === 0) { saveAll(); return; }

    // 편집에서 빠진 계좌는 없다(모든 계좌가 줄이 되고, 이미 있는 계좌는 비울 수 없다). 새 총액은 줄의 합이다.
    const newTotal = total ?? 0;
    const multi = next.length > 1;
    const r = settle(accounts, entries, newTotal, today, coveredFrom, next);
    const items = summarize(r.passed);

    // 정산할 예정도 없고 diff 도 0 이면 조용히 저장.
    if (r.complete && r.passed.length === 0 && r.diff === 0) { saveAll(); return; }

    /*
      확정 차액을 낼 수 없는 경우. 그럴듯하게 틀린 숫자를 내느니 무엇이 모자란지
      말하고 잔고만 갱신한다.
    */
    if (!r.complete) {
      void (async () => {
        const ok = await dialog.confirm({
          title: '정산 금액을 확정할 수 없습니다',
          body: <SettleGap settlement={r} />,
          confirmLabel: '잔고만 바꾸기',
        });
        if (ok) saveAll();
      })();
      return;
    }

    void (async () => {
      const ok = await dialog.confirm({
        title: '잔고 정산',
        body: (
          <div className="settle">
            <p>
              <b>{fmtDayShort(r.since)}</b> 이후 예정대로면 <b className="num">₩ {formatAmount(r.expected)}</b>이어야 합니다.
            </p>
            {items.length > 0 && (
              <ul className="settle-list">
                {items.map((it) => (
                  <li key={it.key}>
                    <span className="num">{fmtDayShort(it.from)}</span>
                    <span>{it.entry.title || it.entry.money?.type}</span>
                    <span className="num">
                      {formatSigned((it.entry.money && it.entry.money.type === 'income' ? 1 : -1) * it.amountMinor)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="settle-diff">
              {/* 잔고가 여럿이면 정산의 기준은 총액이다. */}
              {multi ? '새 총액' : '새로 적은'} <b className="num">₩ {formatAmount(newTotal)}</b>과
              <b className={'num ' + (r.diff < 0 ? 'minus' : r.diff > 0 ? 'plus' : '')}>
                {' '}차이 {formatSigned(r.diff)}
              </b>
              {r.diff < 0 ? ' — 예정에 없던 지출이 있었네요.' : r.diff > 0 ? ' — 예정보다 남았어요.' : ''}
            </p>
          </div>
        ),
        confirmLabel: '이 금액으로 정산',
      });
      if (ok) saveAll();
    })();
  };

  return {
    primary, accounts,
    editing, rows, setRowText, total, problem,
    start, cancel: () => setEditing(false), commit,
    candidates, reflected, toggleReflected, setAllReflected,
  };
}

/** 확정 차액을 낼 수 없는 이유. 갈래마다 다른 말을 한다. */
function SettleGap({ settlement: r }: { settlement: Settlement }) {
  if (r.reason === 'unassigned') {
    return (
      <div className="settle">
        <p>어느 계좌의 것인지 알 수 없는 실제 거래가 <b>{r.detail.length}건</b> 있습니다.</p>
        <p className="dlg-note">
          계좌마다 잔고를 적은 날이 달라, 그 거래가 잔고에 이미 들어 있는지 가를 수
          없습니다. 넘겨짚은 차액은 그 금액만큼 틀립니다. 지금은 잔고만 바꿔 둘까요?
        </p>
      </div>
    );
  }

  if (r.reason === 'currency') {
    return (
      <div className="settle">
        <p>통화가 섞여 있습니다 — <b>{r.detail.join(' · ')}</b>.</p>
        <p className="dlg-note">
          이 앱은 <b>한 번에 한 통화</b>만 다룹니다. 환율 변환을 하지 않으므로 서로 다른
          통화의 금액을 더하지 않습니다. 잔고만 새 금액으로 바꿔 둘까요?
        </p>
      </div>
    );
  }

  if (r.reason === 'accounts') {
    return (
      <div className="settle">
        <p>
          계좌마다 마지막으로 적은 날이 다릅니다 —{' '}
          <b>{r.detail.map((d) => fmtDayShort(d)).join(' · ')}</b>.
        </p>
        <p className="dlg-note">
          정산은 총액 하나를 그 구간의 예정과 비교하는 일이라, 계좌마다 구간이 다르면
          하나로 잴 수 없습니다. 계좌 잔고를 <b>같은 날 함께</b> 적으면 그 다음부터
          차액이 나옵니다. 지금은 잔고만 바꿔 둘까요?
        </p>
      </div>
    );
  }

  return (
    <div className="settle">
      <p>
        잔고 기준일이 <b>{fmtDayShort(r.since)}</b>로,
        지금 불러와 둔 구간(<b>{fmtDayShort(r.coveredFrom ?? r.since)}</b> 이후)보다 앞섭니다.
      </p>
      <p className="dlg-note">
        그 사이의 <b>한 번짜리</b> 입출금이 목록에 없어 차액을 정확히 낼 수 없습니다.
        (반복 항목은 전부 들어 있습니다.) 잔고만 새 금액으로 바꿔 둘까요?
      </p>
    </div>
  );
}

/**
 * 잔고 입력칸. 생활비 · 세이브가 없고 계좌가 하나면 지금처럼 금액 한 칸이고, 있으면 구획마다 한 줄(이름은 구획에서
 * 온다 — 손으로 적지 않는다)과 그 외 잔고, 합계를 보인다. Enter 는 다음 줄 금액으로, 마지막 줄이면 저장한다.
 */
export function BalanceInput({ editor, size = 'lg' }: { editor: BalanceEditor; size?: 'lg' | 'sm' }) {
  // 오늘 실제 거래가 있거나 줄이 여럿이면 칸을 벗어나도 저장하지 않는다 — 목록을 누르거나 다음 칸으로
  // 옮기는 순간 칸에서 벗어나기 때문이다. 저장 버튼으로 끝낸다.
  const withList = editor.candidates.length > 0;
  const multi = editor.rows.length > 1;
  const allOn = withList && editor.candidates.every((e) => editor.reflected.has(e.id));
  const amountRefs = useRef(new Map<string, HTMLInputElement>());
  const onAmountKey = (e: KeyboardEvent<HTMLInputElement>, i: number) => {
    if (isComposingEnter(e)) return;
    if (e.key === 'Escape') { editor.cancel(); return; }
    if (e.key !== 'Enter') return;
    const nextRow = editor.rows[i + 1];
    if (nextRow) { amountRefs.current.get(nextRow.key)?.focus(); return; }
    editor.commit();
  };
  const actions = (
    <div className="bal-refl-a">
      <button type="button" className="btn" onClick={editor.cancel}>취소</button>
      <button type="button" className="btn primary" onClick={editor.commit} disabled={!!editor.problem}>저장</button>
    </div>
  );
  return (
    <div className="bal-edit">
    {multi ? (
      <div className="bal-rows" role="group" aria-label="구획별 잔고">
        {editor.rows.map((r, i) => (
          <div className={'bal-row' + (r.link ? '' : ' other')} key={r.key}>
            <label className="bal-row-n" htmlFor={`bal-row-${r.key}`}>
              <span className="bal-row-l">{r.label}</span>
              {r.hint && <span className="bal-row-h">{r.hint}</span>}
            </label>
            <input
              id={`bal-row-${r.key}`}
              ref={(el) => { if (el) amountRefs.current.set(r.key, el); else amountRefs.current.delete(r.key); }}
              className="bal-in num bal-row-a" type="text" inputMode="numeric"
              placeholder={r.accountId ? '0' : '없으면 비움'}
              autoFocus={i === 0}
              aria-label={`${r.label} 금액`}
              value={r.text} onChange={(e) => editor.setRowText(r.key, e.target.value)}
              onKeyDown={(e) => onAmountKey(e, i)}
            />
          </div>
        ))}
        <p className="bal-total num" aria-live="polite">
          합계 <b aria-label={`잔고 합계 ${editor.total === null ? '없음' : `${formatAmount(editor.total)}원`}`}>
            {editor.total === null ? '—' : `₩ ${formatAmount(editor.total)}`}
          </b>
        </p>
        <p className="bal-rows-n">
          구획마다 그 돈이 지금 얼마 있는지 적습니다. 확인 잔고는 합계이고, 생활비 예산 · 세이브 확보액은 바뀌지 않습니다.
        </p>
      </div>
    ) : (
      <div className={'bal-edit-row ' + size}>
        <label className="bal-edit-l" htmlFor="bal-input">잔고</label>
        <input
          id="bal-input"
          ref={(el) => { const r = editor.rows[0]; if (el && r) amountRefs.current.set(r.key, el); }}
          className="bal-in num" type="text" inputMode="numeric" autoFocus
          value={editor.rows[0]?.text ?? ''} onChange={(e) => { const r = editor.rows[0]; if (r) editor.setRowText(r.key, e.target.value); }}
          onKeyDown={(e) => onAmountKey(e, 0)}
          onBlur={withList ? undefined : () => editor.commit()}
          placeholder="0"
          aria-label="잔고 금액"
        />
      </div>
    )}
    {editor.problem && <p className="bal-err" role="alert">{editor.problem}</p>}
    {withList && (
      <fieldset className="bal-refl">
        <legend>
          오늘 거래 중 <b>이 잔고에 이미 빠져 있는 것</b>
          <button type="button" className="bal-refl-all" onClick={() => editor.setAllReflected(!allOn)}>
            {allOn ? '전체 해제' : '전체 선택'}
          </button>
        </legend>
        <ul>
          {editor.candidates.map((e) => (
            <li key={e.id}>
              <label>
                <input
                  type="checkbox" checked={editor.reflected.has(e.id)}
                  onChange={() => editor.toggleReflected(e.id)}
                />
                <span className="bal-refl-t">{e.title.trim() || (e.money?.type === 'income' ? '수입' : '지출')}</span>
                <span className="num">{formatSigned((e.money?.type === 'income' ? 1 : -1) * Math.abs(e.money?.amountMinor ?? 0))}</span>
              </label>
            </li>
          ))}
        </ul>
        <p className="bal-refl-n">
          고르지 않은 거래는 아직 잔고에 반영되지 않은 것으로 보고 한도에서 뺍니다.
        </p>
        {actions}
      </fieldset>
    )}
    {!withList && multi && actions}
    </div>
  );
}

/**
 * 큰 숫자 아래 한 줄. 금액을 다시 적지 않고 "언제 적은 값인지" 만 남긴다 —
 * 정산의 기준점이 언제인지가 실제로 쓸모 있는 정보다.
 */
export function BalanceNote({ editor }: { editor: BalanceEditor }) {
  return (
    <button
      type="button" className="bal-note" onClick={editor.start}
      // 잔고를 고치는 자리는 여기 하나다. 카드의 큰 숫자(가용 한도)는 고치는 대상이 아니다.
      aria-label={editor.primary
        ? `잔고 고치기 (${editor.accounts.length > 1 ? `구획 ${editor.accounts.length}곳 · ` : ''}${editor.primary.asOf} 기준)`
        : '잔고 고치기 (아직 적지 않음)'}
    >
      <Icon.Wallet size={12} />
      <span>
        {editor.primary
          ? (editor.accounts.length > 1
            ? `잔고 ${editor.accounts.length}곳 · ${sameDay(editor.accounts) ? `${editor.primary.asOf} 기준` : '적은 날이 서로 다름'}`
            : `잔고 ${editor.primary.asOf} 기준`)
          : '잔고를 적어 두세요'}
      </span>
      <span className="bal-note-a">{editor.primary ? '수정' : '입력'}</span>
    </button>
  );
}

/** 잔고를 모두 같은 날 적었는가. 다르면 정산이 확정 차액을 내지 못한다 — 한 줄로 알린다. */
function sameDay(accounts: readonly Account[]): boolean {
  return accounts.every((a) => a.asOf === accounts[0]?.asOf);
}
