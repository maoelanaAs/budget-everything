import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { CalcInput, Icon, Loading, Picker, Switch, emoji, formatMoneyInput, parseMoney, useToast } from '../components'
import { useAllAccounts, useAction, useCategories } from '../data'
import { iso, rp, today } from '../format'
import { supabase } from '../supabase'

type Mode = 'expense' | 'income' | 'transfer' | 'adjustment'
const LABEL: Record<Mode, string> = { expense: 'Pengeluaran', income: 'Pemasukan', transfer: 'Pindah saldo', adjustment: 'Koreksi saldo' }
const DONE: Record<Mode, string> = { expense: 'Pengeluaran', income: 'Pemasukan', transfer: 'Pindah saldo', adjustment: 'Koreksi saldo' }

const LAST = 'budgeting:last-account'
const readLast = () => { try { return localStorage.getItem(LAST) ?? '' } catch { return '' } }
const writeLast = (v: string) => { try { localStorage.setItem(LAST, v) } catch { /* abaikan */ } }
const round2 = (n: number) => Math.round(n * 100) / 100
interface Alloc { key: number; category: string; amount: string }
let allocKey = 0
const newAlloc = (category = ''): Alloc => ({ key: ++allocKey, category, amount: '' })
const SPLIT_HINT = 'Fitur Split Transaction belum aktif di database. Jalankan SQL di supabase/migrations/002_split_transaction.sql lalu coba lagi.'
const yesterday = () => { const d = new Date(); d.setDate(d.getDate() - 1); return iso(d) }

export default function AddEntry() {
  const nav = useNavigate()
  const toast = useToast()
  const { table, id } = useParams()
  const editing = Boolean(id)
  const validTable = table === 'transactions' || table === 'transfers' || table === 'split'
  const entry = useQuery({
    queryKey: ['entry', table, id],
    enabled: editing && validTable,
    queryFn: async () => {
      if (table === 'split') {
        const { data, error } = await supabase.from('transactions').select('*').eq('split_id', id!).order('created_at')
        if (error) throw new Error(error.message)
        if (!data?.length) throw new Error('Transaksi tidak ditemukan')
        return data as Record<string, unknown>[]
      }
      const { data, error } = await supabase.from(table!).select('*').eq('id', id!).single()
      if (error) throw new Error(error.message)
      return data as Record<string, unknown>
    },
  })
  const cats = useCategories().data ?? []
  const [mode, setMode] = useState<Mode>('expense')
  const [date, setDate] = useState(today())
  const [amount, setAmount] = useState('')
  const [minus, setMinus] = useState(true) // hanya untuk koreksi saldo
  const [category, setCategory] = useState('')
  const [account, setAccount] = useState(readLast())
  const [to, setTo] = useState('')
  const [fee, setFee] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [splitOn, setSplitOn] = useState(false)
  const [allocs, setAllocs] = useState<Alloc[]>([])
  const [editIds, setEditIds] = useState<string[]>([])   // baris lama yang diganti saat menyimpan perubahan

  const allAccs = useAllAccounts().data ?? []
  const accs = allAccs.filter((a) => a.is_active || a.id === account || a.id === to)
  const accountId = accs.some((a) => a.id === account) ? account : ''

  // isi formulir dari catatan yang diubah (sekali saja)
  const [filled, setFilled] = useState(false)
  useEffect(() => {
    if (!editing || !entry.data || filled) return
    if (Array.isArray(entry.data)) {
      const rows = entry.data
      const first = rows[0]
      const total = round2(rows.reduce((sum, x) => sum + Number(x.amount), 0))
      setMode('expense'); setDate(String(first.tx_date)); setNote(String(first.note ?? ''))
      setAccount(String(first.account_id)); setAmount(formatMoneyInput(String(total).replace('.', ',')))
      setEditIds(rows.map((x) => String(x.id)))
      if (rows.length < 2) { setCategory(String(first.category_id ?? '')); setFilled(true); return }  // sisa satu alokasi: tampil sebagai transaksi biasa
      setSplitOn(true)
      setAllocs(rows.map((x) => ({ key: ++allocKey, category: String(x.category_id ?? ''), amount: formatMoneyInput(String(Number(x.amount)).replace('.', ',')) })))
      setFilled(true)
      return
    }
    const r = entry.data
    setEditIds([String(r.id)])
    const amt = Number(r.amount)
    setDate(String(r.tx_date))
    setNote(String(r.note ?? ''))
    setAmount(formatMoneyInput(String(Math.abs(amt)).replace('.', ',')))
    if (table === 'transfers') {
      setMode('transfer')
      setAccount(String(r.from_account_id)); setTo(String(r.to_account_id))
      setFee(Number(r.admin_fee) ? formatMoneyInput(String(r.admin_fee).replace('.', ',')) : '')
    } else {
      setMode(r.type as Mode)
      setAccount(String(r.account_id)); setCategory(String(r.category_id ?? ''))
      setMinus(amt < 0)
    }
    setFilled(true)
  }, [entry.data, editing, filled, table])

  const expenseCats = cats.filter((c) => c.type === 'expense' && (c.is_active || allocs.some((a) => a.category === c.id)))
  const allocated = round2(allocs.reduce((sum, a) => sum + (parseMoney(a.amount || '0') || 0), 0))
  const totalValue = parseMoney(amount || '0') || 0
  const remaining = round2(totalValue - allocated)
  const patchAlloc = (key: number, patch: Partial<Alloc>) => setAllocs(allocs.map((a) => (a.key === key ? { ...a, ...patch } : a)))

  function toggleSplit(on: boolean) {
    setError('')
    if (on) setAllocs([newAlloc(category), newAlloc()])
    else { setCategory(allocs.find((a) => a.category)?.category ?? category); setAllocs([]) }
    setSplitOn(on)
  }

  function splitError(total: number): string {
    if (allocs.length < 2) return 'Split Transaction butuh minimal dua alokasi.'
    if (allocs.some((a) => !a.category)) return 'Pilih kategori untuk setiap alokasi.'
    if (new Set(allocs.map((a) => a.category)).size !== allocs.length) return 'Satu kategori hanya boleh dipakai sekali dalam satu transaksi.'
    if (allocs.some((a) => !(parseMoney(a.amount || '0') > 0))) return 'Nominal setiap alokasi harus lebih dari 0.'
    const diff = round2(total - allocated)
    if (diff < 0) return `Total alokasi melebihi nominal transaksi sebesar ${rp(-diff)}.`
    if (diff > 0) return `Total alokasi masih kurang ${rp(diff)} dari nominal transaksi.`
    return ''
  }

  const save = useAction(async () => {
    const value = parseMoney(amount)
    if (!value || value <= 0) return { error: { message: 'Isi nominal lebih dari 0.' } }
    if (!accountId) return { error: { message: 'Pilih akun terlebih dulu.' } }
    if (mode === 'transfer') {
      if (!to) return { error: { message: 'Pilih akun tujuan.' } }
      if (to === accountId) return { error: { message: 'Akun tujuan harus berbeda dari akun asal.' } }
      const row = { tx_date: date, from_account_id: accountId, to_account_id: to, amount: value, admin_fee: parseMoney(fee || '0') || 0, note: note || null }
      return editing ? supabase.from('transfers').update(row).eq('id', id!) : supabase.from('transfers').insert(row)
    }
    if (mode === 'expense' && splitOn) {
      const err = splitError(value)
      if (err) return { error: { message: err } }
      const splitId = table === 'split' ? id! : crypto.randomUUID()
      const rows = allocs.map((a) => ({
        tx_date: date, type: 'expense', amount: parseMoney(a.amount), category_id: a.category,
        account_id: accountId, note: note || null, split_id: splitId,
      }))
      return supabase.rpc('replace_transactions', { p_delete: editIds, p_rows: rows })
    }
    if (mode !== 'adjustment' && !category) return { error: { message: 'Pilih kategori.' } }
    const row = {
      tx_date: date, type: mode, amount: mode === 'adjustment' && minus ? -value : value,
      category_id: mode === 'adjustment' ? null : category, account_id: accountId, note: note || null,
    }
    // mengubah transaksi split menjadi biasa: ganti semua alokasi dengan satu baris, dalam satu transaksi database
    if (editing && table === 'split') return supabase.rpc('replace_transactions', { p_delete: editIds, p_rows: [{ ...row, split_id: null }] })
    return editing ? supabase.from('transactions').update(row).eq('id', id!) : supabase.from('transactions').insert(row)
  })

  function submit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    const value = parseMoney(amount)
    save.mutate(undefined as never, {
      onSuccess: () => {
        if (editing) {
          toast(`${DONE[mode]} ${rp(value)} diperbarui`)
          nav('/transaksi')
          return
        }
        writeLast(accountId)
        toast(`${DONE[mode]} ${rp(value)} disimpan`)
        setAmount(''); setNote(''); setFee(''); setCategory(''); setSplitOn(false); setAllocs([]); setEditIds([])
      },
      onError: (err) => {
        const m = (err as Error).message
        setError(/replace_transactions|split_id/.test(m) ? SPLIT_HINT : m)
      },
    })
  }

  const list = cats.filter((c) => c.type === mode && (c.is_active || c.id === category))
  const showCats = mode === 'expense' || mode === 'income'

  return (
    <>
      <header className="head"><h1>{editing ? `Ubah ${LABEL[mode].toLowerCase()}` : 'Catat'}</h1></header>
      {editing && !validTable && <p className="error">Catatan tidak ditemukan.</p>}
      {editing && validTable && <Loading q={entry} />}
      {!editing && <div className="seg" role="tablist" aria-label="Jenis catatan">
        {(['expense', 'income', 'transfer'] as Mode[]).map((m) => (
          <button key={m} type="button" role="tab" aria-selected={m === mode} className={m === mode ? 'on' : ''} onClick={() => { setMode(m); setCategory(''); setError(''); setSplitOn(false); setAllocs([]) }}>{LABEL[m]}</button>
        ))}
      </div>}

      <form className="entry" onSubmit={submit} hidden={editing && !filled}>
        <div className="amount">
          {mode === 'adjustment' && (
            <div className="sign" role="group" aria-label="Tambah atau kurangi saldo">
              <button type="button" className={!minus ? 'on' : ''} onClick={() => setMinus(false)}>Tambah</button>
              <button type="button" className={minus ? 'on' : ''} onClick={() => setMinus(true)}>Kurangi</button>
            </div>
          )}
          <label className="amount-field">
            <span className="amount-cur">Rp</span>
            <CalcInput aria-label="Nominal" autoFocus placeholder="0" value={amount} onChange={setAmount} />
          </label>
        </div>

        {mode === 'expense' && (
          <Switch on={splitOn} onChange={toggleSplit} label="Pecah ke beberapa kategori" hint="Bagi satu pengeluaran ke beberapa kategori, misalnya belanja yang isinya makanan dan kebutuhan lain." />
        )}

        {mode === 'expense' && splitOn && (
          <fieldset className="alloc-box">
            <legend>Alokasi kategori</legend>
            {allocs.map((a, i) => {
              const rest = remaining > 0 && !(parseMoney(a.amount || '0') > 0) ? remaining : 0
              return (
                <div key={a.key} className="alloc">
                  <Picker label={`Kategori alokasi ${i + 1}`} value={a.category} placeholder="Pilih kategori" onChange={(v) => patchAlloc(a.key, { category: v })}
                    options={expenseCats.map((c) => { const used = allocs.some((x) => x.key !== a.key && x.category === c.id); return { value: c.id, label: c.name, icon: emoji(c.name, c.icon), disabled: used, hint: used ? 'Sudah dipakai di alokasi lain' : undefined } })} />
                  <div className="alloc-row">
                    <span className="bud-input"><i>Rp</i>
                      <CalcInput aria-label={`Nominal alokasi ${i + 1}`} placeholder="0" value={a.amount} onChange={(v) => patchAlloc(a.key, { amount: v })} />
                    </span>
                    {rest > 0 && <button type="button" className="link" onClick={() => patchAlloc(a.key, { amount: formatMoneyInput(String(rest).replace('.', ',')) })}>Isi sisa</button>}
                    {allocs.length > 2 && (
                      <button type="button" className="icon-btn mini" aria-label={`Hapus alokasi ${i + 1}`} title="Hapus alokasi" onClick={() => setAllocs(allocs.filter((x) => x.key !== a.key))}><Icon name="close" /></button>
                    )}
                  </div>
                </div>
              )
            })}
            <button type="button" className="ghost small-btn alloc-add" disabled={allocs.length >= expenseCats.length} onClick={() => setAllocs([...allocs, newAlloc()])}><Icon name="plus" />Tambah alokasi</button>
            <p className={'alloc-sum ' + (totalValue > 0 && remaining === 0 ? 'ok' : remaining < 0 ? 'bad' : '')} role="status">
              {totalValue === 0 ? 'Isi nominal transaksi di atas dulu.'
                : remaining === 0 ? `Pas: ${rp(allocated)} dari ${rp(totalValue)} sudah dialokasikan.`
                : remaining > 0 ? `Dialokasikan ${rp(allocated)} dari ${rp(totalValue)}. Sisa ${rp(remaining)}.`
                : `Dialokasikan ${rp(allocated)} dari ${rp(totalValue)}. Lebih ${rp(-remaining)}.`}
            </p>
          </fieldset>
        )}

        {showCats && !(mode === 'expense' && splitOn) && (
          <fieldset>
            <legend>Kategori</legend>
            <Picker label="Kategori" value={category} placeholder="Pilih kategori" onChange={setCategory}
              options={list.map((c) => ({ value: c.id, label: c.name, icon: emoji(c.name, c.icon) }))} />
          </fieldset>
        )}

        <fieldset>
          <legend>{mode === 'transfer' ? 'Dari akun' : mode === 'income' ? 'Masuk ke akun' : 'Akun'}</legend>
          <Picker label={mode === 'transfer' ? 'Dari akun' : mode === 'income' ? 'Masuk ke akun' : 'Akun'} value={accountId} placeholder="Pilih akun" onChange={setAccount}
            options={accs.map((a) => ({ value: a.id, label: a.name }))} />
        </fieldset>

        {mode === 'transfer' && (
          <>
            <fieldset>
              <legend>Ke akun</legend>
              <Picker label="Ke akun" value={to} placeholder="Pilih akun tujuan" onChange={setTo}
                options={accs.filter((a) => a.id !== accountId).map((a) => ({ value: a.id, label: a.name }))} />
            </fieldset>
            <label className="field">Biaya admin (opsional)
              <CalcInput aria-label="Biaya admin" placeholder="0" value={fee} onChange={setFee} />
            </label>
          </>
        )}

        {mode === 'adjustment' && <p className="hint-text">Pakai ini untuk menyamakan saldo di aplikasi dengan saldo asli di bank atau dompet. Tidak dihitung sebagai pemasukan atau pengeluaran.</p>}

        <fieldset>
          <legend>Tanggal</legend>
          <div className="chips">
            <button type="button" className={'chip' + (date === today() ? ' on' : '')} onClick={() => setDate(today())}>Hari ini</button>
            <button type="button" className={'chip' + (date === yesterday() ? ' on' : '')} onClick={() => setDate(yesterday())}>Kemarin</button>
            <input className="chip date" type="date" aria-label="Pilih tanggal lain" required value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </fieldset>

        <label className="field">Catatan (opsional)
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Contoh: makan siang bareng" />
        </label>

        {error && <p className="error" role="alert">{error}</p>}
        <div className="savebar">
          <button type="button" className="ghost" onClick={() => nav('/transaksi')}>{editing ? 'Batal' : 'Lihat transaksi'}</button>
          <button className="primary" disabled={save.isPending}>{save.isPending ? 'Menyimpan…' : editing ? 'Simpan perubahan' : 'Simpan'}</button>
        </div>
      </form>
    </>
  )
}
