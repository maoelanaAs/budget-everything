-- Bunga tetap pada utang & piutang.
-- `debts.interest` = total bunga (nominal tetap). Total tagihan = pokok + bunga.
-- Pembayaran dialokasikan ke bunga dulu, lalu pokok:
--   bagian pokok -> baris type 'debt' (hanya menggerakkan saldo akun)
--   bagian bunga -> baris 'expense' (utang saya) atau 'income' (piutang saya) di kategori "Bunga Utang" / "Bunga Piutang",
--                   sehingga anggaran dan statistik mencerminkan biaya/pendapatan bunga yang sebenarnya.
-- Baris-baris dari satu pembayaran diikat `payment_id` supaya bisa dihapus bersama.

alter table debts add column if not exists interest numeric(14,2) not null default 0 check (interest >= 0);

alter table transactions add column if not exists payment_id uuid;
create index if not exists transactions_payment_idx on transactions (payment_id) where payment_id is not null;

-- debt_id kini boleh juga dipakai baris expense/income (bagian bunga); jenis debt tetap wajib punya debt_id.
alter table transactions drop constraint if exists tx_debt_chk;
alter table transactions add constraint tx_debt_chk check (type::text <> 'debt' or (debt_id is not null and amount <> 0));

drop function if exists create_debt(text, text, numeric, date, text, uuid, date);
drop function if exists update_debt(uuid, text, numeric, date, text);

-- >>> fungsi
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
