-- Configuration marchande Au Lait Cru. À appliquer après le catalogue
-- multilingue. Les quatre textes restent modifiables depuis les réglages.
begin;

do $$
declare
  v_restaurant_id uuid;
begin
  select id into strict v_restaurant_id
  from public.restaurants where slug = 'au-lait-cru';

  if exists (
    select 1 from public.merchant_communication_text
    where restaurant_id = v_restaurant_id
      and text_key = any(array[
        'vacuum_packing_info_fr','vacuum_packing_info_en',
        'vacuum_packing_info_ar','vacuum_packing_info_nl'])
  ) then
    raise exception 'SCANYM_ALREADY_CONFIGURED: aide sous vide Au Lait Cru';
  end if;

  insert into public.merchant_communication_text (restaurant_id, text_key, body)
  select v_restaurant_id, copy.text_key, copy.body
  from (values
    ('vacuum_packing_info_fr', 'La mise sous vide permet d’isoler vos fromages ou saucissons lors d’un voyage en train ou en voiture, ou lors d’un voyage en avion selon les règles de la compagnie et du pays de destination, ou si vous souhaiter les congeler directement au congélateur. Elle n’est pas utile pour la conservation dans votre réfrigérateur !'),
    ('vacuum_packing_info_en', 'Vacuum packing helps keep your cheeses or cured sausages separate during a train or car journey, or when travelling by plane, subject to the airline’s and destination country’s rules, or if you want to put them straight into the freezer. It is not useful for storing them in your refrigerator!'),
    ('vacuum_packing_info_ar', 'يساعد التغليف المفرغ من الهواء على عزل الأجبان أو النقانق المجففة أثناء السفر بالقطار أو السيارة، أو أثناء السفر بالطائرة وفقًا لقواعد شركة الطيران وبلد الوجهة، أو إذا أردتم وضعها مباشرة في المجمّد. وهو غير مفيد لحفظها في الثلاجة!'),
    ('vacuum_packing_info_nl', 'Vacuümverpakken helpt uw kazen of droge worsten apart te houden tijdens een reis met de trein of auto, of tijdens een vliegreis volgens de regels van de luchtvaartmaatschappij en het land van bestemming, of als u ze meteen in de vriezer wilt leggen. Het is niet nuttig voor bewaring in uw koelkast!')
  ) as copy(text_key, body);

  if (select count(*) from public.merchant_communication_text
      where restaurant_id = v_restaurant_id
        and text_key like 'vacuum_packing_info_%') <> 4 then
    raise exception 'SCANYM_POSTCHECK_FAILED: quatre textes requis';
  end if;
end $$;

commit;
