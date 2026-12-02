import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { BackHead, CalcInput, Loading, Picker, Switch, formatMoneyInput, parseMoney, useToast } from '../components'
import { useAccounts, useAction, useDebts } from '../data'
import { explainDebtError, lastAccount } from '../debts'
import { rp, today } from '../format'
import { supabase } from '../supabase'

export default function DebtForm() {
  const nav = useNavigate()
  const toast = useToast()
  const { id } = useParams()
  const editing = Boolean(id)
  const debts = useDebts()
  const accs = useAccounts().data ?? []
  const [direction, setDirection] = useState<'owe' | 'owed'>('owe')
  const [person, setPerson] = useState('')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(today())
  const [due, setDue] = useState('')
  const [account, setAccount] = useState(lastAccount())
  const [moveMoney, setMoveMoney] = useState(true)
  const [note, setNote] = useState('')
  const [useInterest, setUseInterest] = useState(false)
  const [interestMode, setInterestMode] = useState<'nominal' | 'persen'>('nominal')
  const [interestInput, setInterestInput] = useState('')
  const [error, setError] = useState('')
  const [filled, setFilled] = useState(false)

  const current = editing ? (debts.data ?? []).find((d) => d.id === id) : undefined
  useEffect(() => {
    if (!current || filled) return
    setDirection(current.direction); setPerson(current.person); setAmount(formatMoneyInput(String(current.principal).replace('.', ',')))
    setDue(current.due_date ?? ''); setNote(current.note ?? ''); setFilled(true)
    if (current.interest > 0) { setUseInterest(true); setInterestInput(formatMoneyInput(String(current.interest).replace('.', ','))) }
  }, [current, filled])

  const principalValue = parseMoney(amount || '0') || 0
  const interestValue = !useInterest ? 0
    : interestMode === 'nominal' ? parseMoney(interestInput || '0') || 0
    : Math.round(principalValue * ((Number(interestInput.replace(',', '.')) || 0) / 100) * 100) / 100
  const accountId = accs.some((a) => a.id === account) ? account : ''
  const people = [...new Set((debts.data ?? []).map((d) => d.person.trim()))]

  const save = useAction(async () => {
    const value = parseMoney(amount || '0')
    if (!person.trim()) return { error: { message: 'Isi nama orangnya.' } }
    if (!(value > 0)) return { error: { message: 'Isi nominal lebih dari 0.' } }
    if (useInterest && !(interestValue > 0)) return { error: { message: 'Isi bunga lebih dari 0, atau matikan "Pakai bunga".' } }
    if (!editing && moveMoney && !accountId) return { error: { message: 'Pilih akun, atau matikan "Ubah saldo akun".' } }
    if (editing) return supabase.rpc('update_debt', { p_id: id!, p_person: person.trim(), p_principal: value, p_due: due || null, p_note: note || null, p_interest: interestValue })
    return supabase.rpc('create_debt', {
      p_person: person.trim(), p_direction: direction, p_principal: value, p_due: due || null, p_note: note || null,
      p_account: moveMoney ? accountId : null, p_date: date, p_interest: interestValue,
    })
  })

  function submit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    save.mutate(undefined as never, {
      onSuccess: () => { toast(editing ? 'Data diperbarui' : direction === 'owe' ? 'Utang dicatat' : 'Piutang dicatat'); nav(editing ? `/utang/${id}` : '/utang') },
      onError: (err) => setError(explainDebtError((err as Error).message)),
    })
  }

  const owe = direction === 'owe'
  return (
    <>
      <BackHead to={editing ? `/utang/${id}` : '/utang'} label={editing ? 'Detail' : 'Utang & piutang'} title={editing ? 'Ubah catatan' : 'Catat utang atau piutang'} />
      {editing && <Loading q={debts} />}
      {editing && !debts.isLoading && !current && <p className="error">Catatan tidak ditemukan.</p>}

      <form className="entry" onSubmit={submit} hidden={editing && !filled}>
        {!editing && (
          <div className="seg two" role="radiogroup" aria-label="Jenis catatan">
            <button type="button" role="radio" aria-checked={owe} className={owe ? 'on' : ''} onClick={() => setDirection('owe')}>Saya berutang</button>
            <button type="button" role="radio" aria-checked={!owe} className={!owe ? 'on' : ''} onClick={() => setDirection('owed')}>Orang berutang ke saya</button>
          </div>
        )}

        <label className="field">{owe ? 'Berutang kepada' : 'Yang berutang'}
          <input list="debt-people" value={person} maxLength={60} autoComplete="off" placeholder="Nama orang" onChange={(e) => setPerson(e.target.value)} />
          <datalist id="debt-people">{people.map((p) => <option key={p} value={p} />)}</datalist>
        </label>

        <div className="amount">
          <label className="amount-field">
            <span className="amount-cur">Rp</span>
            <CalcInput aria-label="Nominal" placeholder="0" value={amount} onChange={setAmount} />
          </label>
        </div>

        <Switch on={useInterest} onChange={(v) => { setUseInterest(v); if (!v) setInterestInput('') }} label="Pakai bunga"
          hint="Bunga tetap sekali bayar. Pembayaran dialokasikan ke bunga dulu, lalu pokok." />
        {useInterest && (
          <fieldset className="alloc-box">
            <legend>Bunga</legend>
            <div className="seg two" role="radiogroup" aria-label="Cara mengisi bunga">
              <button type="button" role="radio" aria-checked={interestMode === 'nominal'} className={interestMode === 'nominal' ? 'on' : ''} onClick={() => { setInterestMode('nominal'); setInterestInput('') }}>Nominal</button>
              <button type="button" role="radio" aria-checked={interestMode === 'persen'} className={interestMode === 'persen' ? 'on' : ''} onClick={() => { setInterestMode('persen'); setInterestInput('') }}>Persen dari pokok</button>
            </div>
            {interestMode === 'nominal' ? (
              <span className="bud-input"><i>Rp</i><CalcInput aria-label="Bunga" placeholder="0" value={interestInput} onChange={setInterestInput} /></span>
            ) : (
              <span className="bud-input"><i>%</i><input aria-label="Persen bunga" inputMode="decimal" placeholder="0" value={interestInput} onChange={(e) => setInterestInput(e.target.value.replace(/[^\d,]/g, '').replace(/,(?=.*,)/g, ''))} /></span>
            )}
            <p className="alloc-sum">{interestValue > 0 && principalValue > 0 ? `Bunga ${rp(interestValue)}. Total yang harus dibayar ${rp(principalValue + interestValue)}.` : 'Isi pokok dan bunga untuk melihat total tagihan.'}</p>
          </fieldset>
        )}

        {!editing && (
          <>
            <Switch on={moveMoney} onChange={setMoveMoney}
              label="Ubah saldo akun"
              hint={owe ? 'Nyalakan bila uang pinjaman masuk ke salah satu akun Anda.' : 'Nyalakan bila uang yang dipinjamkan keluar dari salah satu akun Anda.'} />
            {moveMoney && (
              <fieldset>
                <legend>{owe ? 'Uang masuk ke akun' : 'Uang keluar dari akun'}</legend>
                <Picker label={owe ? 'Masuk ke akun' : 'Keluar dari akun'} value={accountId} placeholder="Pilih akun" onChange={setAccount}
                  options={accs.map((a) => ({ value: a.id, label: a.name }))} />
              </fieldset>
            )}
            <label className="field">Tanggal
              <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
          </>
        )}

        <label className="field">Jatuh tempo (opsional)
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
        {due && <button type="button" className="link" onClick={() => setDue('')}>Hapus jatuh tempo</button>}

        <label className="field">Catatan (opsional)
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Contoh: pinjam untuk bayar kost" />
        </label>

        {editing && <p className="hint-text">Mengubah nominal juga menyesuaikan uang pokok di akun, bila saldo akun ikut diubah saat dicatat. Pokok dan bunga tidak bisa lebih kecil dari yang sudah dibayar.</p>}

        {error && <p className="error" role="alert">{error}</p>}
        <div className="savebar">
          <button type="button" className="ghost" onClick={() => nav(editing ? `/utang/${id}` : '/utang')}>Batal</button>
          <button className="primary" disabled={save.isPending}>{save.isPending ? 'Menyimpan…' : editing ? 'Simpan perubahan' : 'Simpan'}</button>
        </div>
      </form>
    </>
  )
}
