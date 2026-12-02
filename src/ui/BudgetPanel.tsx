/**
 * 생활비 예산과 세이브.
 *
 * ── 왜 종류가 아니라 문서인가 ───────────────────────────────────
 *
 * 예전에는 둘 다 `MoneyType` 값이었다 (`living` · `save`). 그래서 생활비 70만을 적고
 * 그 안에서 점심 1만 2천을 적으면 71만 2천이 나가는 것으로 세어졌다 — 예산은 나가는
 * 돈의 **상한**인데 항목이 하나 더 늘어난 셈이었다. 지금 생활비는 주머니 하나이고,
 * 지출은 그 주머니를 **가리킨다** (`money.budgetId`).
 *
 * 현금흐름 보기의 '생활비 · 세이브' 창(`PocketSheet`) 안에 펼쳐 둔다(`bare`). 카드의 확보 줄과
 * 달력의 생활비 막대가 **같은 이 조각**을 연다 — 고르는 자리가 둘이어도 고치는 화면은 하나다.
 * 카테고리 예산(예산 보기)과는 섞지 않는다. 그쪽은 결산용이고 이것은 한도를 예약하는 돈이다.
 */

/** 창을 열 때 무엇을 펼쳐 둘지. 생활비 · 세이브 하나를 열거나 새로 만들기를 바로 연다. */
export type PocketFocus =
  | { kind: 'budget'; id: string }
  | { kind: 'reserve'; id: string }
  | { kind: 'newBudget' }
  | { kind: 'newReserve' }
  | { kind: 'list' };
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  activeReserves, archivedReserves, reservePeriodLabel, budgetEnded, budgetStates, newBudget, newReserve, reservedTotal,
  reserveLinkedEntries, reservePlannedTotal, reserveProtects, reserveRemaining, spendingIn, unlinkedSpendingFor, type BudgetState,
} from '../domain/budget';
import { COLORS } from '../domain/constants';
import { fmtDayShort } from '../domain/date';
import { formatAmount, formatSigned, minorToInput, parseAmountToMinor } from '../domain/money';
import type { Account, Budget, Entry, Reserve } from '../domain/types';
import { Icon } from './Icon';
import { isComposingEnter } from './ime';
import { PICKER } from './pickerField';

interface Props {
  budgets: readonly Budget[];
  reserves: readonly Reserve[];
  /**
   * 예산에 걸린 지출을 찾을 **원본** 목록. 계산용 목록을 그대로 받는다.
   *
   * 화면용으로 펼친 목록(`materialize()` 결과)을 넘기면 반복 발생분이 섞여
   * 같은 지출이 여러 번 세어진다. 예산에 반복 항목을 걸 수 없는 이유이기도 하다.
   */
  entries: readonly Entry[];
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** 접는 머리 없이 늘 펼친 구역으로 그린다. 제목은 부르는 쪽이 단다. */
  bare?: boolean;
  /** 오늘. 종료일이 지난 주머니에 "끝남 — 남은 돈은 예약하지 않음" 을 적는다. */
  todayISO?: string;
  /** 실제 지출이 이미 잔고에 들어갔는지 가르는 데 쓴다. 없으면 반영 여부를 적지 않는다. */
  accounts?: readonly Account[];
  onSaveBudget: (b: Budget) => void;
  onDeleteBudget: (b: Budget) => void;
  /**
   * 세이브 저장. `prev` 가 null 이면 새로 만든 것이고, 아니면 편집 전 값이다 — 부르는 쪽이 둘을
   * 견줘 **바꾼 칸만** 쓴다(`reservePatchOf`). 보호 전환 · 보관도 이 길로 온다.
   */
  onSaveReserve: (next: Reserve, prev: Reserve | null) => void;
  onDeleteReserve: (r: Reserve) => void;
  onEntryClick?: (e: Entry) => void;
  /** 사용처를 정하지 않은 실제 지출을 이 주머니에 건다. 여러 건을 한 번에. */
  onLinkEntries?: (es: Entry[], b: Budget) => void;
  /** 그 지출을 "생활비 외" 로 명시한다. 미결정 목록에서 빠진다. */
  onMarkOutside?: (e: Entry) => void;
  /** 처음 열 때 펼쳐 둘 것. 그 줄로 스크롤한다. */
  focus?: PocketFocus;
  /** 세이브마다 연결된 실제 지출의 합(P3, `reserveUsageOf`). 없으면 사용 0 으로 본다. */
  reserveUsage?: ReadonlyMap<string, number>;
  /**
   * 세이브에 걸린 거래 전량(실제 · 예정). 날짜 창과 무관하게 받은 목록이어야 한다 — 계산 창으로 거르면
   * 지난 사용이 목록에서 빠져 합계와 줄이 어긋난다.
   */
  reserveLinked?: readonly Entry[];
}

const NO_USAGE: ReadonlyMap<string, number> = new Map();
const NO_ENTRIES: readonly Entry[] = [];

export function BudgetPanel({
  budgets, reserves, entries, collapsed: collapsedPref, onToggleCollapsed, bare = false, todayISO, accounts,
  onSaveBudget, onDeleteBudget, onSaveReserve, onDeleteReserve, onEntryClick, onLinkEntries, onMarkOutside, focus,
  reserveUsage = NO_USAGE, reserveLinked = NO_ENTRIES,
}: Props) {
  const [draft, setDraft] = useState<Budget | null>(() => (focus?.kind === 'newBudget' ? newBudget() : null));
  const [amountText, setAmountText] = useState('');
  const [openId, setOpenId] = useState<string | null>(focus?.kind === 'budget' ? focus.id : null);
  const [reserveDraft, setReserveDraft] = useState<Reserve | null>(
    () => (focus?.kind === 'newReserve' ? newReserve() : null),
  );
  // 세이브 줄로 들어오면 그 세이브를 펼쳐 둔다(확보 · 사용 · 남음 · 연결 거래). 고치기는 줄의 톱니다.
  // 보관한 세이브는 펼치지 않고 보관 묶음을 펼쳐 보인다(아래 showArchived).
  const [openReserveId, setOpenReserveId] = useState<string | null>(
    () => (focus?.kind === 'reserve' && reserves.some((r) => r.id === focus.id && !r.archivedAt) ? focus.id : null),
  );
  const [reserveText, setReserveText] = useState(() => {
    const r = focus?.kind === 'reserve' ? reserves.find((x) => x.id === focus.id) : null;
    return r?.amountMinor ? minorToInput(r.amountMinor, r.currency) : '';
  });
  const [targetText, setTargetText] = useState(() => {
    const r = focus?.kind === 'reserve' ? reserves.find((x) => x.id === focus.id) : null;
    return r?.targetAmountMinor ? minorToInput(r.targetAmountMinor, r.currency) : '';
  });
  // 보관한 세이브를 연 창에서 바로 보이게 한다 — 그 줄로 들어왔으면 펼쳐 둔다.
  const [showArchived, setShowArchived] = useState(
    () => focus?.kind === 'reserve' && !!reserves.find((x) => x.id === focus.id)?.archivedAt,
  );
  const root = useRef<HTMLDivElement>(null);
  // 연 줄로 한 번 스크롤한다 — 생활비가 여럿이면 고른 것이 창 아래에 묻힐 수 있다.
  useEffect(() => {
    const key = focus && 'id' in focus ? focus.id : focus?.kind;
    if (!key) return;
    root.current?.querySelector(`[data-focus="${CSS.escape(key)}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [focus]);

  const collapsed = bare ? false : collapsedPref;
  const states = budgetStates(budgets, entries, { accounts, today: todayISO });
  const active = activeReserves(reserves);
  const archived = archivedReserves(reserves);
  const reservedMinor = reservedTotal(active);

  const startEdit = (b: Budget) => {
    setDraft(b);
    setAmountText(b.amountMinor ? minorToInput(b.amountMinor, b.currency) : '');
  };

  const commitBudget = () => {
    if (!draft) return;
    const amountMinor = parseAmountToMinor(amountText, draft.currency) ?? 0;
    const name = draft.name.trim() || '생활비';
    // 기간이 뒤집혀 있으면 어떤 지출도 품지 못한다. 시작일로 맞춘다.
    const endDate = draft.endDate < draft.startDate ? draft.startDate : draft.endDate;
    onSaveBudget({
      ...draft, name, endDate,
      amountMinor: Math.abs(amountMinor),
      updatedAt: new Date().toISOString(),
    });
    setDraft(null);
  };

  const startReserve = (r: Reserve) => {
    setReserveDraft(r);
    setReserveText(r.amountMinor ? minorToInput(r.amountMinor, r.currency) : '');
    setTargetText(r.targetAmountMinor ? minorToInput(r.targetAmountMinor, r.currency) : '');
  };

  /** 편집 전 값 — 없으면 새 세이브다. 같은 id 가 목록에 있으면 그것과 견준다. */
  const prevOf = (id: string): Reserve | null => reserves.find((r) => r.id === id) ?? null;

  const commitReserve = () => {
    if (!reserveDraft || periodProblem(reserveDraft)) return;
    // 목표 금액은 선택이다. 비우거나 0 이면 "목표 없음".
    const target = Math.abs(parseAmountToMinor(targetText, reserveDraft.currency) ?? 0);
    onSaveReserve({
      ...reserveDraft,
      name: reserveDraft.name.trim() || '세이브',
      amountMinor: Math.abs(parseAmountToMinor(reserveText, reserveDraft.currency) ?? 0),
      targetAmountMinor: target > 0 ? target : null,
      targetDate: reserveDraft.targetDate || null,
      periodStart: reserveDraft.periodStart || null,
      periodEnd: reserveDraft.periodEnd || null,
      updatedAt: new Date().toISOString(),
    }, prevOf(reserveDraft.id));
    setReserveDraft(null);
  };

  /** 보호 · 보관만 바꾼다. 편집 창을 거치지 않으므로 다른 칸은 그대로 간다. */
  const toggleProtect = (r: Reserve) => {
    onSaveReserve({ ...r, protected: !reserveProtectsFlag(r), updatedAt: new Date().toISOString() }, r);
  };
  const setArchived = (r: Reserve, on: boolean) => {
    const now = new Date().toISOString();
    onSaveReserve({ ...r, archivedAt: on ? now : null, updatedAt: now }, r);
    if (reserveDraft?.id === r.id) setReserveDraft(null);
  };

  const summary = [
    budgets.length > 0 && `생활비 ${budgets.length}건`,
    reservedMinor > 0 && `세이브 ${formatAmount(reservedMinor)}`,
  ].filter(Boolean).join(' · ');

  return (
    <div className={'bp' + (bare ? ' bare' : '')} ref={root}>
      {!bare && (
        <button className="debt-h" onClick={onToggleCollapsed} aria-expanded={!collapsed}>
          <Icon.Chevron size={13} dir={collapsed ? 'right' : 'down'} />
          <span className="debt-h-t">생활비 · 세이브</span>
          {summary && <span className="debt-h-n num">{summary}</span>}
        </button>
      )}

      {collapsed && states.length > 0 && (
        <div className="bp-compact">
          {states.map(({ budget, actualMinor, remainingMinor }) => (
            <p key={budget.id}>
              <span>{budget.name}</span>
              <span className="num">사용 {formatAmount(actualMinor)} · 남음 {formatAmount(remainingMinor)} {budget.currency}</span>
            </p>
          ))}
        </div>
      )}
      {!collapsed && (
        <div className="debt-b">
          {states.map((s) => (
            draft?.id === s.budget.id ? (
              <BudgetForm
                key={s.budget.id} focusKey={s.budget.id} draft={draft} amountText={amountText}
                onDraft={setDraft} onAmount={setAmountText}
                onCancel={() => setDraft(null)} onSave={commitBudget}
              />
            ) : (
              <BudgetRow
                key={s.budget.id}
                focusKey={s.budget.id}
                state={s}
                open={openId === s.budget.id}
                entries={entries}
                onToggle={() => setOpenId(openId === s.budget.id ? null : s.budget.id)}
                onEdit={() => startEdit(s.budget)}
                onDelete={() => onDeleteBudget(s.budget)}
                onEntryClick={onEntryClick}
                onLinkEntries={onLinkEntries}
                onMarkOutside={onMarkOutside}
                ended={todayISO !== undefined && budgetEnded(s.budget, todayISO)}
              />
            )
          ))}

          {draft && !budgets.some((b) => b.id === draft.id) ? (
            <BudgetForm
              focusKey="newBudget"
              draft={draft} amountText={amountText}
              onDraft={setDraft} onAmount={setAmountText}
              onCancel={() => setDraft(null)} onSave={commitBudget}
            />
          ) : (
            <button className="debt-add" onClick={() => startEdit(newBudget())}>
              + 생활비 만들기
            </button>
          )}

          <hr className="bp-sep" />

          {active.map((r) => (
            reserveDraft?.id === r.id ? (
              <ReserveForm
                key={r.id} focusKey={r.id} draft={reserveDraft} amountText={reserveText} targetText={targetText}
                onDraft={setReserveDraft} onAmount={setReserveText} onTarget={setTargetText}
                onCancel={() => setReserveDraft(null)} onSave={commitReserve}
                onArchive={() => setArchived(r, true)}
              />
            ) : (
              <ReserveRow
                key={r.id} reserve={r} focusKey={r.id} todayISO={todayISO}
                usedMinor={reserveUsage.get(r.id) ?? 0}
                remainingMinor={reserveRemaining(r, reserveUsage)}
                linked={openReserveId === r.id ? reserveLinkedEntries(r.id, reserveLinked) : NO_ENTRIES}
                open={openReserveId === r.id}
                onToggle={() => setOpenReserveId(openReserveId === r.id ? null : r.id)}
                onEntryClick={onEntryClick}
                onEdit={() => startReserve(r)}
                onToggleProtect={() => toggleProtect(r)}
                onDelete={() => onDeleteReserve(r)}
              />
            )
          ))}

          {reserveDraft && !reserves.some((r) => r.id === reserveDraft.id) ? (
            <ReserveForm
              focusKey="newReserve"
              draft={reserveDraft} amountText={reserveText} targetText={targetText}
              onDraft={setReserveDraft} onAmount={setReserveText} onTarget={setTargetText}
              onCancel={() => setReserveDraft(null)} onSave={commitReserve}
            />
          ) : (
            <button className="debt-add" onClick={() => startReserve(newReserve())}>
              + 세이브 추가
            </button>
          )}

          {/*
            보관한 세이브는 일반 목록에서 빠지고 한도 보호도 풀린다. 금액은 그대로라 여기 접어 두고,
            보관을 풀면 같은 금액 · 같은 보호 설정으로 목록에 돌아온다.
          */}
          {archived.length > 0 && (
            <div className="rv-arch">
              <button
                className="rv-arch-h" onClick={() => setShowArchived((v) => !v)} aria-expanded={showArchived}
              >
                <Icon.Chevron size={12} dir={showArchived ? 'down' : 'right'} />
                보관한 세이브 {archived.length}개
              </button>
              {showArchived && (
                <>
                  <p className="bp-note">일반 목록에서 숨김 · 보호 해제 — 금액은 그대로 남아 있습니다.</p>
                  {archived.map((r) => (
                    <div key={r.id} className="debt-i" data-focus={r.id}>
                      <span className="debt-i-main rv-arch-i">
                        <span className="debt-n">{r.name}</span>
                        <span className="debt-d num">{formatAmount(r.amountMinor)}원 · 가용 한도에 포함</span>
                      </span>
                      <button className="chip" onClick={() => setArchived(r, false)}>보관 해제</button>
                    </div>
                  ))}
                </>
              )}
            </div>
          )}

          <p className="bp-note">
            세이브는 잔고에서 빠지지 않습니다. 통장에는 그대로 있고, 자물쇠를 잠근 세이브만 쓸 수 있는 한도에서 빠집니다.
            자물쇠를 풀어도 세이브와 금액은 그대로입니다.
          </p>
        </div>
      )}
    </div>
  );
}

function BudgetRow({
  state, open, entries, onToggle, onEdit, onDelete, onEntryClick, onLinkEntries, onMarkOutside, ended = false, focusKey,
}: {
  ended?: boolean;
  focusKey?: string;
  state: BudgetState;
  open: boolean;
  entries: readonly Entry[];
  onToggle: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onEntryClick?: (e: Entry) => void;
  onLinkEntries?: (es: Entry[], b: Budget) => void;
  onMarkOutside?: (e: Entry) => void;
}) {
  const {
    budget, actualMinor, plannedMinor, unsettledMinor, cardMinor, remainingMinor, remainingWithPlannedMinor,
    overspentMinor, plannedOverMinor, count,
  } = state;
  // 총 예산이 0이면 비율을 낼 수 없다. 막대를 그리지 않는다. 막대는 실제로 쓴 돈만 채운다.
  const ratio = budget.amountMinor > 0
    ? Math.min(1, actualMinor / budget.amountMinor)
    : 0;
  const linked = open ? spendingIn(budget, entries) : [];
  const loose = unlinkedSpendingFor(budget, entries);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const chosen = loose.filter((e) => picked.has(e.id));
  const chosenSum = chosen.reduce((t, e) => t + Math.abs(e.money?.amountMinor ?? 0), 0);
  // 총액 − 실제 − 고른 것. 잔고 맞춤이 있으면 그 총액(`budgetTotal`)으로 센다.
  const afterLink = remainingMinor - overspentMinor - chosenSum;
  const toggle = (id: string) => setPicked((p) => {
    const n = new Set(p);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });

  return (
    <div className="bp-i" data-focus={focusKey}>
      <div className="debt-i">
        <button className="debt-i-main" onClick={onToggle} aria-expanded={open}>
          <span className="debt-n">{budget.name}</span>
          <span className="debt-d num">
            {fmtDayShort(budget.startDate)} – {fmtDayShort(budget.endDate)} · 생활비 {formatAmount(budget.amountMinor)}원
          </span>
          <span className={'bp-bar' + (overspentMinor > 0 ? ' over' : '')}>
            <span className="bp-bar-f" style={{ width: `${Math.round(ratio * 100)}%` }} />
          </span>
          {/*
            실제 사용 · 남은 생활비 · 예정은 다른 숫자다. 예정은 쓴 돈에 넣지 않는다 — 다음 주에
            잡아 둔 장보기가 이미 쓴 돈처럼 보이면 남은 생활비가 실제보다 작게 읽힌다.
          */}
          <span className="bp-stats num">
            <span>실제 사용 <b>{formatAmount(actualMinor)}</b></span>
            {budget.balanceAdjust && budget.balanceAdjust.minor !== 0 && (
              <span title="잔고에 적은 금액과 장부(예산 − 쓴 돈)의 차이 — 남은 생활비는 잔고에 적은 금액을 따른다">
                잔고 맞춤 <b>{formatSigned(budget.balanceAdjust.minor)}</b>
              </span>
            )}
            {overspentMinor > 0
              ? <span>남은 생활비 <b>0</b> · <b className="bp-over">초과 {formatAmount(overspentMinor)}</b></span>
              : <span>남은 생활비 <b>{formatAmount(remainingMinor)}</b></span>}
            {plannedMinor > 0 && (
              <span>
                예정 사용 <b>{formatAmount(plannedMinor)}</b>
                {plannedOverMinor > overspentMinor
                  ? <> · <b className="bp-over">예정까지 쓰면 {formatAmount(plannedOverMinor)} 초과</b></>
                  : <> · 예정 반영 시 남음 {formatAmount(remainingWithPlannedMinor)}</>}
              </span>
            )}
            {unsettledMinor > 0 && <span>잔고에 아직 안 들어간 사용 {formatAmount(unsettledMinor)}</span>}
            {cardMinor > 0 && <span>그 가운데 카드 사용 {formatAmount(cardMinor)} — 현금은 결제일에 대금으로 나갑니다</span>}
            {count > 0 && <span className="bp-count">연결 {count}건</span>}
          </span>
          {ended && (
            <span className="debt-d">끝남 — 남은 생활비는 더 이상 가용 한도에서 빼 두지 않습니다. 아직 잔고에 안 들어간 지출만 셉니다.</span>
          )}
        </button>
        <button className="bp-e" onClick={onEdit} aria-label={`${budget.name} 고치기`}>
          <Icon.Settings size={12} />
        </button>
        <button className="debt-x" onClick={onDelete} aria-label={`${budget.name} 삭제`}>
          <Icon.X size={12} />
        </button>
      </div>

      {open && (
        linked.length > 0 ? (
          <ul className="bp-ul" aria-label={`${budget.name} 연결 거래`}>
            {linked.map((e) => {
              const actual = e.money?.status === 'actual';
              return (
                <li key={e.id}>
                  <button className={'bp-li' + (actual ? '' : ' planned')} onClick={() => onEntryClick?.(e)}>
                    <span className="bp-li-d num">{fmtDayShort(e.startDate)}</span>
                    <span className="bp-li-t">
                      <i className={'bp-st' + (actual ? '' : ' plan')}>{actual ? '실제' : '예정'}</i>
                      {e.title.trim() || '(제목 없음)'}
                    </span>
                    <span className="bp-li-a num">{formatAmount(Math.abs(e.money?.amountMinor ?? 0))}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="bp-empty">아직 이 생활비에서 쓴 것이 없습니다.</p>
        )
      )}
      {/*
        기간 안의 실제 일반 지출 가운데 사용처를 **정하지 않은** 것. "생활비 외" 로 명시한 것은
        여기 없다. 자동으로 걸지 않는다 — 금액만으로 생활비인지 알 수 없다. 사용자가 고른다.
      */}
      {loose.length > 0 && !open && (
        <button className="bp-loose" onClick={onToggle}>
          이 기간에 사용처를 정하지 않은 지출 {loose.length}건 · 확인
        </button>
      )}
      {loose.length > 0 && open && (
        <div className="bp-loose-l">
          <p className="bp-note">
            사용처를 정하지 않은 지출 {loose.length}건 — 생활비에서 쓴 것은 골라 연결하고, 아니면 &lsquo;생활비 외&rsquo; 로 두세요.
          </p>
          <ul className="bp-ul" aria-label="사용처를 정하지 않은 지출">
            {loose.map((e) => (
              <li key={e.id} className="bp-loose-i">
                <label className="bp-pick">
                  <input
                    type="checkbox" checked={picked.has(e.id)} onChange={() => toggle(e.id)}
                    aria-label={`${e.title.trim() || '지출'} ${fmtDayShort(e.startDate)} 고르기`}
                  />
                </label>
                <button className="bp-li" onClick={() => onEntryClick?.(e)}>
                  <span className="bp-li-d num">{fmtDayShort(e.startDate)}</span>
                  <span className="bp-li-t">{e.title.trim() || '(내역 없음)'}</span>
                  <span className="bp-li-a num">{formatAmount(Math.abs(e.money?.amountMinor ?? 0))}</span>
                </button>
                {onMarkOutside && (
                  <button className="chip" onClick={() => onMarkOutside(e)}>생활비 외</button>
                )}
              </li>
            ))}
          </ul>
          {onLinkEntries && chosen.length > 0 && (
            <div className="bp-apply" role="group" aria-label="연결 미리보기">
              <p className="num">
                {chosen.length}건 · {formatAmount(chosenSum)}원을 &lsquo;{budget.name}&rsquo; 에 연결 —
                남은 생활비 {formatAmount(remainingMinor)} → <b className={afterLink < 0 ? 'bp-over' : ''}>
                  {afterLink < 0 ? `초과 ${formatAmount(-afterLink)}` : formatAmount(afterLink)}
                </b>
              </p>
              <button
                className="btn primary sm"
                onClick={() => { onLinkEntries(chosen, budget); setPicked(new Set()); }}
              >
                {chosen.length}건 연결
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function BudgetForm({
  draft, amountText, onDraft, onAmount, onCancel, onSave, focusKey,
}: {
  focusKey?: string;
  draft: Budget;
  amountText: string;
  onDraft: (b: Budget) => void;
  onAmount: (v: string) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  return (
    <div className="debt-f" data-focus={focusKey}>
      <input
        className="mod-input" placeholder="이름 (예: 9월 생활비)" value={draft.name} autoFocus
        onChange={(e) => onDraft({ ...draft, name: e.target.value })}
        onKeyDown={(e) => { if (!e.nativeEvent.isComposing && e.key === 'Enter') onSave(); }}
      />
      <div className="debt-grid">
        <label>시작일
          <input
            type="date" className="mod-input" {...PICKER} value={draft.startDate}
            onChange={(e) => onDraft({ ...draft, startDate: e.target.value || draft.startDate })}
          />
        </label>
        <label>종료일
          <input
            type="date" className="mod-input" {...PICKER} value={draft.endDate} min={draft.startDate}
            onChange={(e) => onDraft({ ...draft, endDate: e.target.value || draft.endDate })}
          />
        </label>
        <label>총 예산
          <input
            className="mod-input num" inputMode="numeric" value={amountText} placeholder="0"
            onChange={(e) => onAmount(e.target.value)}
            onKeyDown={(e) => { if (!e.nativeEvent.isComposing && e.key === 'Enter') onSave(); }}
          />
        </label>
      </div>
      {/* 달력 막대의 색. 고르지 않으면 점선 막대 그대로다 — 표시만 바뀌고 계산은 그대로다. */}
      <div className="bp-color" role="radiogroup" aria-label="달력 막대 색">
        <span className="bp-color-l">막대 색</span>
        <div className="mod-colors">
          <button
            type="button" role="radio" aria-checked={!draft.color} aria-label="기본(점선)"
            className={'mod-color bp-color-none' + (!draft.color ? ' on' : '')}
            onClick={() => onDraft({ ...draft, color: null })}
          />
          {COLORS.map((c) => (
            <button
              key={c.id} type="button" role="radio" aria-checked={draft.color === c.id} aria-label={c.label}
              className={'mod-color' + (draft.color === c.id ? ' on' : '')}
              style={{ background: c.hex }}
              onClick={() => onDraft({ ...draft, color: c.id })}
            />
          ))}
        </div>
      </div>
      <div className="debt-f-a">
        <button className="btn" onClick={onCancel}>취소</button>
        <button className="btn primary" onClick={onSave}>저장</button>
      </div>
    </div>
  );
}

/** 보호 상태를 그대로 읽는다 — 필드가 없는 예전 세이브는 잠긴 것이다. 보관과는 따로 본다. */
function reserveProtectsFlag(r: Pick<Reserve, 'protected'>): boolean {
  return r.protected !== false;
}

/** 기간이 틀렸으면 이유 한 줄. 둘 다 비었거나 둘 다 있고 순서가 맞으면 null. */
function periodProblem(r: Pick<Reserve, 'periodStart' | 'periodEnd'>): string | null {
  const s = r.periodStart || null;
  const e = r.periodEnd || null;
  if (!s && !e) return null;
  if (!s || !e) return '기간은 시작일과 종료일을 함께 정합니다.';
  if (e < s) return '종료일이 시작일보다 앞섭니다.';
  return null;
}

/** 목표가 있으면 한 줄로: "목표 1,000,000 · 30% · 3/1까지". 계산에는 쓰지 않는 표시값이다. */
function targetLine(r: Reserve): string | null {
  const t = r.targetAmountMinor ?? null;
  const parts: string[] = [];
  if (t !== null && t > 0) {
    parts.push(`목표 ${formatAmount(t)}`);
    parts.push(`${Math.floor((Math.max(0, r.amountMinor) / t) * 100)}%`);
  }
  if (r.targetDate) parts.push(`${fmtDayShort(r.targetDate)}까지`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/**
 * 세이브 한 줄. 자물쇠가 보호 상태다 — 잠김: 가용 한도에서 제외, 열림: 가용 한도에 포함.
 *
 * 눈 그림을 쓰지 않는다. 이것은 화면에서 감추는 것이 아니라 쓸 수 있는 돈을 바꾸는 일이다.
 */
function ReserveRow({
  reserve: r, todayISO, focusKey, usedMinor, remainingMinor, linked, open, onToggle, onEntryClick, onEdit, onToggleProtect, onDelete,
}: {
  reserve: Reserve;
  todayISO?: string;
  focusKey?: string;
  /** 연결된 실제 지출의 합. 예정은 들어 있지 않다. */
  usedMinor: number;
  /** 확보액 − 사용. 음수면 그만큼 초과해 쓴 것이다. */
  remainingMinor: number;
  /** 펼쳤을 때 보일 연결 거래(실제 · 예정). 접혀 있으면 비어 있다. */
  linked: readonly Entry[];
  open: boolean;
  onToggle: () => void;
  onEntryClick?: (e: Entry) => void;
  onEdit: () => void;
  onToggleProtect: () => void;
  onDelete: () => void;
}) {
  const locked = reserveProtects(r);
  const target = targetLine(r);
  const over = remainingMinor < 0;
  const period = reservePeriodLabel(r, todayISO);
  /*
    펼친 줄의 숫자.

    **확보액은 줄 위에 이미 있을 때 다시 적지 않는다** — 기간 세이브는 접힌 줄이 '… / 확보액 예산'
    으로 적으므로, 펼치면 같은 숫자가 두 번 보였다(사용자 지적). 기간이 없는 세이브는 접힌 줄이
    남은 금액만 적으므로 여기서 확보액을 적는다.

    **예정은 합계로 적는다.** 목록에 줄로는 보이지만 얼마가 잡혀 있는지는 눈으로 더해야 했다.
    사용 · 남음에는 들어가지 않는다 — 확정해야 사용으로 센다(아래 안내 한 줄).
  */
  const plannedMinor = reservePlannedTotal(linked);
  const adjusted = !!r.balanceAdjust && r.balanceAdjust.minor !== 0;
  const statsLabel = [
    period ? null : '확보', '사용', plannedMinor > 0 ? '예정' : null, adjusted ? '잔고 맞춤' : null, '남음',
  ].filter(Boolean).join(' · ');
  return (
    <div className="bp-i" data-focus={focusKey}>
      <div className="debt-i rv-i">
        <button
          className={'rv-lock' + (locked ? ' on' : '')} onClick={onToggleProtect}
          aria-pressed={locked}
          aria-label={`${r.name} 보호 — ${locked ? '가용 한도에서 제외 중. 누르면 포함' : '가용 한도에 포함 중. 누르면 제외'}`}
          title={locked ? '가용 한도에서 제외' : '가용 한도에 포함'}
        >
          {locked ? <Icon.Lock size={14} /> : <Icon.Unlock size={14} />}
        </button>
        <button className="debt-i-main" onClick={onToggle} aria-expanded={open}>
          <span className="debt-n">{r.name}</span>
          {/*
            목록에는 남은 금액을 적는다(확보 − 연결된 실제 지출). 쓴 적이 없으면 확보액과 같다.
            확보액은 거래를 연결해도 줄지 않는다 — 줄어드는 것은 남은 금액이다.
          */}
          <span className="debt-d num">
            {period
              /* 기간 세이브(여행 · 경조사 같은 연간 예산) — 생활비처럼 '쓸 수 있음 / 예산' 으로 적는다. */
              ? (over
                ? <><b className="bp-over">초과 {formatAmount(-remainingMinor)}원</b> / {formatAmount(r.amountMinor)}원 예산</>
                : <>{formatAmount(remainingMinor)}원 쓸 수 있음 / {formatAmount(r.amountMinor)}원 예산</>)
              : over
                ? <b className="bp-over">초과 {formatAmount(-remainingMinor)}원</b>
                : <>남음 {formatAmount(remainingMinor)}원</>}
            {' · '}{locked ? '가용 한도에서 제외' : '가용 한도에 포함'}
          </span>
          {period && <span className="debt-d num rv-target">{period}</span>}
          {target && <span className="debt-d num rv-target">{target}</span>}
        </button>
        <button className="bp-e" onClick={onEdit} aria-label={`${r.name} 고치기`}>
          <Icon.Settings size={12} />
        </button>
        <button className="debt-x" onClick={onDelete} aria-label={`${r.name} 삭제`}>
          <Icon.X size={12} />
        </button>
      </div>
      {open && (
        <div className="rv-detail">
          <p className="bp-stats num" aria-label={`${r.name} ${statsLabel}`}>
            {!period && <span>확보 <b>{formatAmount(r.amountMinor)}</b></span>}
            <span>사용 <b>{formatAmount(usedMinor)}</b></span>
            {plannedMinor > 0 && <span>예정 <b>{formatAmount(plannedMinor)}</b></span>}
            {r.balanceAdjust && r.balanceAdjust.minor !== 0 && (
              <span title="잔고에 적은 금액과 장부(확보 − 사용)의 차이 — 남음은 잔고에 적은 금액을 따른다">
                잔고 맞춤 <b>{formatSigned(r.balanceAdjust.minor)}</b>
              </span>
            )}
            {over
              ? <span>남음 <b>0</b> · <b className="bp-over">초과 {formatAmount(-remainingMinor)}</b></span>
              : <span>남음 <b>{formatAmount(remainingMinor)}</b></span>}
          </p>
          {over && (
            <p className="bp-note">
              확보한 금액보다 {formatAmount(-remainingMinor)}원 더 썼습니다. 넘친 몫은 세이브 밖의 돈에서 나간 것으로 보고,
              가용 한도를 늘려 주지 않습니다.
            </p>
          )}
          {linked.length > 0 ? (
            <ul className="bp-ul" aria-label={`${r.name} 연결 거래`}>
              {linked.map((e) => {
                const actual = e.money?.status === 'actual';
                return (
                  <li key={e.id}>
                    <button className={'bp-li' + (actual ? '' : ' planned')} onClick={() => onEntryClick?.(e)}>
                      <span className="bp-li-d num">{fmtDayShort(e.startDate)}</span>
                      <span className="bp-li-t">
                        <i className={'bp-st' + (actual ? '' : ' plan')}>{actual ? '실제' : '예정'}</i>
                        {e.title.trim() || '(제목 없음)'}
                      </span>
                      <span className="bp-li-a num">{formatAmount(Math.abs(e.money?.amountMinor ?? 0))}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="bp-empty">아직 이 세이브에서 쓴 거래가 없습니다. 지출을 적을 때 &lsquo;세이브&rsquo; 칸에서 고릅니다.</p>
          )}
          {linked.some((e) => e.money?.status !== 'actual') && (
            <p className="bp-note">예정은 아직 쓴 돈이 아닙니다 — 확정하면 사용으로 셉니다.</p>
          )}
          {/* 줄의 톱니는 마우스를 올려야 보인다. 손가락으로 쓰는 화면에서도 고칠 자리가 보이게 둔다. */}
          <button className="chip rv-edit" onClick={onEdit}>확보액 · 목표 · 기간 고치기</button>
        </div>
      )}
    </div>
  );
}

function ReserveForm({
  draft, amountText, targetText, onDraft, onAmount, onTarget, onCancel, onSave, onArchive, focusKey,
}: {
  focusKey?: string;
  draft: Reserve;
  amountText: string;
  targetText: string;
  onDraft: (r: Reserve) => void;
  onAmount: (v: string) => void;
  onTarget: (v: string) => void;
  onCancel: () => void;
  onSave: () => void;
  /** 이미 있는 세이브만. 새로 만드는 중에는 보관할 것이 없다. */
  onArchive?: () => void;
}) {
  const locked = reserveProtectsFlag(draft);
  const enter = (e: KeyboardEvent<HTMLInputElement>) => { if (!isComposingEnter(e) && e.key === 'Enter') onSave(); };
  return (
    <div className="debt-f" data-focus={focusKey}>
      <input
        className="mod-input" placeholder="이름 (예: 비상금)" value={draft.name} autoFocus
        onChange={(e) => onDraft({ ...draft, name: e.target.value })}
        onKeyDown={enter}
      />
      <input
        className="mod-input num" inputMode="numeric" value={amountText} placeholder="0"
        aria-label="세이브 금액"
        onChange={(e) => onAmount(e.target.value)}
        onKeyDown={enter}
      />
      <button
        type="button" className={'rv-prot' + (locked ? ' on' : '')} aria-pressed={locked}
        onClick={() => onDraft({ ...draft, protected: !locked })}
      >
        {locked ? <Icon.Lock size={14} /> : <Icon.Unlock size={14} />}
        <span>{locked ? '가용 한도에서 제외' : '가용 한도에 포함'}</span>
      </button>
      <p className="bp-note">
        {locked
          ? '잠그면 이 금액만큼 쓸 수 있는 한도가 줄어듭니다. 잔고는 그대로입니다.'
          : '풀어도 세이브와 금액은 그대로 남습니다. 쓸 수 있는 한도에만 다시 포함됩니다.'}
      </p>
      <div className="debt-grid">
        <label>목표 금액 (선택)
          <input
            className="mod-input num" inputMode="numeric" value={targetText} placeholder="없음"
            onChange={(e) => onTarget(e.target.value)}
            onKeyDown={enter}
          />
        </label>
        <label>목표 날짜 (선택)
          <input
            type="date" className="mod-input" {...PICKER} value={draft.targetDate ?? ''}
            onChange={(e) => onDraft({ ...draft, targetDate: e.target.value || null })}
          />
        </label>
      </div>
      <p className="bp-note">목표는 표시만 합니다. 한도 계산에는 들어가지 않습니다.</p>
      <div className="debt-grid">
        <label>쓰는 기간 시작 (선택)
          <input
            type="date" className="mod-input" {...PICKER} value={draft.periodStart ?? ''}
            onChange={(e) => onDraft({ ...draft, periodStart: e.target.value || null })}
          />
        </label>
        <label>쓰는 기간 끝 (선택)
          <input
            type="date" className="mod-input" {...PICKER} value={draft.periodEnd ?? ''} min={draft.periodStart ?? undefined}
            onChange={(e) => onDraft({ ...draft, periodEnd: e.target.value || null })}
          />
        </label>
      </div>
      {periodProblem(draft)
        ? <p className="bp-note bp-over" role="alert">{periodProblem(draft)}</p>
        : (
          <p className="bp-note">
            여행 · 경조사처럼 정해진 기간에 쓸 돈이면 기간을 정합니다. 목록에 &lsquo;쓸 수 있음 / 예산&rsquo; 으로 보이고,
            가용 한도에서는 지금처럼 남은 금액이 빠집니다.
          </p>
        )}
      <div className="debt-f-a">
        {onArchive && (
          <button className="btn rv-arch-b" onClick={onArchive} title="일반 목록에서 숨김 · 보호 해제">
            보관
          </button>
        )}
        <button className="btn" onClick={onCancel}>취소</button>
        <button className="btn primary" onClick={onSave} disabled={!!periodProblem(draft)}>저장</button>
      </div>
      {onArchive && <p className="bp-note">보관: 일반 목록에서 숨김 · 보호 해제. 금액은 그대로 남고, 언제든 보관을 풀 수 있습니다.</p>}
    </div>
  );
}
