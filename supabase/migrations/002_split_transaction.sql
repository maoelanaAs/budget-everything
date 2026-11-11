-- Split Transaction: satu pengeluaran dibagi ke beberapa kategori.
-- Tidak ada tabel baru. Tiap alokasi tetap satu baris di `transactions` (kategori + nominal sendiri),
-- dan baris-baris dari satu transaksi diberi `split_id` yang sama. Dengan begitu saldo akun, anggaran,
-- dashboard, dan statistik otomatis menghitung tiap alokasi di kategorinya dan total tepat satu kali.

alter table transactions add column if not exists split_id uuid;

-- satu kategori hanya boleh muncul sekali dalam satu transaksi split
create unique index if not exists transactions_split_category_uniq
  on transactions (split_id, category_id) where split_id is not null;
create index if not exists transactions_split_idx
  on transactions (user_id, split_id) where split_id is not null;

-- Hapus baris lama dan simpan baris baru dalam SATU transaksi database,
-- supaya ubah/simpan transaksi beserta seluruh alokasinya berhasil semua atau batal semua.
-- security invoker: aturan RLS (user_id = auth.uid()) tetap berlaku.
create or replace function replace_transactions(p_delete uuid[], p_rows jsonb)
returns void
language plpgsql
security invoker
as $$
declare
  g record;
begin
  -- validasi tiap grup split: minimal 2 alokasi, kategori berbeda, nominal > 0
  for g in
    select r->>'split_id' as sid, count(*) as n,
           count(distinct r->>'category_id') as cats,
           bool_and(coalesce((r->>'category_id'), '') <> '') as all_cat,
           bool_and((r->>'amount')::numeric > 0) as all_pos
    from jsonb_array_elements(p_rows) r
    where coalesce(r->>'split_id', '') <> ''
    group by r->>'split_id'
  loop
    if g.n < 2 then raise exception 'Split transaction butuh minimal dua alokasi'; end if;
    if not g.all_cat then raise exception 'Setiap alokasi harus punya kategori'; end if;
    if g.cats <> g.n then raise exception 'Kategori tidak boleh duplikat dalam satu transaksi'; end if;
    if not g.all_pos then raise exception 'Nominal alokasi harus lebih dari 0'; end if;
  end loop;

  delete from transactions where id = any(p_delete);

  insert into transactions (tx_date, type, amount, category_id, account_id, note, split_id)
  select (r->>'tx_date')::date, (r->>'type')::tx_type, (r->>'amount')::numeric,
         nullif(r->>'category_id', '')::uuid, (r->>'account_id')::uuid, nullif(r->>'note', ''),
         nullif(r->>'split_id', '')::uuid
  from jsonb_array_elements(p_rows) r;
end;
$$;

grant execute on function replace_transactions(uuid[], jsonb) to authenticated;
