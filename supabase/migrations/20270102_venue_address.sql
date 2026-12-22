-- Адреса залу в довіднику місць проведення: за нею зал зіставляється з подією,
-- коли назва в Karabas загальна («Новый зал», «Зал») — сторінка події дає streetAddress.
alter table public.venues add column if not exists address text;
create index if not exists venues_address on public.venues (lower(address)) where address is not null;
