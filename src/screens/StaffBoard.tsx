import { useEffect, useMemo, useState } from 'react'
import type { AiStaff, Task } from '../types'
import { useData } from '../lib/data'
import { useLibrary, isOverdue } from '../lib/library'
import { useAuth } from '../lib/auth'
import { STAFF_GROUP_LABEL, countStaffStatus } from '../data/defaults'
import { watchRequests, recordToText, type RequestRecord } from '../lib/requests'
import { copyText, downloadText } from '../lib/integrations'
import { Panel, ProgressBar, ACCENT, StatusDot, StateBadge } from '../components/Ui'
import { Avatar } from '../components/Avatar'
import { Donut } from '../components/Charts'
import { IconCheck } from '../components/Icons'
import { AgentPanel } from '../components/AgentPanel'
import { SnsPanel, CheckPanel } from '../components/StaffWorkPanel'
import { ReportPanel, DevPanel } from '../components/LeadWorkPanel'
import { AskStaffModal } from '../components/AskStaffModal'

/* ============================================================
   AI社員ボード
   誰がいま何のタスクを持っているかを一覧で確認できます
   タスクをクリックすると、その仕事で作られた文面を読めます
   ============================================================ */

const STATUS_TEXT = { active: '稼働中', standby: '待機中', maintenance: 'メンテ中' } as const

function shortDate(d: string) {
  if (!d) return ''
  const [, m, day] = d.split('-')
  return m && day ? `${m}/${day}` : d
}

function when(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(
    d.getMinutes(),
  ).padStart(2, '0')}`
}

/** 比べやすい形にそろえます */
function norm(s: string): string {
  return s.replace(/[\s・、。「」『』【】（）()［］[\]:：,.／/-]/g, '').toLowerCase()
}

/** タスクの題名と、依頼の文章が同じ仕事を指しているかを、ゆるく判定します */
function related(title: string, request: string): boolean {
  const a = norm(title)
  const b = norm(request)
  if (!a || !b) return false
  if (a.includes(b) || b.includes(a)) return true
  for (let i = 0; i + 4 <= a.length; i += 1) {
    if (b.includes(a.slice(i, i + 4))) return true
  }
  return false
}

export function StaffBoard() {
  const { data } = useData()
  const [toCheck, setToCheck] = useState('')
  const [asking, setAsking] = useState<AiStaff | null>(null)
  const [prefill, setPrefill] = useState('')
  const { tasks, updateTask } = useLibrary()
  const { account, user } = useAuth()
  const [group, setGroup] = useState<'all' | 'core' | 'member' | 'staff'>('all')
  const [onlyBusy, setOnlyBusy] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)

  /* 各AIが実際に作った文面（依頼履歴と同じ元データ） */
  const [works, setWorks] = useState<RequestRecord[]>([])
  useEffect(() => watchRequests(Boolean(user), setWorks), [user])

  const [openTask, setOpenTask] = useState<{ task: Task; staff: AiStaff } | null>(null)
  const [openWorkId, setOpenWorkId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState('')

  const s = countStaffStatus(data.staff)

  /** 社員ごとのタスクをまとめる */
  const board = useMemo(() => {
    return data.staff.map((st) => {
      const mine = tasks.filter((t) => t.assignee === st.id)
      const done = mine.filter((t) => t.status === 'done')
      const open = mine.filter((t) => t.status !== 'done')
      const late = mine.filter(isOverdue)
      return {
        staff: st,
        tasks: mine,
        open,
        done,
        late,
        rate: mine.length ? Math.round((done.length / mine.length) * 100) : 0,
      }
    })
  }, [data.staff, tasks])

  const list = useMemo(() => {
    let l = board
    if (group !== 'all') l = l.filter((b) => b.staff.group === group)
    if (onlyBusy) l = l.filter((b) => b.open.length > 0)
    return l
  }, [board, group, onlyBusy])

  const totalOpen = board.reduce((n, b) => n + b.open.length, 0)
  const totalLate = board.reduce((n, b) => n + b.late.length, 0)
  const unassigned = tasks.filter((t) => !data.staff.some((st) => st.id === t.assignee) && t.status !== 'done')

  /** 社員ごとの「作った文面」の数 */
  const workCount = useMemo(() => {
    const m = new Map<string, number>()
    works.forEach((w) => m.set(w.staffId, (m.get(w.staffId) ?? 0) + 1))
    return m
  }, [works])

  /** 開いているタスクに結びつく文面 */
  const taskWorks = useMemo(() => {
    if (!openTask) return { hit: [] as RequestRecord[], other: [] as RequestRecord[] }
    const mine = works.filter((w) => w.staffId === openTask.staff.id)
    const hit = mine.filter((w) => related(openTask.task.title, w.request))
    const other = mine.filter((w) => !hit.includes(w))
    return { hit, other }
  }, [openTask, works])

  const toggle = (task: Task) =>
    void updateTask(task.id, { status: task.status === 'done' ? 'doing' : 'done' })

  const askForTask = (task: Task, staff: AiStaff) => {
    setPrefill(
      `「${task.title}」の中身を実際に作ってください。説明ではなく、そのまま使える完成した文面でお願いします。`,
    )
    setAsking(staff)
    setOpenTask(null)
  }

  const doCopy = async (w: RequestRecord) => {
    if (await copyText(recordToText(w))) {
      setCopiedId(w.id)
      window.setTimeout(() => setCopiedId(''), 1800)
    }
  }

  /** 文面カード（タスク詳細の中で使います） */
  const WorkCard = ({ w }: { w: RequestRecord }) => {
    const open = openWorkId === w.id
    return (
      <li className="panel p-2.5">
        <button type="button" onClick={() => setOpenWorkId(open ? null : w.id)} className="w-full text-left">
          <p className="flex items-center gap-2 flex-wrap">
            <span className="text-[12px] font-bold text-cyan-200">{w.staffName}</span>
            <span className="text-[9px] text-slate-600 font-num ml-auto">{when(w.createdAt)}</span>
          </p>
          <p className="text-[12px] text-slate-100 mt-1 leading-snug">{w.request}</p>
          {!open && (
            <p className="text-[11px] text-slate-500 mt-1 leading-relaxed line-clamp-2">
              {w.deliverable ?? w.answer}
            </p>
          )}
          <p className="text-[10px] text-cyan-300 mt-1.5">{open ? '閉じる ▲' : '文面を全部読む ▼'}</p>
        </button>

        {open && (
          <div className="mt-2.5 pt-2.5 border-t border-white/10 space-y-2.5">
            {w.extra && (
              <p className="text-[11px] text-slate-400">
                条件：<span className="text-slate-200">{w.extra}</span>
              </p>
            )}
            <div>
              <p className="text-[10px] text-slate-500 mb-1">回答</p>
              <p className="text-[12px] text-slate-100 leading-relaxed whitespace-pre-wrap">{w.answer}</p>
            </div>
            {w.deliverable && (
              <div className="panel p-2.5">
                <p className="text-[10px] text-slate-500 mb-1">作った文面（そのまま使えます）</p>
                <pre className="text-[12px] text-slate-100 whitespace-pre-wrap font-sans leading-relaxed max-h-[340px] overflow-y-auto">
                  {w.deliverable}
                </pre>
              </div>
            )}
            {(w.points?.length ?? 0) > 0 && (
              <div>
                <p className="text-[10px] text-slate-500 mb-1">押さえておきたい点</p>
                <ul className="space-y-1">
                  {w.points!.map((p, i) => (
                    <li key={i} className="flex gap-1.5 text-[11px] text-slate-200">
                      <IconCheck className="w-3.5 h-3.5 text-cyan-300 shrink-0 mt-0.5" />
                      {p}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="flex flex-wrap gap-2 items-center">
              <button
                type="button"
                onClick={() => void doCopy(w)}
                className={`text-[11px] px-3 py-1.5 rounded-lg ring-1 transition ${
                  copiedId === w.id
                    ? 'text-emerald-300 ring-emerald-400/40 bg-emerald-400/10'
                    : 'text-cyan-200 ring-cyan-400/40 hover:bg-cyan-400/15'
                }`}
              >
                {copiedId === w.id ? 'コピーしました' : 'この文面をコピー'}
              </button>
              <button
                type="button"
                onClick={() => downloadText(`${w.staffName}-${w.createdAt.slice(0, 10)}.txt`, recordToText(w))}
                className="text-[11px] px-3 py-1.5 rounded-lg text-slate-300 ring-1 ring-white/10 hover:ring-cyan-400/40 hover:text-cyan-200 transition"
              >
                保存
              </button>
              <StateBadge text={w.provider} />
            </div>
          </div>
        )}
      </li>
    )
  }

  return (
    <div className="space-y-3">
      {/* AI社員に実際の仕事を頼む */}
      <AgentPanel />

      <div className="layout-grid grid grid-cols-1 xl:grid-cols-2 gap-3">
        <ReportPanel />
        <DevPanel />
      </div>

      <div className="layout-grid grid grid-cols-1 xl:grid-cols-2 gap-3">
        <SnsPanel onSendToCheck={setToCheck} />
        <CheckPanel initialText={toCheck} />
      </div>

      {/* 全体のようす */}
      <div className="layout-grid grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <Panel title="AI社員の稼働">
          <div className="flex items-center gap-3">
            <Donut value={s.rate} size={78} accent="green" />
            <ul className="text-[10px] space-y-1">
              <li className="flex justify-between gap-3">
                <span className="text-emerald-300">稼働中</span>
                <span className="font-num text-slate-100">{s.active}人</span>
              </li>
              <li className="flex justify-between gap-3">
                <span className="text-amber-300">待機中</span>
                <span className="font-num text-slate-100">{s.standby}人</span>
              </li>
              <li className="flex justify-between gap-3">
                <span className="text-slate-400">合計</span>
                <span className="font-num text-slate-100">{s.total}人</span>
              </li>
            </ul>
          </div>
        </Panel>

        <Panel title="進行中のタスク">
          <p className="font-num text-[26px] font-bold text-cyan-300 leading-none">{totalOpen}</p>
          <p className="text-[10px] text-slate-400 mt-1">件が進行中です</p>
        </Panel>

        <Panel title="期限切れ">
          <p
            className={`font-num text-[26px] font-bold leading-none ${
              totalLate > 0 ? 'text-red-400' : 'text-emerald-400'
            }`}
          >
            {totalLate}
          </p>
          <p className="text-[10px] text-slate-400 mt-1">
            {totalLate > 0 ? '対応が必要です' : '遅れはありません'}
          </p>
        </Panel>

        <Panel title="作られた文面">
          <p className="font-num text-[26px] font-bold text-slate-100 leading-none">{works.length}</p>
          <p className="text-[10px] text-slate-400 mt-1">件を保存しています</p>
        </Panel>
      </div>

      {/* 絞り込み */}
      <div className="panel px-3 py-2 flex flex-wrap items-center gap-2">
        {(['all', 'core', 'member', 'staff'] as const).map((g) => (
          <button
            key={g}
            type="button"
            onClick={() => setGroup(g)}
            className={`text-[11px] px-2.5 py-1.5 rounded-md transition ${
              group === g
                ? 'bg-cyan-400/15 text-cyan-200 ring-1 ring-cyan-400/40'
                : 'text-slate-400 ring-1 ring-white/10 hover:text-slate-100'
            }`}
          >
            {g === 'all' ? 'すべて' : STAFF_GROUP_LABEL[g]}
          </button>
        ))}
        <span className="w-px h-4 bg-white/10 mx-1" />
        <button
          type="button"
          onClick={() => setOnlyBusy((v) => !v)}
          className={`text-[11px] px-2.5 py-1.5 rounded-md transition ${
            onlyBusy
              ? 'bg-cyan-400/15 text-cyan-200 ring-1 ring-cyan-400/40'
              : 'text-slate-400 ring-1 ring-white/10 hover:text-slate-100'
          }`}
        >
          タスクを持つ人だけ表示
        </button>
        <span className="ml-auto text-[10px] text-slate-500">{list.length}人を表示中</span>
      </div>

      <p className="text-[11px] text-cyan-200 bg-cyan-400/10 ring-1 ring-cyan-400/30 rounded-lg px-3 py-2">
        タスクの名前を押すと、その仕事で作られた文面を読めます。まだ無いときは、その場でAIに作らせられます。
      </p>

      {/* 社員ごとのカード */}
      <div className="inner-grid grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-3">
        {list.map((b) => {
          const a = ACCENT[b.staff.accent]
          const opened = openId === b.staff.id
          const shown = opened ? b.tasks : b.tasks.slice(0, 4)
          const made = workCount.get(b.staff.id) ?? 0
          return (
            <section key={b.staff.id} className="panel p-3">
              {/* 見出し */}
              <div className="flex items-start gap-2.5">
                <Avatar name={b.staff.name} src={b.staff.avatar} accent={b.staff.accent} size={46} />
                <div className="min-w-0 flex-1">
                  <p className={`text-[13px] font-bold ${a.text} truncate`}>{b.staff.name}</p>
                  {b.staff.nameEn && <p className="text-[9px] text-slate-600">{b.staff.nameEn}</p>}
                  <p className="text-[10px] text-slate-400 truncate">{b.staff.role}</p>
                  <p className="flex items-center gap-1 text-[10px] mt-0.5">
                    <StatusDot
                      tone={
                        b.staff.status === 'active' ? 'green' : b.staff.status === 'standby' ? 'amber' : 'red'
                      }
                    />
                    <span className={b.staff.status === 'active' ? 'text-emerald-300' : 'text-amber-300'}>
                      {STATUS_TEXT[b.staff.status]}
                    </span>
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <p className="font-num text-[18px] font-bold text-slate-100 leading-none">{b.open.length}</p>
                  <p className="text-[9px] text-slate-500">進行中</p>
                  {b.late.length > 0 && <p className="text-[9px] text-red-400 mt-0.5">遅れ {b.late.length}</p>}
                  {made > 0 && <p className="text-[9px] text-cyan-300 mt-0.5">文面 {made}</p>}
                </div>
              </div>

              {/* 進捗 */}
              <div className="mt-2.5">
                <div className="flex justify-between text-[9px] text-slate-500 mb-1">
                  <span>
                    完了 {b.done.length} / {b.tasks.length} 件
                  </span>
                  <span className="font-num">{b.rate}%</span>
                </div>
                <ProgressBar value={b.rate} accent="gradient" height={5} />
              </div>

              {/* タスク一覧 */}
              <ul className="mt-2.5 space-y-1">
                {b.tasks.length === 0 && (
                  <li className="text-[10px] text-slate-600 py-2 text-center">
                    担当しているタスクはありません
                  </li>
                )}
                {shown.map((t) => {
                  const late = isOverdue(t)
                  const hasWork = works.some((w) => w.staffId === b.staff.id && related(t.title, w.request))
                  return (
                    <li key={t.id} className="flex items-center gap-2 px-2 py-1.5 rounded-lg bg-white/[0.03]">
                      <button
                        type="button"
                        onClick={() => toggle(t)}
                        disabled={!account.canEdit}
                        aria-label={t.status === 'done' ? '未完了に戻す' : '完了にする'}
                        className={`w-4 h-4 shrink-0 rounded grid place-content-center ring-1 transition ${
                          t.status === 'done'
                            ? 'bg-emerald-400/20 ring-emerald-400/40 text-emerald-300'
                            : 'ring-white/15 text-transparent hover:ring-cyan-400/50'
                        } disabled:opacity-40`}
                      >
                        <IconCheck className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setOpenTask({ task: t, staff: b.staff })
                          setOpenWorkId(null)
                        }}
                        className={`text-[11px] truncate flex-1 text-left hover:text-cyan-200 transition ${
                          t.status === 'done' ? 'text-slate-500 line-through' : 'text-slate-200'
                        }`}
                      >
                        {t.title}
                      </button>
                      {hasWork && (
                        <span className="text-[9px] px-1 rounded text-cyan-300 ring-1 ring-cyan-400/30 shrink-0">
                          文面
                        </span>
                      )}
                      {t.priority === 'high' && t.status !== 'done' && (
                        <span className="text-[9px] px-1 rounded text-red-300 ring-1 ring-red-400/30 shrink-0">
                          高
                        </span>
                      )}
                      {t.due && (
                        <span
                          className={`text-[9px] font-num shrink-0 ${late ? 'text-red-400' : 'text-slate-500'}`}
                        >
                          {shortDate(t.due)}
                        </span>
                      )}
                    </li>
                  )
                })}
              </ul>

              {b.tasks.length > 4 && (
                <button
                  type="button"
                  onClick={() => setOpenId(opened ? null : b.staff.id)}
                  className="mt-2 w-full py-1.5 rounded-lg text-[10px] text-slate-400 ring-1 ring-white/10 hover:text-cyan-200 hover:ring-cyan-400/40 transition"
                >
                  {opened ? '閉じる' : `残り ${b.tasks.length - 4} 件をすべて表示`}
                </button>
              )}

              {/* この社員に仕事を頼む */}
              <button
                type="button"
                onClick={() => {
                  setPrefill('')
                  setAsking(b.staff)
                }}
                className="ask-btn-sm mt-2 w-full py-2.5 rounded-lg text-[12px]"
              >
                {b.staff.name}に依頼する
              </button>
            </section>
          )
        })}
      </div>

      <AskStaffModal
        staff={asking}
        initialRequest={prefill}
        onClose={() => {
          setAsking(null)
          setPrefill('')
        }}
      />

      {/* タスクの詳細（作られた文面） */}
      {openTask && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm overflow-y-auto"
          onClick={() => setOpenTask(null)}
          role="presentation"
        >
          <div className="min-h-full flex items-start justify-center p-3 sm:p-6">
            <div
              className="panel w-full max-w-[720px] p-4 sm:p-5 my-4"
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
            >
              <div className="flex items-start gap-3 pb-3 border-b border-white/10">
                <Avatar
                  name={openTask.staff.name}
                  src={openTask.staff.avatar}
                  accent={openTask.staff.accent}
                  size={46}
                />
                <div className="min-w-0 flex-1">
                  <p className="text-[10px] text-slate-500">
                    {openTask.staff.name}　{openTask.task.status === 'done' ? '完了' : '進行中'}
                  </p>
                  <p className="text-[15px] font-bold text-slate-100 leading-snug mt-0.5">
                    {openTask.task.title}
                  </p>
                  {openTask.task.due && (
                    <p className="text-[10px] text-slate-500 mt-0.5 font-num">期限 {openTask.task.due}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setOpenTask(null)}
                  aria-label="閉じる"
                  className="w-9 h-9 grid place-content-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/10 transition text-[16px]"
                >
                  ✕
                </button>
              </div>

              {taskWorks.hit.length > 0 ? (
                <div className="mt-3">
                  <p className="text-[12px] font-bold text-slate-200 mb-2">
                    この仕事で作られた文面（{taskWorks.hit.length}件）
                  </p>
                  <ul className="space-y-2">
                    {taskWorks.hit.map((w) => (
                      <WorkCard key={w.id} w={w} />
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="mt-3 rounded-xl px-3 py-3 ring-1 ring-amber-400/30 bg-amber-400/10">
                  <p className="text-[12px] text-amber-200 leading-relaxed">
                    このタスクは<b>題名だけ</b>が登録されていて、中身の文面はまだありません。
                  </p>
                  <p className="text-[11px] text-amber-200/80 mt-1 leading-relaxed">
                    下のボタンを押すと、{openTask.staff.name}が実際の文面を作り、ここと「依頼履歴」に保存されます。
                  </p>
                </div>
              )}

              {account.canEdit && (
                <button
                  type="button"
                  onClick={() => askForTask(openTask.task, openTask.staff)}
                  className="ask-btn mt-3 w-full py-3.5 rounded-xl text-[14px]"
                >
                  {taskWorks.hit.length > 0
                    ? `${openTask.staff.name}に作り直してもらう`
                    : `${openTask.staff.name}にこの仕事の文面を作ってもらう`}
                </button>
              )}

              {taskWorks.other.length > 0 && (
                <div className="mt-4 pt-3 border-t border-white/10">
                  <p className="text-[12px] font-bold text-slate-200 mb-2">
                    {openTask.staff.name}が作った、ほかの文面（{taskWorks.other.length}件）
                  </p>
                  <ul className="space-y-2">
                    {taskWorks.other.slice(0, 10).map((w) => (
                      <WorkCard key={w.id} w={w} />
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 担当が外れているタスク */}
      {unassigned.length > 0 && (
        <Panel title={`担当が決まっていないタスク（${unassigned.length}件）`}>
          <ul className="space-y-1.5">
            {unassigned.map((t) => (
              <li key={t.id} className="panel px-2.5 py-2 flex items-center gap-2">
                <span className="text-[11px] text-slate-200 truncate flex-1">{t.title}</span>
                <StateBadge text="担当なし" tone="warn" />
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[10px] text-slate-500">
            経営ダッシュボードの「タスク管理」から、担当を割り当てられます
          </p>
        </Panel>
      )}
    </div>
  )
}
