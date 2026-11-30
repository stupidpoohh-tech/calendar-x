/**
 * 가계부 렌즈의 카드 하나.
 *
 * "이 달 말 예상 잔고" 를 보여주던 CashflowBar 를 대체한다. tide-over 원본이
 * 못박은 원칙을 그대로 지킨다 — 예측하지 않는다. 표시하는 숫자는 "이 날까지
 * 쓸 수 있는 한도" 다.
 *
 * 이 렌즈의 카드는 이것 하나다. 대출과 고정 메모는 children 으로 이 카드 안에
 * 접힌 줄로 들어온다 — 카드를 셋으로 나눠 세우면 모바일에서 달력이 화면 밖으로
 * 밀린다.
 *
 * 큰 숫자는 **생활비 외 가용 한도**다 — 잔고가 아니다. 잔고 250,000 · 생활비 200,000 이면
 * 큰 숫자는 50,000 이고, 확인 잔고 250,000 은 그 아래 따로 적는다. 예전에는 큰 숫자를 누르면
 * 잔고를 고쳤는데, 그래서 한도를 잔고로 읽고 50,000 을 잔고로 고쳐 적을 수 있었다. 지금
 * 고치는 자리는 확인 잔고 줄 하나다. 생활비 · 세이브로 확보된 몫은 접힌 줄에서 펼쳐 본다.
 *
 * 큰 숫자의 기준은 설정에서 고른다(`headlineAmount` — 달력 칸과 같은 네 기준, 기본은 가용 잔액).
 * 가용 잔액이 아닌 기준을 고르면 가용 · 버틸 날은 그 아래 한 줄로 내려간다 — 이 카드가 답하는
 * "며칠 버티나" 를 지우지 않는다. 계산은 그대로이고 어느 숫자를 크게 적을지만 바뀐다.
 */
import { useMemo, type ReactNode } from 'react';
import { activeReserves, budgetEnded, budgetStates, reservePeriodLabel, reserveProtects, reserveRemaining } from '../domain/budget';
import { MONEY_TYPE_BY_ID } from '../domain/constants';
import { daysBetween, fmtDayShort } from '../domain/date';
import { calendarAmountOn, type CalendarAmount } from '../domain/layout';
import { formatAmount, formatSigned } from '../domain/money';
import {
  balanceViewOn, calcScopeOf, cardDueEstimates, cardHeldOn, headlineDate, horizonOf, projectedBalanceOn, summarize, unsettledAfter, upcomingInHorizon,
  type Summary,
} from '../domain/tide';
import type { Account, Budget, Card, Entry, Reserve } from '../domain/types';
import type { PocketFocus } from './BudgetPanel';
import { Icon } from './Icon';
import { BalanceInput, BalanceNote, useBalanceEditor } from './balanceEditor';
import {
  CALC_READY, calcCaveat, calcHeadline, calcNotice, calcScopeNotice, type CalcState,
} from './calcState';

interface Props {
  /** 오늘. 자정을 넘기면 바뀌므로 화면이 스스로 재지 않고 위에서 받는다. */
  todayISO: string;
  accounts: readonly Account[];
  entries: readonly Entry[];
  /**
   * 한도에서 미리 빠져 있는 돈 — 생활비 예산과 세이브.
   *
   * 기본값이 빈 목록인 이유는, 이 카드를 목록만 손으로 넘겨 띄우는 자리(테스트)가
   * 예약 개념 없이도 예전과 같은 숫자를 봐야 하기 때문이다.
   */
  budgets?: readonly Budget[];
  reserves?: readonly Reserve[];
  /** 세이브마다 연결된 실제 지출의 합(P3). 한도는 확보액이 아니라 남은 금액을 뺀다. */
  reserveUsage?: ReadonlyMap<string, number>;
  /** 신용카드와 카드에 걸린 거래 전량(P4). 미결제가 한도에서 빠지고, 아직 적지 않은 대금이 결제일에 예상 잔고에서 빠진다. */
  cards?: readonly Card[];
  cardEntries?: readonly Entry[];
  /** 계산 목록이 덮는 가장 이른 날. 정산이 자료 부족을 판정하는 데 쓴다. */
  tideFrom?: string | null;
  /**
   * 계산용 자료를 받았는가. `ready` 가 아니면 숫자를 지어내지 않는다.
   * 기본값은 확정 상태 — 목록을 손으로 넘기는 자리(테스트 등)에서는 기다릴 것이 없다.
   */
  calcState?: CalcState;
  hasBalance: boolean;
  onSaveAccount: (a: Account) => void;
  onEntryClick?: (entry: Entry) => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** 대출 · 고정 메모 · 카드대금. 이 카드 안쪽 아래에 접힌 줄로 붙는다. */
  children?: ReactNode;
  /**
   * 생활비 · 세이브 창을 연다(`PocketSheet`). 주면 확보 줄의 생활비 · 세이브가 눌리는 자리가 되고
   * '+ 생활비' · '+ 세이브' 가 붙는다 — 관리하러 다른 보기로 가지 않는다.
   */
  onOpenPockets?: (focus: PocketFocus) => void;
  /** 카드대금 창을 연다(P4). 예상 대금 줄 · 확보의 카드 미결제 줄이 누르는 자리가 된다. */
  onOpenCards?: () => void;
  /** 큰 숫자의 기준(설정 '카드 큰 숫자'). 없으면 가용 잔액 — 지금까지와 같다. */
  headlineAmount?: CalendarAmount;
}

const NO_BUDGETS: readonly Budget[] = [];
const NO_RESERVES: readonly Reserve[] = [];
const NO_USAGE: ReadonlyMap<string, number> = new Map();

export function TideBar({
  todayISO, accounts, entries, budgets = NO_BUDGETS, reserves = NO_RESERVES, reserveUsage = NO_USAGE, cards, cardEntries,
  tideFrom, calcState = CALC_READY,
  hasBalance, onSaveAccount, onEntryClick,
  collapsed, onToggleCollapsed, children, onOpenPockets, onOpenCards, headlineAmount = 'available',
}: Props) {
  const today = todayISO;
  const divisions = useMemo(() => ({ budgets, reserves, reserveUsage }), [budgets, reserves, reserveUsage]);
  const editor = useBalanceEditor(accounts, entries, onSaveAccount, tideFrom, todayISO, divisions);

  // 통화가 섞이면 최소 단위가 달라 애초에 더할 수 없다. 숫자를 내지 않는다.
  const res = useMemo(
    () => ({ budgets, reserves, reserveUsage, cards, cardEntries }),
    [budgets, reserves, reserveUsage, cards, cardEntries],
  );
  const scope = useMemo(() => calcScopeOf(accounts, entries, res), [accounts, entries, res]);

  const horizon = useMemo(() => horizonOf(entries, today), [entries, today]);
  // 머리 숫자를 정하는 날(구간 안 가용이 가장 작은 날 — 대개 입금 전날, 생활비가 구간 안에서
  // 끝나면 그 종료일)의 잔고 보기. 가용(큰 숫자) · 예상 잔고 · 확보한 몫을 같은 날로 함께 낸다.
  const bindDate = useMemo(() => headlineDate(accounts, entries, today, res), [accounts, entries, today, res]);
  const view = useMemo(
    () => balanceViewOn(accounts, entries, bindDate, today, res),
    [accounts, entries, bindDate, today, res],
  );
  const limit = view.available;
  // 오늘의 예상 잔고. 확인 잔고와 다르면(아직 반영 안 한 거래 · 기준일 뒤 지난 예정) 함께 적는다.
  const projectedToday = useMemo(
    () => projectedBalanceOn(accounts, entries, today, today, res),
    [accounts, entries, today, res],
  );
  // 카드 미결제(P4) 가운데 머리 숫자의 날까지 예정 · 예상 대금으로 잡히지 않은 몫 — 확보에 들어 있다.
  const cardHold = useMemo(() => cardHeldOn(accounts, entries, bindDate, today, res), [accounts, entries, bindDate, today, res]);
  // 아직 적지 않은 카드 대금 가운데 이 구간에 결제일이 오는 것 — 예상 잔고가 그 날 뺀다.
  const cardDues = useMemo(
    () => cardDueEstimates(accounts, entries, today, res).filter((d) => d.date <= horizon.end),
    [accounts, entries, today, res, horizon.end],
  );
  const cardName = (id: string) => cards?.find((c) => c.id === id)?.name ?? '카드';
  const pockets = useMemo(() => {
    const from = unsettledAfter(accounts, today);
    // 관리하는 자리이기도 하다 — 끝나지 않은 생활비는 확보액이 0이어도 보인다.
    return budgetStates(budgets, entries, { accounts, today, unsettledAfter: from })
      .filter((s) => onOpenPockets ? !budgetEnded(s.budget, today) : s.budget.startDate <= horizon.end && s.reservedMinor > 0);
  }, [budgets, entries, accounts, today, horizon.end, onOpenPockets]);
  const daysLeft = useMemo(() => Math.max(1, daysBetween(today, horizon.end) + 1), [today, horizon.end]);
  const upcoming = useMemo(
    () => summarize(upcomingInHorizon(accounts, entries, today, horizon, res)),
    [accounts, entries, today, horizon, res],
  );

  const head = (summary: string) => (
    <button
      type="button"
      className="tide-hd"
      onClick={onToggleCollapsed}
      aria-expanded={!collapsed}
      aria-label={collapsed ? '가계부 카드 펼치기' : '가계부 카드 접기'}
    >
      <span className="tide-hd-t">며칠 버티나</span>
      {/* 펼쳐 있으면 큰 숫자가 바로 아래에 있다. 접었을 때만 요약을 적는다. */}
      {collapsed && <span className="tide-hd-s num">{summary}</span>}
      <Icon.Chevron size={14} dir={collapsed ? 'right' : 'down'} />
    </button>
  );

  if (calcState.kind !== 'ready') {
    return (
      <section className={'tide' + (collapsed ? ' collapsed' : '')} aria-label="며칠 버티나">
        {head(calcHeadline(calcState))}
        {!collapsed && (
          <>
            <p className="tide-empty">{calcNotice(calcState)}</p>
            {/* 기다려도 풀리지 않는 갈래. 잔고를 다시 적는 자리를 여기 둔다. */}
            {calcState.kind === 'outOfRange'
              && (editor.editing ? <BalanceInput editor={editor} /> : <BalanceNote editor={editor} />)}
            {children && <div className="tide-more">{children}</div>}
          </>
        )}
      </section>
    );
  }

  /* 숫자는 내되 완전하지 않을 수 있으면 그 사실을 한 줄로 덧붙인다. */
  const caveat = calcCaveat(calcState);

  if (!scope.ok) {
    return (
      <section className={'tide' + (collapsed ? ' collapsed' : '')} aria-label="며칠 버티나">
        {head(scope.reason === 'currency' ? '통화 섞임' : '계좌 미정')}
        {!collapsed && (
          <>
            <p className="tide-empty">{calcScopeNotice(scope)}</p>
            {/* 무엇을 고치면 풀리는지 바로 누를 수 있게 그 거래들을 세운다. */}
            {scope.reason === 'unassigned' && (
              <ul className="tide-list" aria-label="계좌를 정해야 하는 거래">
                {scope.entries.slice(0, 8).map((e) => (
                  <li key={e.id}>
                    <button className="tide-row" onClick={() => onEntryClick?.(e)}>
                      <span className="tide-when num">{fmtDayShort(e.startDate)}</span>
                      <span className="tide-name">{e.title.trim() || '(내역 없음)'} — 계좌 정하기</span>
                      <span className="tide-amt num minus">{formatAmount(Math.abs(e.money?.amountMinor ?? 0))}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {editor.editing ? <BalanceInput editor={editor} /> : <BalanceNote editor={editor} />}
            {children && <div className="tide-more">{children}</div>}
          </>
        )}
      </section>
    );
  }

  if (!hasBalance) {
    return (
      <section className={'tide' + (collapsed ? ' collapsed' : '')} aria-label="며칠 버티나">
        {head('잔고 없음')}
        {!collapsed && (
          <>
            <p className="tide-empty">
              잔고를 입력하면 예정 입출금과 합쳐 <b>다음 입금까지 얼마 · 하루 몫 · 남은 예정</b>이
              여기에 뜹니다.
            </p>
            {editor.editing ? <BalanceInput editor={editor} /> : <BalanceNote editor={editor} />}
            {onOpenPockets && (
              <div className="tide-pk-empty">
                <span>생활비 · 세이브</span>
                <PocketAdd onOpen={onOpenPockets} />
              </div>
            )}
            {children && <div className="tide-more">{children}</div>}
          </>
        )}
      </section>
    );
  }

  const perDay = Math.floor(limit / daysLeft);
  // 큰 숫자. 가용 잔액이면 지금까지 그대로(구간 안 최솟값). 나머지는 달력 칸과 같은 함수로 잰다 —
  // 예상 잔고는 다음 입금 전날, 생활비 잔여는 오늘을 품는 생활비(없으면 null).
  const headline = headlineAmount === 'available' ? limit
    : headlineAmount === 'balance' ? view.confirmed
      : calendarAmountOn(headlineAmount, accounts, entries, headlineAmount === 'projected' ? horizon.end : today, today, res);
  const isLimit = headlineAmount === 'available';
  const negative = headline !== null && headline < 0;
  const until = horizon.nextIncome
    ? <>다음 입금(<b>{fmtDayShort(horizon.nextIncome)}</b>) 전날</>
    : <>30일 뒤</>;
  const headLabel = headlineAmount === 'available'
    ? <>{horizon.nextIncome ? <>다음 입금(<b>{fmtDayShort(horizon.nextIncome)}</b>) 전날까지</> : '앞으로 30일'}{' · '}생활비 · 세이브 빼고 쓸 수 있는 돈</>
    : headlineAmount === 'projected' ? <>{until} 예상 잔고 · 생활비 · 세이브는 빼지 않습니다</>
      : headlineAmount === 'balance' ? <>전체 보유액 · 계좌에 적은 잔고의 합</>
        : <>생활비 잔여 · 오늘을 품는 생활비의 남은 금액</>;
  const headAria = { available: '생활비 외 가용', projected: '예상 잔고', balance: '전체 보유액', pocket: '생활비 잔여' }[headlineAmount];

  return (
    <section className={'tide' + (collapsed ? ' collapsed' : '')} aria-label="며칠 버티나">
      {head(`${headline === null ? '생활비 없음' : `₩ ${formatAmount(headline)}`} · ${daysLeft}일`)}
      {collapsed ? null : (
        <>
      <div className="tide-h">
        <p className="tide-l">{headLabel}</p>
        {/* 큰 숫자는 눌러서 고치는 자리가 아니다. 고칠 대상은 아래 확인 잔고다. */}
        {headline === null ? (
          <p className="tide-v num" aria-label="생활비 잔여 없음">—</p>
        ) : (
          <p className={'tide-v num' + (negative ? ' bad' : '')} aria-label={`${headAria} ${formatAmount(headline)}원`}>
            ₩ {formatAmount(headline)}
          </p>
        )}
        {headline === null && <p className="tide-sub">오늘을 품는 생활비가 없습니다</p>}
        <p className="tide-sub num">
          {/* 큰 숫자가 가용이 아니면 가용을 이 줄에 적는다 — 버틸 날은 가용으로 센다. */}
          {!isLimit && <>쓸 수 있는 돈 <b className={limit < 0 ? 'bad' : undefined} aria-label={`생활비 외 가용 ${formatAmount(limit)}원`}>₩ {formatAmount(limit)}</b> · </>}
          {isLimit ? '이 돈으로' : '그 돈으로'} <b>{daysLeft}일</b> 버티기
          {/* 남은 날이 하루면 하루 몫이 위 숫자와 같다. 같은 금액을 두 번 적지 않는다. */}
          {daysLeft > 1 && <> · 하루 <b>{formatAmount(perDay)}원</b></>}
        </p>
        {editor.editing ? (
          <BalanceInput editor={editor} />
        ) : (
          <div className="tide-bal">
            <p className="num">
              확인 잔고 <b aria-label={`확인 잔고 ${formatAmount(view.confirmed)}원`}>₩ {formatAmount(view.confirmed)}</b>
              {projectedToday !== view.confirmed && (
                <span className="tide-bal-p"> · 오늘 예상 <b aria-label={`오늘 예상 잔고 ${formatAmount(projectedToday)}원`}>₩ {formatAmount(projectedToday)}</b></span>
              )}
            </p>
            <BalanceNote editor={editor} />
          </div>
        )}
        {(view.held !== 0 || (onOpenPockets && (pockets.length > 0 || activeReserves(reserves).length > 0))) ? (
          <details className="tide-held">
            <summary className="num">
              {cardHold > 0 ? '생활비 · 세이브 · 카드 미결제로 확보' : '생활비 · 세이브로 확보'} <b>₩ {formatAmount(view.held)}</b>
            </summary>
            <ul aria-label="생활비 · 세이브">
              {pockets.map((p) => {
                const body = (
                  <>
                    <span>{p.budget.name} <i>{fmtDayShort(p.budget.startDate)}–{fmtDayShort(p.budget.endDate)}</i></span>
                    <span>
                      {onOpenPockets && `사용 ${formatAmount(p.actualMinor)} · `}
                      {p.overspentMinor > 0 ? `초과 ${formatAmount(p.overspentMinor)}` : `남음 ${formatAmount(p.remainingMinor)}`}
                      {p.plannedMinor > 0 && ` · 예정 ${formatAmount(p.plannedMinor)}`}
                    </span>
                  </>
                );
                return (
                  <li key={p.budget.id} className="num">
                    {onOpenPockets ? (
                      <button className="tide-pk" onClick={() => onOpenPockets({ kind: 'budget', id: p.budget.id })}
                        aria-label={`생활비 ${p.budget.name} 열기`}>{body}</button>
                    ) : body}
                  </li>
                );
              })}
              {/*
                보관한 세이브는 싣지 않는다. 자물쇠를 푼 세이브는 확보 합계에 들어가지 않으므로, 관리하는
                창이 있을 때만 '한도에 포함' 으로 적어 둔다 — 금액을 확보 몫처럼 늘어놓지 않는다.
              */}
              {activeReserves(reserves)
                .filter((r) => (reserveProtects(r) ? onOpenPockets || r.amountMinor > 0 : !!onOpenPockets))
                .map((r) => {
                  const locked = reserveProtects(r);
                  // 사용한 적이 있으면 남은 금액을 적는다(확보 − 연결된 실제 지출). 초과면 초과로.
                  const used = reserveUsage.get(r.id) ?? 0;
                  const left = reserveRemaining(r, reserveUsage);
                  // 기간 세이브(여행 · 경조사 같은 연간 예산)는 생활비처럼 '쓸 수 있음 / 예산' 으로 적는다.
                  const period = reservePeriodLabel(r);
                  const body = (
                    <>
                      <span>{r.name} <i>{period ? `세이브 · ${period}` : '세이브'}{locked ? '' : ' · 한도에 포함'}</i></span>
                      <span className={locked ? undefined : 'tide-pk-off'}>
                        {period
                          ? (left < 0 ? `초과 ${formatAmount(-left)} / ${formatAmount(r.amountMinor)}` : `${formatAmount(left)} / ${formatAmount(r.amountMinor)}`)
                          // 쓴 적이 없고 잔고 맞춤도 없으면 남음 = 확보액이다. 맞춤이 있으면 남음(잔고에 적은 금액)을 적는다.
                          : used === 0 && !r.balanceAdjust?.minor ? formatAmount(r.amountMinor)
                            : left < 0 ? `초과 ${formatAmount(-left)}` : `남음 ${formatAmount(left)}`}
                      </span>
                    </>
                  );
                  return (
                    <li key={r.id} className="num">
                      {onOpenPockets ? (
                        <button className="tide-pk" onClick={() => onOpenPockets({ kind: 'reserve', id: r.id })}
                          aria-label={`세이브 ${r.name} 열기${locked ? '' : ' (가용 한도에 포함)'}`}>{body}</button>
                      ) : body}
                    </li>
                  );
                })}
              {cardHold > 0 && (
                <li className="num">
                  {onOpenCards ? (
                    <button className="tide-pk" onClick={onOpenCards} aria-label="카드 미결제 열기">
                      <span>카드 미결제 <i>결제일에 대금으로 나갈 돈</i></span>
                      <span>{formatAmount(cardHold)}</span>
                    </button>
                  ) : (
                    <>
                      <span>카드 미결제 <i>결제일에 대금으로 나갈 돈</i></span>
                      <span>{formatAmount(cardHold)}</span>
                    </>
                  )}
                </li>
              )}
            </ul>
            {onOpenPockets && <PocketAdd onOpen={onOpenPockets} />}
            <p className="tide-held-n num">
              {Number(view.date.slice(5, 7))}월 {Number(view.date.slice(8))}일 예상 잔고 {formatAmount(view.projected)} − 확보 {formatAmount(view.held)} = 쓸 수 있는 돈 {formatAmount(limit)}.
              생활비 · 세이브는 통장에서 빠진 돈이 아니라 잔고 안에서 떼어 둔 몫입니다.
            </p>
          </details>
        ) : onOpenPockets && (
          <div className="tide-pk-empty">
            <span>생활비 · 세이브</span>
            <PocketAdd onOpen={onOpenPockets} />
          </div>
        )}
        {caveat && <p className="tide-caveat">{caveat}</p>}
      </div>

      {upcoming.length > 0 || cardDues.length > 0 ? (
        <ul className="tide-list">
          {upcoming.map((u) => (
            <TideRow key={u.key} summary={u} onClick={() => onEntryClick?.(u.entry)} />
          ))}
          {/* 적지 않은 카드 대금(P4). 거래가 아니라 미결제에서 센 예상이라 누르면 카드대금 창이 열린다. */}
          {cardDues.map((d) => (
            <li key={`card-${d.cardId}-${d.cycle}`}>
              <button className="tide-row" onClick={onOpenCards} disabled={!onOpenCards}>
                <span className="tide-dot" style={{ background: 'var(--lens-money)' }} />
                <span className="tide-when num">{fmtDayShort(d.date)}</span>
                <span className="tide-name">{cardName(d.cardId)} 대금 <i className="tide-est">예상</i></span>
                <span className="tide-amt num minus">−{formatAmount(d.amountMinor)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="tide-empty">이 구간에 예정된 입금·출금이 없습니다.</p>
      )}

      {children && <div className="tide-more">{children}</div>}
        </>
      )}
    </section>
  );
}

function TideRow({ summary, onClick }: { summary: Summary; onClick: () => void }) {
  const money = summary.entry.money;
  if (!money) return null;
  const def = MONEY_TYPE_BY_ID[money.type];
  const signed = def.sign * summary.amountMinor;
  const isSpan = summary.from !== summary.to;

  const label = summary.entry.title.trim() || def.label;
  const when = isSpan
    ? `${fmtDayShort(summary.from)} – ${fmtDayShort(summary.to)}`
    : fmtDayShort(summary.from);

  return (
    <li>
      <button className="tide-row" onClick={onClick}>
        <span className="tide-dot" style={{ background: def.color }} />
        <span className="tide-when num">{when}</span>
        <span className="tide-name">{label}</span>
        <span className={'tide-amt num ' + (def.sign > 0 ? 'plus' : 'minus')}>
          {formatSigned(signed)}
        </span>
      </button>
    </li>
  );
}

/** '+ 생활비' · '+ 세이브' — 생활비 · 세이브 창을 새로 만들기로 연다. */
function PocketAdd({ onOpen }: { onOpen: (f: PocketFocus) => void }) {
  return (
    <span className="tide-pk-add">
      <button className="chip" onClick={() => onOpen({ kind: 'newBudget' })}>+ 생활비</button>
      <button className="chip" onClick={() => onOpen({ kind: 'newReserve' })}>+ 세이브</button>
    </span>
  );
}
