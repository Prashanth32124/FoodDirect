-- Reserve one verified pickup before making any external settlement request.
create or replace function public.claim_payu_pickup(
  p_order uuid, p_driver uuid, p_restaurant uuid, p_version integer,
  p_child_key text, p_payment text, p_txnid text, p_paid bigint,
  p_amount bigint, p_distance integer, p_limit integer
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  o public.orders%rowtype;
begin
  select * into o from public.orders where id = p_order for update;
  if not found or o.status is distinct from 'DRIVER_AT_RESTAURANT'
    or p_driver is null or o.driver_id is distinct from p_driver
    or o.restaurant_id is distinct from p_restaurant
    or o.pg_payment_id is distinct from p_payment
    or o.pg_payment_session_id is distinct from p_txnid
    or o.upi_paid_paise is distinct from p_paid
    or coalesce(nullif(o.food_base_paise, 0), o.food_subtotal_paise) is distinct from p_amount
    or p_amount <= 0 or p_paid < p_amount
    or p_distance is null or p_limit is null or p_distance not between 0 and p_limit
    or exists (select 1 from public.payout_transfers where order_id = p_order and recipient_type = 'RESTAURANT')
  then return false; end if;

  perform 1 from public.restaurants where id = p_restaurant
    and qr_token_version = p_version and settlement_mode = 'payu_split'
    and payu_child_merchant_key = p_child_key for share;
  if not found then return false; end if;

  update public.order_settlement_splits set
    restaurant_status = 'PAYU_RELEASE_REQUESTED', driver_id = p_driver,
    qr_scanned_at = now(), qr_scanned_by = p_driver, qr_scan_distance_m = p_distance,
    qr_proximity_flagged = false, payu_release_response = '{"review_required":true,"stage":"reserved"}'
  where order_id = p_order and restaurant_id = p_restaurant
    and restaurant_status = 'HELD_PENDING_PICKUP' and restaurant_amount_paise = p_amount
    and gross_total_paise = o.total_paise and payu_split_ref is null and settlement_utr is null;
  if not found then return false; end if;
  update public.orders set status = 'QR_SCANNED_PAID', qr_scanned_at = now() where id = p_order;
  return true;
end;
$$;
revoke all on function public.claim_payu_pickup from public, anon, authenticated;
grant execute on function public.claim_payu_pickup to service_role;

-- Prevent a stale manual scan or the legacy payout endpoint from paying again
-- if the restaurant changes mode after the PayU claim.
create or replace function public.protect_payu_pickup()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if tg_table_name = 'payout_transfers' then
    if new.recipient_type = 'RESTAURANT' then
      perform 1 from public.orders where id = new.order_id for update;
      if exists (select 1 from public.order_settlement_splits where order_id = new.order_id
        and (restaurant_status in ('PAYU_RELEASE_REQUESTED','SETTLED') or payu_split_ref is not null))
      then raise exception 'Restaurant settlement already reserved or paid'; end if;
    end if;
  elsif old.restaurant_status in ('PAYU_RELEASE_REQUESTED','SETTLED') then
    if new.restaurant_status = 'RELEASED_ON_QR_SCAN'
      or new.restaurant_status = 'HELD_PENDING_PICKUP'
      or (old.restaurant_status = 'PAYU_RELEASE_REQUESTED' and new.restaurant_status = 'SETTLED'
          and nullif(trim(old.payu_split_ref),'') is null)
    then raise exception 'Cannot overwrite a protected restaurant settlement'; end if;
  end if;
  return new;
end;
$$;
revoke all on function public.protect_payu_pickup from public, anon, authenticated;
drop trigger if exists protect_payu_pickup_transfer on public.payout_transfers;
create trigger protect_payu_pickup_transfer before insert on public.payout_transfers
  for each row execute function public.protect_payu_pickup();
drop trigger if exists protect_payu_pickup_split on public.order_settlement_splits;
create trigger protect_payu_pickup_split before update of restaurant_status on public.order_settlement_splits
  for each row execute function public.protect_payu_pickup();
