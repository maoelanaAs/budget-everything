export type Theme = 'system' | 'light' | 'dark'
const KEY = 'budgeting:theme'
const BG = { light: '#f5f8f6', dark: '#0c1411' }

export const getTheme = (): Theme => {
  try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'system' } catch { return 'system' }
}

export function applyTheme(t: Theme) {
  const root = document.documentElement
  if (t === 'system') root.removeAttribute('data-theme')
  else root.setAttribute('data-theme', t)
  const dark = t === 'dark' || (t === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? BG.dark : BG.light)
}

export function setTheme(t: Theme) {
  try { if (t === 'system') localStorage.removeItem(KEY); else localStorage.setItem(KEY, t) } catch { /* abaikan */ }
  applyTheme(t)
}

/** Dipanggil sekali saat aplikasi dimulai; juga mengikuti perubahan tema perangkat saat mode "Ikuti perangkat". */
export function initTheme() {
  applyTheme(getTheme())
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (getTheme() === 'system') applyTheme('system') })
}
