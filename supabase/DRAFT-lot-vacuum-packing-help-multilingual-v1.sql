-- Ajoute quatre emplacements marchands facultatifs pour le dialogue
-- « mise sous vide ». Aucune valeur ni règle de commande n'est modifiée.
begin;

do $$
begin
  if public.communication_text_keys() <> array[
    'order_help_button_label','order_help_title','order_help_body',
    'checkout_info','pickup_explanation','delivery_local_explanation',
    'delivery_carrier_explanation','slot_warning','sanitary_warning',
    'order_success_title','order_success_body','confirmation_pickup',
    'confirmation_delivery_local','confirmation_delivery_carrier',
    'email_confirmation_subject','email_confirmation_body',
    'confirmation_withdrawal_request','billing_profile_explanation'
  ]::text[] then
    raise exception 'SCANYM_SCHEMA_DRIFT: communication_text_keys() inattendu';
  end if;
  if public.public_communication_text_keys() <> array[
    'order_help_button_label','order_help_title','order_help_body',
    'checkout_info','pickup_explanation','delivery_local_explanation',
    'delivery_carrier_explanation','slot_warning','sanitary_warning',
    'order_success_title','order_success_body','confirmation_pickup',
    'confirmation_delivery_local','confirmation_delivery_carrier',
    'billing_profile_explanation'
  ]::text[] then
    raise exception 'SCANYM_SCHEMA_DRIFT: public_communication_text_keys() inattendu';
  end if;
end $$;

create or replace function public.communication_text_keys()
returns text[] language sql immutable set search_path = ''
as $$
  select array[
    'order_help_button_label','order_help_title','order_help_body',
    'checkout_info','pickup_explanation','delivery_local_explanation',
    'delivery_carrier_explanation','slot_warning','sanitary_warning',
    'order_success_title','order_success_body','confirmation_pickup',
    'confirmation_delivery_local','confirmation_delivery_carrier',
    'email_confirmation_subject','email_confirmation_body',
    'confirmation_withdrawal_request','billing_profile_explanation',
    'vacuum_packing_info_fr','vacuum_packing_info_en',
    'vacuum_packing_info_ar','vacuum_packing_info_nl'
  ]::text[]
$$;

create or replace function public.public_communication_text_keys()
returns text[] language sql immutable set search_path = ''
as $$
  select array[
    'order_help_button_label','order_help_title','order_help_body',
    'checkout_info','pickup_explanation','delivery_local_explanation',
    'delivery_carrier_explanation','slot_warning','sanitary_warning',
    'order_success_title','order_success_body','confirmation_pickup',
    'confirmation_delivery_local','confirmation_delivery_carrier',
    'billing_profile_explanation','vacuum_packing_info_fr',
    'vacuum_packing_info_en','vacuum_packing_info_ar',
    'vacuum_packing_info_nl'
  ]::text[]
$$;

do $$
begin
  if (public.communication_text_keys())[19:22] <> array[
       'vacuum_packing_info_fr','vacuum_packing_info_en',
       'vacuum_packing_info_ar','vacuum_packing_info_nl']::text[]
    or (public.public_communication_text_keys())[16:19] <> array[
       'vacuum_packing_info_fr','vacuum_packing_info_en',
       'vacuum_packing_info_ar','vacuum_packing_info_nl']::text[]
    or public.communication_text_max_length('vacuum_packing_info_fr') <> 500 then
    raise exception 'SCANYM_POSTCHECK_FAILED: vacuum_packing_info_fr';
  end if;
end $$;

commit;
