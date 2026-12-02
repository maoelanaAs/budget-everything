-- Utang & piutang.
-- Pokok dan status utang disimpan di tabel `debts`. Uang yang benar-benar masuk/keluar akun dicatat di
-- `transactions` dengan jenis `debt` (nominal bertanda: plus = uang masuk, minus = uang keluar) dan `debt_id`.
-- Rumus saldo akun (view account_balances) tidak berubah. Pemasukan, pengeluaran, anggaran, dan statistik
-- tidak ikut menghitungnya, karena hanya membaca jenis `expense` dan `income`.
--   arah 'owe'  (saya berutang)       : pokok = uang masuk (+), cicilan = uang keluar (-)
--   arah 'owed' (orang berutang ke saya): pokok = uang keluar (-), pembayaran = uang masuk (+)

alter type tx_type add value if not exists 'debt';

create table if not exists debts (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  person      text not null,
  direction   text not null check (direction in ('owe', 'owed')),
  principal   numeric(14,2) not null check (principal > 0),
  due_date    date,
  note        text,
  created_on  date not null default current_date,
  created_at  timestamptz not null default now()
);
create index if not exists debts_user_idx on debts (user_id, created_on);

alter table transactions add column if not exists debt_id uuid references debts(id) on delete cascade;
create index if not exists transactions_debt_idx on transactions (debt_id) where debt_id is not null;

-- Aturan nominal/kategori diperlonggar untuk jenis debt (nominal bertanda, tanpa kategori).
-- Perbandingan memakai ::text karena nilai enum baru belum bisa dipakai dalam transaksi yang sama.
do $$
declare c record;
begin
  for c in select conname from pg_constraint where conrelid = 'transactions'::regclass and contype = 'c' loop
    execute format('alter table transactions drop constraint %I', c.conname);
  end loop;
end $$;
alter table transactions add constraint tx_amount_chk   check (type::text in ('adjustment', 'debt') or amount > 0);
alter table transactions add constraint tx_category_chk check (type::text in ('adjustment', 'debt') or category_id is not null);
alter table transactions add constraint tx_debt_chk     check ((type::text = 'debt') = (debt_id is not null) and (type::text <> 'debt' or amount <> 0));

alter table debts enable row level security;
create policy own_rows on debts for all using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on debts to authenticated;

-- Catat utang baru (dan, bila p_account diisi, uang yang masuk/keluar akun) dalam satu transaksi database.
create or replace function create_debt(p_person text, p_direction text, p_principal numeric, p_due date, p_note text, p_account uuid, p_date date)
returns uuid
language plpgsql
security invoker
as $$
declare v_id uuid; v_date date := coalesce(p_date, current_date);
begin
  if p_principal is null or p_principal <= 0 then raise exception 'Nominal harus lebih dari 0'; end if;
  if coalesce(trim(p_person), '') = '' then raise exception 'Nama orang wajib diisi'; end if;
  if p_direction not in ('owe', 'owed') then raise exception 'Arah utang tidak valid'; end if;
  insert into debts (person, direction, principal, due_date, note, created_on)
    values (trim(p_person), p_direction, p_principal, p_due, nullif(p_note, ''), v_date) returning id into v_id;
  if p_account is not null then
    insert into transactions (tx_date, type, amount, category_id, account_id, note, debt_id)
      values (v_date, 'debt', case when p_direction = 'owe' then p_principal else -p_principal end, null, p_account, nullif(p_note, ''), v_id);
  end if;
  return v_id;
end;
$$;

-- Ubah data utang. Bila nominal pokok berubah, uang pokok di akun ikut disesuaikan.
create or replace function update_debt(p_id uuid, p_person text, p_principal numeric, p_due date, p_note text)
returns void
language plpgsql
security invoker
as $$
declare d debts%rowtype; v_paid numeric;
begin
  select * into d from debts where id = p_id for update;
  if not found then raise exception 'Utang tidak ditemukan'; end if;
  if p_principal is null or p_principal <= 0 then raise exception 'Nominal harus lebih dari 0'; end if;
  if coalesce(trim(p_person), '') = '' then raise exception 'Nama orang wajib diisi'; end if;
  select coalesce(sum(abs(amount)), 0) into v_paid from transactions
    where debt_id = p_id and sign(amount) = case when d.direction = 'owe' then -1 else 1 end;
  if p_principal < v_paid then raise exception 'Nominal tidak boleh lebih kecil dari yang sudah dibayar'; end if;
  update debts set person = trim(p_person), principal = p_principal, due_date = p_due, note = nullif(p_note, '') where id = p_id;
  update transactions set amount = case when d.direction = 'owe' then p_principal else -p_principal end
    where debt_id = p_id and sign(amount) = case when d.direction = 'owe' then 1 else -1 end;
end;
$$;

-- Catat pembayaran/cicilan. Ditolak bila melebihi sisa; baris utang dikunci agar dua pembayaran tidak saling menimpa.
create or replace function add_debt_payment(p_debt uuid, p_account uuid, p_amount numeric, p_date date, p_note text)
returns void
language plpgsql
security invoker
as $$
declare d debts%rowtype; v_paid numeric;
begin
  select * into d from debts where id = p_debt for update;
  if not found then raise exception 'Utang tidak ditemukan'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Nominal pembayaran harus lebih dari 0'; end if;
  select coalesce(sum(abs(amount)), 0) into v_paid from transactions
    where debt_id = p_debt and sign(amount) = case when d.direction = 'owe' then -1 else 1 end;
  if v_paid + p_amount > d.principal then raise exception 'Pembayaran melebihi sisa utang'; end if;
  insert into transactions (tx_date, type, amount, category_id, account_id, note, debt_id)
    values (coalesce(p_date, current_date), 'debt', case when d.direction = 'owe' then -p_amount else p_amount end, null, p_account, nullif(p_note, ''), p_debt);
end;
$$;

grant execute on function create_debt(text, text, numeric, date, text, uuid, date) to authenticated;
grant execute on function update_debt(uuid, text, numeric, date, text) to authenticated;
grant execute on function add_debt_payment(uuid, uuid, numeric, date, text) to authenticated;
