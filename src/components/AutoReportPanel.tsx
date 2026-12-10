import { useEffect, useMemo, useRef, useState } from 'react'
import * as firebaseLib from '../lib/firebase'
import { useAuth } from '../lib/auth'
import { copyText, downloadText } from '../lib/integrations'
import { watchRequests, recordToText, type RequestRecord } from '../lib/requests'
import { Panel, StateBadge } from './Ui'
import { IconCheck } from './Icons'

/* firebase.ts の書き方が違っても動くように、ゆるく取り出します */
const FB = firebaseLib as Record<string, unknown>
const store = (FB.db ?? FB.firestore ?? FB.database ?? null) as never
const configured = Boolean(FB.isFirebaseConfigured ?? store)

/* ============================================================
   自動レポート（悠真AI）
   ・レポートの全文を読めます
   ・「進んだこと」を押すと、その社員が実際に作った文面が開きます
   ============================================================ */

type AnyRecord = Record<string, unknown>

export interface ReportRecord extends AnyRecord {
  id: string
  job?: string
  title?: string
  summary?: string
  staff?: string
  provider?: string
  createdAt?: string
}

const LABELS: Record<string, string> = {
  progressed: '進んだこと',
  progress: '進んだこと',
  done: '進んだこと',
  concerns: '気になること',
  risks: '気になること',
  issues: '気になること',
  decisions: '判断してほしいこと',
  judge: '判断してほしいこと',
  today: '今日やること',
  todo: '今日やること',
  nextActions: '次にやること',
  next: '次にやること',
  highlights: '注目したいこと',
  overdue: '期限が過ぎているもの',
  points: '押さえておきたい点',
  tasks: '関連タスク',
  notes: 'メモ',
}

const HIDDEN = new Set([
  'id',
  'job',
  'title',
  'summary',
  'staff',
  'provider',
  'createdAt',
  'created_at',
  'updatedAt',
  'ts',
  'key',
])

const JOB_LABEL: Record<string, string> = {
  'daily-report': '日報',
  'weekly-report': '週報',
  'overdue-check': '期限チェック',
}

function jobOf(r: ReportRecord): string {
  return JOB_LABEL[r.job ?? ''] ?? (r.job ? String(r.job) : 'レポート')
}

function when(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso)
  const w = ['日', '月', '火', '水', '木', '金', '土'][d.getDay()]
  return `${d.getMonth() + 1}/${d.getDate()}（${w}）${String(d.getHours()).padStart(2, '0')}:${String(
    d.getMinutes(),
  ).padStart(2, '0')}`
}

function sectionsOf(r: ReportRecord): { key: string; label: string; lines: string[] }[] {
  const out: { key: string; label: string; lines: string[] }[] = []
  const order = Object.keys(LABELS)
  const keys = [
    ...order.filter((k) => k in r),
    ...Object.keys(r).filter((k) => !HIDDEN.has(k) && !(k in LABELS)),
  ]
  const seen = new Set<string>()

  keys.forEach((k) => {
    if (seen.has(k) || HIDDEN.has(k)) return
    seen.add(k)
    const v = r[k]
    let lines: string[] = []
    if (Array.isArray(v)) {
      lines = v
        .map((x) =>
          typeof x === 'string' ? x : x && typeof x === 'object' ? Object.values(x).join(' / ') : String(x),
        )
        .filter((x) => x.trim().length > 0)
    } else if (typeof v === 'string' && v.trim().length > 0) {
      lines = [v]
    }
    if (lines.length > 0) out.push({ key: k, label: LABELS[k] ?? k, lines })
  })
  return out
}

function reportToText(r: ReportRecord): string {
  const head = [
    `${jobOf(r)}　${when(r.createdAt)}`,
    r.title ? `\n【${r.title}】` : '',
    r.summary ? `\n${r.summary}` : '',
  ].join('')
  const body = sectionsOf(r)
    .map((s) => `\n\n■ ${s.label}\n` + s.lines.map((x) => `・${x}`).join('\n'))
    .join('')
  return `${head}${body}\n\n（${r.staff ?? '悠真AI'}／${r.provider ?? 'AI'}）`
}

/* 文章の中に出てくる社員名を見つけます（「宗一AI」など） */
function staffInLine(line: string, names: string[]): string | null {
  const hit = names.find((n) => n.length > 1 && line.includes(n))
  return hit ?? null
}

/* ============================================================ */

export function AutoReportPanel() {
  const { user } = useAuth()
  const [reports, setReports] = useState<ReportRecord[]>([])
  const [works, setWorks] = useState<RequestRecord[]>([])
  const [openId, setOpenId] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [copied, setCopied] = useState(false)
  const [focusStaff, setFocusStaff] = useState<string | null>(null)
  const [openWorkId, setOpenWorkId] = useState<string | null>(null)
  const worksRef = useRef<HTMLDivElement | null>(null)

  /* レポートを読み込みます */
  useEffect(() => {
    if (!configured || !store) return
    let stop = () => {}
    let alive = true
    ;(async () => {
      try {
        const { collection, onSnapshot, orderBy, query, limit } = await import('firebase/firestore')
        const q = query(collection(store, 'reports'), orderBy('createdAt', 'desc'), limit(60))
        stop = onSnapshot(
          q,
          (snap) => {
            if (!alive) return
            setReports(snap.docs.map((d) => ({ id: d.id, ...(d.data() as AnyRecord) }) as ReportRecord))
          },
          () => {},
        )
      } catch {
        /* 読み込めないときは、何も表示しません */
      }
    })()
    return () => {
      alive = false
      stop()
    }
  }, [user])

  /* 各AIが実際に作った文面（依頼履歴と同じ元データ）を読み込みます */
  useEffect(() => watchRequests(Boolean(user), setWorks), [user])

  const latest = reports[0]
  const rest = useMemo(() => reports.slice(1), [reports])
  const current = useMemo(() => reports.find((r) => r.id === openId) ?? null, [reports, openId])

  const staffNames = useMemo(() => {
    const s = new Set<string>()
    works.forEach((w) => w.staffName && s.add(w.staffName))
    return [...s]
  }, [works])

  /* レポートの期間に合わせて、その間に作られた文面を集めます */
  const relatedWorks = useMemo(() => {
    if (!current) return []
    const end = new Date(current.createdAt ?? Date.now()).getTime()
    if (Number.isNaN(end)) return works.slice(0, 20)
    const days = current.job === 'weekly-report' ? 8 : 2
    const start = end - days * 86400000
    const inRange = works.filter((w) => {
      const t = new Date(w.createdAt).getTime()
      return !Number.isNaN(t) && t <= end + 3600000 && t >= start
    })
    return inRange.length > 0 ? inRange : works.slice(0, 10)
  }, [current, works])

  const shownWorks = useMemo(
    () => (focusStaff ? relatedWorks.filter((w) => w.staffName === focusStaff) : relatedWorks),
    [relatedWorks, focusStaff],
  )

  const doCopy = async (r: ReportRecord) => {
    if (await copyText(reportToText(r))) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    }
  }

  const jumpTo = (name: string) => {
    setFocusStaff(name)
    const first = relatedWorks.find((w) => w.staffName === name)
    setOpenWorkId(first ? first.id : null)
    window.setTimeout(() => worksRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60)
  }

  const closeModal = () => {
    setOpenId(null)
    setFocusStaff(null)
    setOpenWorkId(null)
  }

  return (
    <>
      <Panel title="自動レポート（悠真AI）">
        {!latest ? (
          <div className="text-center py-6">
            <p className="text-[12px] text-slate-500">まだレポートがありません</p>
            <p className="text-[10px] text-slate-600 mt-1 leading-relaxed">
              毎朝7時に、悠真AIが前日の状況をまとめます
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => setOpenId(latest.id)}
              className="w-full text-left panel p-2.5 hover:ring-cyan-400/40 transition"
            >
              <p className="flex items-center gap-2 flex-wrap">
                <StateBadge text={jobOf(latest)} />
                <span className="text-[9px] text-slate-500 font-num">{when(latest.createdAt)}</span>
              </p>
              {latest.title && (
                <p className="text-[13px] font-bold text-cyan-200 mt-1.5 leading-snug">{latest.title}</p>
              )}
              {latest.summary && (
                <p className="text-[11px] text-slate-300 mt-1 leading-relaxed line-clamp-4">{latest.summary}</p>
              )}
              <p className="text-[10px] text-cyan-300 mt-2">全文を読む ▸</p>
            </button>

            {rest.length > 0 && (
              <div>
                <button
                  type="button"
                  onClick={() => setShowAll((v) => !v)}
                  className="w-full text-[10px] text-slate-400 hover:text-cyan-200 py-1.5 transition"
                >
                  {showAll ? '過去のレポートを閉じる ▲' : `過去のレポート ${rest.length}件を見る ▼`}
                </button>
                {showAll && (
                  <ul className="space-y-1 mt-1 max-h-[280px] overflow-y-auto">
                    {rest.map((r) => (
                      <li key={r.id}>
                        <button
                          type="button"
                          onClick={() => setOpenId(r.id)}
                          className="w-full text-left px-2.5 py-2 rounded-lg ring-1 ring-white/10 hover:ring-cyan-400/40 hover:bg-white/[0.04] transition"
                        >
                          <p className="flex items-center gap-2">
                            <span className="text-[9px] text-slate-500 font-num shrink-0">
                              {when(r.createdAt)}
                            </span>
                            <span className="text-[9px] text-slate-500 shrink-0">{jobOf(r)}</span>
                          </p>
                          <p className="text-[11px] text-slate-200 mt-0.5 leading-snug line-clamp-2">
                            {r.title ?? r.summary ?? '（内容なし）'}
                          </p>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}
      </Panel>

      {current && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={closeModal}
          role="presentation"
        >
          <div
            className="panel w-full sm:max-w-2xl max-h-[92dvh] overflow-y-auto overscroll-contain rounded-t-2xl sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
          >
            <div className="sticky top-0 bg-night-950/95 backdrop-blur px-4 py-3 border-b border-white/10 flex items-center gap-2">
              <StateBadge text={jobOf(current)} />
              <span className="text-[10px] text-slate-500 font-num">{when(current.createdAt)}</span>
              <button
                type="button"
                onClick={closeModal}
                className="ml-auto text-[12px] text-slate-400 hover:text-slate-100 px-2 py-1"
                aria-label="閉じる"
              >
                ✕ 閉じる
              </button>
            </div>

            <div className="p-4 space-y-4">
              {current.title && (
                <h3 className="text-[17px] font-bold text-cyan-200 leading-snug">{current.title}</h3>
              )}

              {current.summary && (
                <p className="text-[13px] text-slate-100 leading-relaxed whitespace-pre-wrap">
                  {current.summary}
                </p>
              )}

              {sectionsOf(current).map((s) => (
                <div key={s.key}>
                  <p className="text-[11px] text-slate-500 mb-1.5">{s.label}</p>
                  <ul className="space-y-1.5">
                    {s.lines.map((x, i) => {
                      const name = staffInLine(x, staffNames)
                      return (
                        <li key={i} className="flex gap-2 text-[13px] text-slate-100 leading-relaxed">
                          <IconCheck className="w-4 h-4 text-cyan-300 shrink-0 mt-0.5" />
                          <span className="whitespace-pre-wrap flex-1">
                            {x}
                            {name && (
                              <button
                                type="button"
                                onClick={() => jumpTo(name)}
                                className="ml-2 align-middle text-[11px] px-2 py-0.5 rounded-md text-cyan-200 ring-1 ring-cyan-400/40 hover:bg-cyan-400/15 transition whitespace-nowrap"
                              >
                                作った文面を見る ▸
                              </button>
                            )}
                          </span>
                        </li>
                      )
                    })}
                  </ul>
                </div>
              ))}

              {/* 各AIが実際に作った文面 */}
              <div ref={worksRef} className="pt-3 border-t border-white/10">
                <div className="flex items-center gap-2 flex-wrap mb-2">
                  <p className="text-[12px] font-bold text-slate-200">各AIが作った文面</p>
                  <span className="text-[10px] text-slate-500">{shownWorks.length}件</span>
                  {focusStaff && (
                    <button
                      type="button"
                      onClick={() => setFocusStaff(null)}
                      className="ml-auto text-[10px] text-cyan-300 hover:text-cyan-100"
                    >
                      {focusStaff} だけ表示中 ／ すべて見る
                    </button>
                  )}
                </div>

                {shownWorks.length === 0 ? (
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    この期間に保存された文面はありません。
                    <br />
                    「AI社員」画面から依頼すると、作った文面がここと「依頼履歴」に残ります。
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {shownWorks.map((w) => {
                      const open = openWorkId === w.id
                      return (
                        <li key={w.id} className="panel p-2.5">
                          <button
                            type="button"
                            onClick={() => setOpenWorkId(open ? null : w.id)}
                            className="w-full text-left"
                          >
                            <p className="flex items-center gap-2 flex-wrap">
                              <span className="text-[12px] font-bold text-cyan-200">{w.staffName}</span>
                              <span className="text-[9px] text-slate-500">{w.staffRole}</span>
                              <span className="text-[9px] text-slate-600 font-num ml-auto">
                                {when(w.createdAt)}
                              </span>
                            </p>
                            <p className="text-[12px] text-slate-100 mt-1 leading-snug">{w.request}</p>
                            {!open && (
                              <p className="text-[11px] text-slate-500 mt-1 leading-relaxed line-clamp-2">
                                {w.deliverable ?? w.answer}
                              </p>
                            )}
                            <p className="text-[10px] text-cyan-300 mt-1.5">
                              {open ? '閉じる ▲' : '文面を全部読む ▼'}
                            </p>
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
                                <p className="text-[12px] text-slate-100 leading-relaxed whitespace-pre-wrap">
                                  {w.answer}
                                </p>
                              </div>
                              {w.deliverable && (
                                <div className="panel p-2.5">
                                  <p className="text-[10px] text-slate-500 mb-1">作った文面（そのまま使えます）</p>
                                  <pre className="text-[12px] text-slate-100 whitespace-pre-wrap font-sans leading-relaxed max-h-[360px] overflow-y-auto">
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
                                  onClick={() => void copyText(recordToText(w))}
                                  className="text-[11px] px-3 py-1.5 rounded-lg text-cyan-200 ring-1 ring-cyan-400/40 hover:bg-cyan-400/15 transition"
                                >
                                  この文面をコピー
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    downloadText(
                                      `${w.staffName}-${w.createdAt.slice(0, 10)}.txt`,
                                      recordToText(w),
                                    )
                                  }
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
                    })}
                  </ul>
                )}
              </div>

              <div className="flex flex-wrap gap-2 items-center pt-3 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => void doCopy(current)}
                  className={`text-[12px] px-3 py-2 rounded-lg ring-1 transition ${
                    copied
                      ? 'text-emerald-300 ring-emerald-400/40 bg-emerald-400/10'
                      : 'text-cyan-200 ring-cyan-400/40 hover:bg-cyan-400/15'
                  }`}
                >
                  {copied ? 'コピーしました' : 'レポート全文をコピー'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadText(
                      `${jobOf(current)}-${(current.createdAt ?? '').slice(0, 10)}.txt`,
                      reportToText(current),
                    )
                  }
                  className="text-[12px] px-3 py-2 rounded-lg text-slate-300 ring-1 ring-white/10 hover:ring-cyan-400/40 hover:text-cyan-200 transition"
                >
                  保存
                </button>
                <span className="ml-auto text-[10px] text-slate-500">
                  {current.staff ?? '悠真AI'}／{current.provider ?? 'AI'}
                </span>
              </div>

              <details className="pt-1">
                <summary className="text-[10px] text-slate-600 cursor-pointer hover:text-slate-400">
                  元データを見る
                </summary>
                <pre className="mt-2 text-[10px] text-slate-500 bg-night-950/70 rounded-lg p-2.5 overflow-x-auto whitespace-pre-wrap">
                  {JSON.stringify(current, null, 2)}
                </pre>
              </details>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
