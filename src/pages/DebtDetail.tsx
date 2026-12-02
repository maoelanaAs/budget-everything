import { useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { BackHead, Bar, CalcInput, Icon, Loading, Picker, PrivacyButton, formatMoneyInput, parseMoney, useToast } from '../components'
import { useAccounts, useAction, useDebts, useDebtTx } from '../data'
import { debtStats, dirLabel, explainDebtError, lastAccount } from '../debts'
import { dayLabel, rp, today } from '../format'
import { supabase } from '../supabase'

export default function DebtDetail() {
  const { id } = useParams()
  const nav = useNavigate()
  const toast = useToast()
  const debts = useDebts()
  const dtx = useDebtTx()
  const accs = useAccounts().data ?? []
  const stat = useMemo(() => debtStats(debts.data ?? [], dtx.data ?? []).find((s) => s.debt.id === id), [debts.data, dtx.data, id])
  const [form, setForm] = useState(false)
  const [amount, setAmount] = useState('')
  const [account, setAccount] = useState(lastAccount())
  const [date, setDate] = useState(today())
  const [note, setNote] = useState('')
  const [error, setError] = useState('')

  const accName = new Map(accs.map((a) => [a.id, a.name]))
  const payValue = parseMoney(amount || '0') || 0
  const payInterest = stat ? Math.min(payValue, stat.remainingInterest) : 0
  const payPrincipal = Math.max(0, payValue - payInterest)
  const accountId = accs.some((a) => a.id === account) ? account : ''

  const pay = useAction(async () => {
    const v = parseMoney(amount || '0')
    if (!stat) return { error: { message: 'Catatan tidak ditemukan.' } }
    if (!(v > 0)) return { error: { message: 'Isi nominal lebih dari 0.' } }
    if (v > stat.remaining) return { error: { message: `Pembayaran melebihi sisa (${rp(stat.remaining)}).` } }
    if (!accountId) return { error: { message: 'Pilih akun.' } }
    return supabase.rpc('add_debt_payment', { p_debt: id!, p_account: accountId, p_amount: v, p_date: date, p_note: note || null })
  })
  const delPayment = useAction((ids: string[]) => supabase.from('transactions').delete().in('id', ids))
  const delDebt = useAction(() => supabase.from('debts').delete().eq('id', id!))

  function submit(e: React.FormEvent) {
    e.preventDefault(); setError('')
    const v = parseMoney(amount || '0')
    pay.mutate(undefined as never, {
      onSuccess: () => {
        try { localStorage.setItem('budgeting:last-account', accountId) } catch { /* abaikan */ }
        toast(`Pembayaran ${rp(v)} dicatat`); setForm(false); setAmount(''); setNote('')
      },
      onError: (err) => setError(explainDebtError((err as Error).message)),
    })
  }

  if (debts.isLoading) return <><BackHead to="/utang" label="Utang & piutang" title="Detail" /><Loading q={debts} /></>
  if (debts.error) return <><BackHead to="/utang" label="Utang & piutang" title="Detail" /><Loading q={debts} /></>
  if (!stat) return <><BackHead to="/utang" label="Utang & piutang" title="Detail" /><p className="error">Catatan tidak ditemukan. <Link to="/utang">Kembali ke daftar</Link></p></>

  const { debt } = stat
  const owe = debt.direction === 'owe'
  const history = stat.payments

  return (
    <>
      <BackHead to="/utang" label="Utang & piutang" title={debt.person} />

      <section className="hero">
        <PrivacyButton />
        <p className="hero-label">{stat.settled ? dirLabel(debt) : owe ? 'Sisa utang saya' : 'Sisa piutang saya'}</p>
        <p className="hero-num">{stat.settled ? 'Lunas' : rp(stat.remaining)}</p>
        <Bar ratio={stat.total ? stat.paid / stat.total : 0} tone="ink" />
        <p className="hero-sub">Terbayar {rp(stat.paid)} dari {rp(stat.total)}.</p>
        {debt.interest > 0 && <p className="hero-foot">Pokok {rp(debt.principal)} + bunga {rp(debt.interest)}. Pembayaran dialokasikan ke bunga dulu.</p>}
        <p className="hero-foot">
          Dicatat {dayLabel(debt.created_on)}{debt.due_date ? `. Jatuh tempo ${dayLabel(debt.due_date)}${!stat.settled && stat.daysToDue !== null ? (stat.daysToDue < 0 ? ` (terlambat ${-stat.daysToDue} hari)` : stat.daysToDue === 0 ? ' (hari ini)' : ` (${stat.daysToDue} hari lagi)`) : ''}` : ''}.
          {debt.note ? ` ${debt.note}` : ''}
        </p>
      </section>

      {!stat.settled && !form && (
        <button className="primary addcat" onClick={() => { setForm(true); setError('') }}>{owe ? 'Catat cicilan atau pelunasan' : 'Catat pembayaran diterima'}</button>
      )}

      {form && (
        <form className="sheet catform" onSubmit={submit}>
          <h3>{owe ? 'Bayar utang' : 'Terima pembayaran'}</h3>
          <div className="amount">
            <label className="amount-field">
              <span className="amount-cur">Rp</span>
              <CalcInput aria-label="Nominal pembayaran" autoFocus placeholder="0" value={amount} onChange={setAmount} />
            </label>
            <button type="button" className="link" onClick={() => setAmount(formatMoneyInput(String(stat.remaining).replace('.', ',')))}>Isi sisa {rp(stat.remaining)}</button>
          </div>
          {stat.debt.interest > 0 && payValue > 0 && payValue <= stat.remaining && (
            <p className="hint-text" role="status">Dialokasikan: bunga {rp(payInterest)}{payPrincipal > 0 ? `, pokok ${rp(payPrincipal)}` : ''}.
              {payInterest > 0 && (owe ? ' Bagian bunga dicatat sebagai pengeluaran "Bunga Utang".' : ' Bagian bunga dicatat sebagai pemasukan "Bunga Piutang".')}</p>
          )}
          <fieldset>
            <legend>{owe ? 'Dibayar dari akun' : 'Masuk ke akun'}</legend>
            <Picker label={owe ? 'Dibayar dari akun' : 'Masuk ke akun'} value={accountId} placeholder="Pilih akun" onChange={setAccount} options={accs.map((a) => ({ value: a.id, label: a.name }))} />
          </fieldset>
          <label className="field">Tanggal
            <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="field">Catatan (opsional)
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Contoh: cicilan ke-1" />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="savebar">
            <button type="button" className="ghost" onClick={() => setForm(false)}>Batal</button>
            <button className="primary" disabled={pay.isPending}>{pay.isPending ? 'Menyimpan…' : 'Simpan pembayaran'}</button>
          </div>
        </form>
      )}

      <section className="sheet">
        <div className="sheet-head"><div><h3>Riwayat</h3><span className="muted small">{stat.payments.length} pembayaran</span></div></div>
        {history.map((p) => (
          <div key={p.key} className="crow arow">
            <div className="crow-text">
              <span>{owe ? 'Pembayaran' : 'Pembayaran diterima'}</span>
              <small className="muted">{[dayLabel(p.date), accName.get(p.account_id), p.note].filter(Boolean).join(' · ')}</small>
              {p.interest > 0 && <small className="muted">Bunga {rp(p.interest)}{p.principal > 0 && ` · Pokok ${rp(p.principal)}`}</small>}
            </div>
            <b className={owe ? 'neg' : 'pos'}>{owe ? '-' : '+'}{rp(p.total)}</b>
            <button className="icon-btn danger mini" aria-label="Hapus pembayaran" title="Hapus pembayaran" onClick={() => {
              if (confirm(`Hapus pembayaran ${rp(p.total)}${p.interest > 0 ? ' (termasuk bagian bunganya)' : ''}? Sisa utang naik dan saldo akun dihitung ulang.`)) delPayment.mutate(p.ids, { onSuccess: () => toast('Pembayaran dihapus') })
            }}><Icon name="trash" /></button>
          </div>
        ))}
        {stat.principalTx && (
          <div className="crow arow">
            <div className="crow-text">
              <span>{owe ? 'Uang pinjaman masuk' : 'Uang pinjaman keluar'}</span>
              <small className="muted">{[dayLabel(stat.principalTx.tx_date), accName.get(stat.principalTx.account_id), stat.principalTx.note].filter(Boolean).join(' · ')}</small>
            </div>
            <b className={stat.principalTx.amount < 0 ? 'neg' : 'pos'}>{stat.principalTx.amount < 0 ? '-' : '+'}{rp(Math.abs(stat.principalTx.amount))}</b>
            <span />
          </div>
        )}
        {!stat.principalTx && <p className="muted small pad">Saldo akun tidak diubah saat catatan ini dibuat. Hanya pembayaran yang menggerakkan saldo.</p>}
        {history.length === 0 && <p className="muted small pad">Belum ada pembayaran.</p>}
      </section>

      <div className="debt-actions">
        <Link className="ghost small-btn" to={`/utang/${debt.id}/ubah`}>Ubah</Link>
        <button className="ghost small-btn danger-text" onClick={() => {
          if (confirm(`Hapus ${dirLabel(debt).toLowerCase()} ${debt.person}? Semua riwayat pembayaran ikut terhapus dan saldo akun kembali seperti sebelum catatan ini dibuat.`))
            delDebt.mutate(undefined as never, { onSuccess: () => { toast('Catatan dihapus'); nav('/utang') } })
        }}>Hapus</button>
      </div>
    </>
  )
}
