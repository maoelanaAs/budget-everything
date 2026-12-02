import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { BackHead, Bar, Icon, Loading } from '../components'
import { useDebts, useDebtTx } from '../data'
import { debtStats, dirLabel, dueBadge, type DebtStat } from '../debts'
import { rp } from '../format'

export default function Debts() {
  const debts = useDebts()
  const dtx = useDebtTx()
  const [tab, setTab] = useState<'open' | 'done'>('open')
  const stats = useMemo(() => debtStats(debts.data ?? [], dtx.data ?? []), [debts.data, dtx.data])
  const open = stats.filter((s) => !s.settled)
  const done = stats.filter((s) => s.settled)
  const owe = open.filter((s) => s.debt.direction === 'owe').reduce((x, s) => x + s.remaining, 0)
  const owed = open.filter((s) => s.debt.direction === 'owed').reduce((x, s) => x + s.remaining, 0)
  const net = owed - owe

  // kelompokkan per orang (tanpa membedakan huruf besar/kecil)
  const groups = useMemo(() => {
    const m = new Map<string, { person: string; items: DebtStat[] }>()
    for (const s of tab === 'open' ? open : done) {
      const k = s.debt.person.trim().toLowerCase()
      const g = m.get(k) ?? { person: s.debt.person.trim(), items: [] }
      g.items.push(s)
      m.set(k, g)
    }
    return [...m.values()].sort((a, b) => (a.person.toLowerCase() < b.person.toLowerCase() ? -1 : 1))
  }, [tab, open, done])

  const loaded = !debts.isLoading && !debts.error

  return (
    <>
      <BackHead to="/akun" label="Akun" title="Utang & piutang" />
      <Loading q={debts} />

      <div className="stat2">
        <div><span className="muted small">Utang saya</span><b className={owe > 0 ? 'neg' : ''}>{rp(owe)}</b></div>
        <div><span className="muted small">Piutang saya</span><b className={owed > 0 ? 'pos' : ''}>{rp(owed)}</b></div>
      </div>
      <p className="muted small debt-net">
        {net === 0 ? 'Utang dan piutang Anda seimbang.' : net > 0 ? `Bersih, orang lain masih berutang ${rp(net)} ke Anda.` : `Bersih, Anda masih berutang ${rp(-net)}.`}
      </p>

      <Link className="ghost addcat" to="/utang/baru"><Icon name="plus" />Catat utang atau piutang</Link>

      <div className="seg two" role="tablist" aria-label="Status">
        <button role="tab" aria-selected={tab === 'open'} className={tab === 'open' ? 'on' : ''} onClick={() => setTab('open')}>Berjalan ({open.length})</button>
        <button role="tab" aria-selected={tab === 'done'} className={tab === 'done' ? 'on' : ''} onClick={() => setTab('done')}>Lunas ({done.length})</button>
      </div>

      {loaded && groups.length === 0 && (
        <p className="empty">{tab === 'open' ? 'Tidak ada utang atau piutang yang berjalan.' : 'Belum ada yang lunas.'}</p>
      )}

      {groups.map((g) => {
        const o = g.items.filter((s) => s.debt.direction === 'owe').reduce((x, s) => x + s.remaining, 0)
        const p = g.items.filter((s) => s.debt.direction === 'owed').reduce((x, s) => x + s.remaining, 0)
        const both = o > 0 && p > 0
        const headline = tab === 'done' ? `${g.items.length} catatan` : both ? `Bersih: ${p >= o ? 'berutang ke Anda ' + rp(p - o) : 'Anda berutang ' + rp(o - p)}` : o > 0 ? `Anda berutang ${rp(o)}` : `Berutang ke Anda ${rp(p)}`
        return (
          <section key={g.person} className="sheet">
            <div className="sheet-head"><div><h3>{g.person}</h3><span className="muted small">{headline}</span></div></div>
            {g.items.map((s) => {
              const badge = dueBadge(s)
              return (
                <Link key={s.debt.id} to={`/utang/${s.debt.id}`} className="cat dbt-row">
                  <span className="emo" aria-hidden="true">{s.debt.direction === 'owe' ? '📥' : '📤'}</span>
                  <div className="cat-body">
                    <div className="line"><span>{dirLabel(s.debt)}</span><span>{s.settled ? 'Lunas' : 'Sisa ' + rp(s.remaining)}</span></div>
                    <Bar ratio={s.total ? s.paid / s.total : 0} tone="ink" />
                    <span className="muted small">Terbayar {rp(s.paid)} dari {rp(s.total)}{s.debt.interest > 0 && ` (termasuk bunga ${rp(s.debt.interest)})`}{badge && <> · <span className={'badge ' + badge.tone}>{badge.text}</span></>}</span>
                  </div>
                </Link>
              )
            })}
          </section>
        )
      })}
    </>
  )
}
