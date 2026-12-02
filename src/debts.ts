import { dayLabel, today } from './format'
import type { Debt, Tx } from './types'

const round2 = (n: number) => Math.round(n * 100) / 100
const dayDiff = (a: string, b: string) => Math.round((new Date(a + 'T00:00:00').getTime() - new Date(b + 'T00:00:00').getTime()) / 86400000)

/** Satu pembayaran: bagian pokok (type debt) dan bagian bunga (expense/income) yang diikat payment_id. */
export interface PaymentView { key: string; date: string; account_id: string; note: string | null; principal: number; interest: number; total: number; ids: string[] }

export interface DebtStat {
  debt: Debt
  total: number              // pokok + bunga
  paid: number
  remaining: number          // sisa total tagihan
  paidPrincipal: number
  paidInterest: number
  remainingPrincipal: number
  remainingInterest: number
  settled: boolean
  payments: PaymentView[]
  principalTx?: Tx           // uang pokok yang masuk/keluar akun (tidak ada bila dicatat tanpa mengubah saldo)
  daysToDue: number | null
}

/**
 * Pokok: utang ('owe') = uang masuk (+), piutang ('owed') = uang keluar (-); pembayaran pokok bertanda sebaliknya.
 * Bunga tetap (debt.interest) dibayar lebih dulu; bagian bunga tercatat sebagai pengeluaran (utang) atau pemasukan (piutang).
 * Sisa = (pokok + bunga) - total pembayaran; lunas bila sisa 0.
 */
export function debtStats(debts: Debt[], txs: Tx[]): DebtStat[] {
  const t0 = today()
  return debts.map((debt) => {
    const mine = txs.filter((t) => t.debt_id === debt.id)
    const sign = debt.direction === 'owe' ? 1 : -1
    const flows = mine.filter((t) => t.type === 'debt')
    const payRows = flows.filter((t) => Math.sign(t.amount) === -sign)
    const intRows = mine.filter((t) => t.type !== 'debt')
    const paidPrincipal = round2(payRows.reduce((s, t) => s + Math.abs(t.amount), 0))
    const paidInterest = round2(intRows.reduce((s, t) => s + t.amount, 0))
    const total = round2(debt.principal + debt.interest)
    const paid = round2(paidPrincipal + paidInterest)
    const remaining = round2(total - paid)

    const groups = new Map<string, PaymentView>()
    for (const t of [...payRows, ...intRows]) {
      const key = t.payment_id ?? t.id
      const g = groups.get(key) ?? { key, date: t.tx_date, account_id: t.account_id, note: t.note, principal: 0, interest: 0, total: 0, ids: [] }
      if (t.type === 'debt') g.principal = round2(g.principal + Math.abs(t.amount))
      else g.interest = round2(g.interest + t.amount)
      g.total = round2(g.principal + g.interest)
      g.ids.push(t.id)
      if (t.type === 'debt' && t.note) g.note = t.note
      groups.set(key, g)
    }
    return {
      debt, total, paid, remaining, paidPrincipal, paidInterest,
      remainingPrincipal: Math.max(0, round2(debt.principal - paidPrincipal)),
      remainingInterest: Math.max(0, round2(debt.interest - paidInterest)),
      settled: remaining <= 0,
      payments: [...groups.values()].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)),
      principalTx: flows.find((t) => Math.sign(t.amount) === sign),
      daysToDue: debt.due_date ? dayDiff(debt.due_date, t0) : null,
    }
  })
}

export const dirLabel = (d: Debt) => (d.direction === 'owe' ? 'Utang saya' : 'Piutang saya')

export function dueBadge(s: DebtStat): { text: string; tone: '' | 'warn' | 'over' } | null {
  if (s.settled || s.daysToDue === null) return null
  if (s.daysToDue < 0) return { text: `Terlambat ${-s.daysToDue} hari`, tone: 'over' }
  if (s.daysToDue === 0) return { text: 'Jatuh tempo hari ini', tone: 'warn' }
  if (s.daysToDue <= 3) return { text: `Jatuh tempo ${s.daysToDue} hari lagi`, tone: 'warn' }
  return { text: `Jatuh tempo ${dayLabel(s.debt.due_date!)}`, tone: '' }
}

export const MIGRATION_HINT = 'Fitur utang & piutang belum aktif di database. Jalankan SQL di supabase/migrations/003_debts.sql dan 004_debt_interest.sql lalu coba lagi.'
export const explainDebtError = (m: string) => (/create_debt|update_debt|add_debt_payment|debts|debt_id|tx_type|interest|payment_id|debt_interest/.test(m) && !/melebihi|lebih kecil|tidak ditemukan|wajib|lebih dari|negatif/.test(m) ? MIGRATION_HINT : m)

const LAST = 'budgeting:last-account'
export const lastAccount = () => { try { return localStorage.getItem(LAST) ?? '' } catch { return '' } }
