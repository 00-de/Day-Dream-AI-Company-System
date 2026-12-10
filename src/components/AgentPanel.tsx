import { useEffect, useMemo, useState } from 'react'
import * as firebaseLib from '../lib/firebase'
import { useAuth } from '../lib/auth'
import { copyText, downloadText } from '../lib/integrations'
import { Panel, StateBadge } from './Ui'
import { IconCheck } from './Icons'

/* firebase.ts の書き方が違っても動くように、ゆるく取り出します */
const FB = firebaseLib as Record<string, unknown>
const store = (FB.db ?? FB.firestore ?? FB.database ?? null) as never
const configured = Boolean(FB.isFirebaseConfigured ?? store)

/* ============================================================
   自動レポート（悠真AI）
   AIが作った文面を、一覧から選んで全文で読めます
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

/* 項目名の日本語ラベル（知らない項目はキー名をそのまま出します） */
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

/* 一覧・詳細に出さない内部項目 */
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

/* 中身がある項目だけを、表示できる形に整えます */
function sectionsOf(r: ReportRecord): { label: string; lines: string[] }[] {
  const out: { label: string; lines: string[] }[] = []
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
    if (lines.length > 0) out.push({ label: LABELS[k] ?? k, lines })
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

/* ============================================================ */

export function AutoReportPanel() {
  const { user } = useAuth()
  const [reports, setReports] = useState<ReportRecord[]>([])
  const [openId, setOpenId] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!configured || !store) return
    let stop = () => {}
    let alive = true
    ;(async () => {
      try {
        const { collection, onSnapshot, orderBy, query, limit } = await import('firebase/firestore')
        const q = query(collection(store, 'reports'), orderBy('createdAt', 'desc'), limit(60))
        const un = onSnapshot(
          q,
          (snap) => {
            if (!alive) return
            setReports(snap.docs.map((d) => ({ id: d.id, ...(d.data() as AnyRecord) }) as ReportRecord))
          },
          () => {},
        )
        stop = un
      } catch {
        /* 読み込めないときは、何も表示しません */
      }
    })()
    return () => {
      alive = false
      stop()
    }
  }, [user])

  const latest = reports[0]
  const rest = useMemo(() => reports.slice(1), [reports])
  const current = useMemo(() => reports.find((r) => r.id === openId) ?? null, [reports, openId])

  const doCopy = async (r: ReportRecord) => {
    if (await copyText(reportToText(r))) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    }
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
          onClick={() => setOpenId(null)}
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
                onClick={() => setOpenId(null)}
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
                <div key={s.label}>
                  <p className="text-[11px] text-slate-500 mb-1.5">{s.label}</p>
                  <ul className="space-y-1.5">
                    {s.lines.map((x, i) => (
                      <li key={i} className="flex gap-2 text-[13px] text-slate-100 leading-relaxed">
                        <IconCheck className="w-4 h-4 text-cyan-300 shrink-0 mt-0.5" />
                        <span className="whitespace-pre-wrap">{x}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}

              <div className="flex flex-wrap gap-2 items-center pt-2 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => void doCopy(current)}
                  className={`text-[12px] px-3 py-2 rounded-lg ring-1 transition ${
                    copied
                      ? 'text-emerald-300 ring-emerald-400/40 bg-emerald-400/10'
                      : 'text-cyan-200 ring-cyan-400/40 hover:bg-cyan-400/15'
                  }`}
                >
                  {copied ? 'コピーしました' : '全文をコピー'}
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
