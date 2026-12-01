-- Zu jedem Foto der feste Text, der mit ihm gepostet wird.
--
-- Bisher waren Bild und Text unabhaengig: queue-scheduled-content holt
-- das naechste Foto aus der Rotation und laesst den Text getrennt davon
-- schreiben. Welches Foto dabei herauskam, wusste der Text nie. Bei
-- allgemeinen Texten faellt das nicht auf; sobald ein Foto etwas
-- Bestimmtes zeigt - den Korsi, den Grillplatz, das Laub im Hof - passt
-- ein beliebiger Text nicht mehr dazu.
--
-- Dieselbe Bauart wie media_override: Bucket und Dateiname als
-- Schluessel, RLS an und keine Policy, also nur ueber service_role
-- lesbar. Fehlt zu einem Foto eine Zeile, bleibt alles wie bisher und
-- der Text wird geschrieben.
create table if not exists public.media_caption (
  bucket     text        not null,
  name       text        not null,
  caption    text        not null,
  grund      text,
  updated_at timestamptz not null default now(),
  primary key (bucket, name)
);

alter table public.media_caption enable row level security;

comment on table public.media_caption is
  'Fester Beitragstext je Foto. Ohne Zeile schreibt queue-scheduled-content den Text wie bisher.';
