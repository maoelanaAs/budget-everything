-- Skema Supabase (PostgreSQL) untuk aplikasi budgeting, dipetakan dari BUDGETING.xlsx
-- Jalankan sekali di Supabase → SQL Editor.

create type category_type as enum ('expense', 'income');
create type budget_group  as enum ('need', 'want', 'saving');        -- kolom "Jenis" N / W / S di DASHBOARD
create type tx_type       as enum ('expense', 'income', 'adjustment', 'debt'); -- adjustment = "PENYESUAIAN SALDO" (boleh negatif)

create table accounts (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null default auth.uid() references auth.users on delete cascade,
  name             text not null,
  sort_order       int  not null default 0,
  min_balance      numeric(14,2) not null default 0,   -- saldo yang ditahan (di Excel: Mandiri 25.000, BRI 50.000)
  include_in_total boolean not null default true,      -- di Excel: Brizzi & E-money tidak ikut "Total Saldo"
  is_active        boolean not null default true,
  unique (user_id, name)
);

create table categories (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  name        text not null,
  type        category_type not null,
  grp         budget_group,                       -- hanya untuk expense
  icon        text,                               -- emoji; kosong = otomatis dari nama
  sort_order  int not null default 0,
  is_active   boolean not null default true,
  unique (user_id, type, name)
);

-- Utang & piutang (lihat migrations/003_debts.sql). Uang masuk/keluar akun dicatat di transactions (type = 'debt').
create table debts (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  person      text not null,
  direction   text not null check (direction in ('owe', 'owed')),   -- owe = saya berutang, owed = orang berutang ke saya
  principal   numeric(14,2) not null check (principal > 0),
  interest    numeric(14,2) not null default 0 check (interest >= 0),   -- bunga tetap (total); tagihan = pokok + bunga
  due_date    date,
  note        text,
  created_on  date not null default current_date,
  created_at  timestamptz not null default now()
);
create index on debts (user_id, created_on);

create table transactions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users on delete cascade,
  tx_date      date not null,
  type         tx_type not null,
  amount       numeric(14,2) not null,
  category_id  uuid references categories(id),
  account_id   uuid not null references accounts(id),
  note         text,
  split_id     uuid,                    -- baris dengan split_id sama = satu transaksi yang dibagi ke beberapa kategori
  debt_id      uuid references debts(id) on delete cascade,   -- type 'debt' (pokok) atau expense/income bagian bunga dari pembayaran utang
  payment_id   uuid,                    -- baris-baris dari satu pembayaran utang (pokok + bunga) diikat id yang sama
  created_at   timestamptz not null default now(),
  constraint tx_amount_chk   check (type::text in ('adjustment', 'debt') or amount > 0),
  constraint tx_category_chk check (type::text in ('adjustment', 'debt') or category_id is not null),
  constraint tx_debt_chk     check (type::text <> 'debt' or (debt_id is not null and amount <> 0))
);
create index on transactions (user_id, tx_date);
create index on transactions (user_id, category_id, tx_date);
create index on transactions (user_id, account_id);
create index on transactions (debt_id) where debt_id is not null;
create index on transactions (payment_id) where payment_id is not null;

create table transfers (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid() references auth.users on delete cascade,
  tx_date         date not null,
  from_account_id uuid not null references accounts(id),
  to_account_id   uuid not null references accounts(id),
  amount          numeric(14,2) not null check (amount > 0),
  admin_fee       numeric(14,2) not null default 0,   -- negatif = bonus/cashback (ada 1 baris -750 di Excel)
  note            text,
  check (from_account_id <> to_account_id)
);
create index on transfers (user_id, tx_date);

create table budgets (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users on delete cascade,
  period_start  date not null,                    -- "Tgl Mulai" periode (sekarang tanggal 1)
  category_id   uuid not null references categories(id),
  amount        numeric(14,2) not null default 0,
  unique (user_id, period_start, category_id)
);

-- Saldo akun = pemasukan/penyesuaian - pengeluaran - mutasi keluar - biaya admin + mutasi masuk
-- (sama dengan rumus kolom "Saldo" di sheet DASHBOARD)
create view account_balances with (security_invoker = true) as
select a.id as account_id, a.name, a.sort_order, a.min_balance, a.include_in_total,
  coalesce((select sum(case when t.type = 'expense' then -t.amount else t.amount end)
            from transactions t where t.account_id = a.id), 0)
  + coalesce((select sum(amount) from transfers where to_account_id = a.id), 0)
  - coalesce((select sum(amount + admin_fee) from transfers where from_account_id = a.id), 0) as balance
from accounts a;

alter table accounts     enable row level security;
alter table categories   enable row level security;
alter table transactions enable row level security;
alter table transfers    enable row level security;
alter table budgets      enable row level security;
alter table debts        enable row level security;

create policy own_rows on accounts     for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy own_rows on categories   for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy own_rows on transactions for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy own_rows on transfers    for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy own_rows on budgets      for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy own_rows on debts        for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Hak akses untuk pengguna yang sudah login (proyek Supabase baru tidak memberi ini otomatis).
-- Data tetap dibatasi per pengguna oleh policy RLS di atas. Pengguna anonim tidak diberi akses.
grant usage on schema public to authenticated;
grant select, insert, update, delete on accounts, categories, transactions, transfers, budgets, debts to authenticated;
grant select on account_balances to authenticated;

-- ----- Split Transaction (juga ada di migrations/002_split_transaction.sql) -----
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

-- ----- Utang & piutang: fungsi (juga ada di migrations/003 dan 004) -----
-- Cari (atau buat) kategori bunga milik pengguna.
create or replace function debt_interest_category(p_direction text)
returns uuid
language plpgsql
security invoker
as $$
declare v uuid; v_name text; v_type category_type;
begin
  if p_direction = 'owe' then v_name := 'Bunga Utang'; v_type := 'expense';
  else v_name := 'Bunga Piutang'; v_type := 'income'; end if;
  select id into v from categories where type = v_type and name = v_name limit 1;
  if v is null then
    insert into categories (name, type, grp, icon)
      values (v_name, v_type, case when v_type = 'expense' then 'need'::budget_group else null end, case when v_type = 'expense' then '💸' else '💰' end)
      returning id into v;
  end if;
  return v;
end;
$$;

-- Catat utang baru (dan, bila p_account diisi, uang pokok yang masuk/keluar akun) dalam satu transaksi database.
create or replace function create_debt(p_person text, p_direction text, p_principal numeric, p_due date, p_note text, p_account uuid, p_date date, p_interest numeric default 0)
returns uuid
language plpgsql
security invoker
as $$
declare v_id uuid; v_date date := coalesce(p_date, current_date);
begin
  if p_principal is null or p_principal <= 0 then raise exception 'Nominal harus lebih dari 0'; end if;
  if coalesce(p_interest, 0) < 0 then raise exception 'Bunga tidak boleh negatif'; end if;
  if coalesce(trim(p_person), '') = '' then raise exception 'Nama orang wajib diisi'; end if;
  if p_direction not in ('owe', 'owed') then raise exception 'Arah utang tidak valid'; end if;
  insert into debts (person, direction, principal, interest, due_date, note, created_on)
    values (trim(p_person), p_direction, p_principal, coalesce(p_interest, 0), p_due, nullif(p_note, ''), v_date) returning id into v_id;
  if p_account is not null then
    insert into transactions (tx_date, type, amount, category_id, account_id, note, debt_id)
      values (v_date, 'debt', case when p_direction = 'owe' then p_principal else -p_principal end, null, p_account, nullif(p_note, ''), v_id);
  end if;
  return v_id;
end;
$$;

-- Ubah data utang. Bila pokok berubah, uang pokok di akun ikut disesuaikan.
create or replace function update_debt(p_id uuid, p_person text, p_principal numeric, p_due date, p_note text, p_interest numeric default 0)
returns void
language plpgsql
security invoker
as $$
declare d debts%rowtype; v_paid_p numeric; v_paid_i numeric; v_sign int;
begin
  select * into d from debts where id = p_id for update;
  if not found then raise exception 'Utang tidak ditemukan'; end if;
  if p_principal is null or p_principal <= 0 then raise exception 'Nominal harus lebih dari 0'; end if;
  if coalesce(p_interest, 0) < 0 then raise exception 'Bunga tidak boleh negatif'; end if;
  if coalesce(trim(p_person), '') = '' then raise exception 'Nama orang wajib diisi'; end if;
  v_sign := case when d.direction = 'owe' then 1 else -1 end;
  select coalesce(sum(abs(amount)), 0) into v_paid_p from transactions where debt_id = p_id and type::text = 'debt' and sign(amount) = -v_sign;
  select coalesce(sum(amount), 0) into v_paid_i from transactions where debt_id = p_id and type::text <> 'debt';
  if p_principal < v_paid_p then raise exception 'Nominal tidak boleh lebih kecil dari yang sudah dibayar'; end if;
  if coalesce(p_interest, 0) < v_paid_i then raise exception 'Bunga tidak boleh lebih kecil dari yang sudah dibayar'; end if;
  update debts set person = trim(p_person), principal = p_principal, interest = coalesce(p_interest, 0), due_date = p_due, note = nullif(p_note, '') where id = p_id;
  update transactions set amount = v_sign * p_principal where debt_id = p_id and type::text = 'debt' and sign(amount) = v_sign;
end;
$$;

-- Catat pembayaran/cicilan. Bunga dibayar dulu, sisanya pokok. Ditolak bila melebihi sisa;
-- baris utang dikunci agar dua pembayaran tidak saling menimpa.
create or replace function add_debt_payment(p_debt uuid, p_account uuid, p_amount numeric, p_date date, p_note text)
returns void
language plpgsql
security invoker
as $$
declare d debts%rowtype; v_paid_p numeric; v_paid_i numeric; v_int_due numeric; v_pri_due numeric; v_int numeric; v_pri numeric;
        v_pay uuid := gen_random_uuid(); v_date date; v_sign int;
begin
  select * into d from debts where id = p_debt for update;
  if not found then raise exception 'Utang tidak ditemukan'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Nominal pembayaran harus lebih dari 0'; end if;
  v_sign := case when d.direction = 'owe' then 1 else -1 end;
  v_date := coalesce(p_date, current_date);
  select coalesce(sum(abs(amount)), 0) into v_paid_p from transactions where debt_id = p_debt and type::text = 'debt' and sign(amount) = -v_sign;
  select coalesce(sum(amount), 0) into v_paid_i from transactions where debt_id = p_debt and type::text <> 'debt';
  v_int_due := greatest(d.interest - v_paid_i, 0);
  v_pri_due := greatest(d.principal - v_paid_p, 0);
  if p_amount > v_int_due + v_pri_due then raise exception 'Pembayaran melebihi sisa utang'; end if;
  v_int := least(p_amount, v_int_due);
  v_pri := p_amount - v_int;
  if v_pri > 0 then
    insert into transactions (tx_date, type, amount, category_id, account_id, note, debt_id, payment_id)
      values (v_date, 'debt', -v_sign * v_pri, null, p_account, nullif(p_note, ''), p_debt, v_pay);
  end if;
  if v_int > 0 then
    insert into transactions (tx_date, type, amount, category_id, account_id, note, debt_id, payment_id)
      values (v_date, case when d.direction = 'owe' then 'expense' else 'income' end::tx_type, v_int, debt_interest_category(d.direction), p_account, coalesce(nullif(p_note, ''), 'Bunga ' || d.person), p_debt, v_pay);
  end if;
end;
$$;

grant execute on function debt_interest_category(text) to authenticated;
grant execute on function create_debt(text, text, numeric, date, text, uuid, date, numeric) to authenticated;
grant execute on function update_debt(uuid, text, numeric, date, text, numeric) to authenticated;
grant execute on function add_debt_payment(uuid, uuid, numeric, date, text) to authenticated;
