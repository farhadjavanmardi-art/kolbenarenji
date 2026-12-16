# Supabase-Teile, die nicht im Repo leben

Datenbank und Edge Functions dieses Projekts liegen in Supabase, nicht
hier. Dieser Ordner haelt nur fest, was noch angewandt werden muss.

## Offen: fester Text je Foto

`queue-scheduled-content` holt das naechste Foto aus der Rotation und
laesst den Text getrennt davon schreiben. Welches Foto dabei herauskam,
weiss der Text nicht. Bei allgemeinen Texten faellt das nicht auf; sobald
ein Foto etwas Bestimmtes zeigt - den Korsi, den Grillplatz, das Laub im
Hof - passt ein beliebiger Text nicht mehr dazu.

### 1. Migrationen

In dieser Reihenfolge:

    migrations/20261201_media_caption.sql        Tabelle
    migrations/20261201_media_caption_texte.sql  die elf Texte

### 2. Aenderung in queue-scheduled-content

Dieser Helfer kommt dazu:

```ts
/* Zu einem Bild den fest hinterlegten Text holen.

   Der Dateiname steht am Ende der Adresse. Zeigt media_override fuer
   dieses Bild woanders hin, passt der Name nicht und es findet sich
   keine Zeile - dann bleibt es beim geschriebenen Text, so wie bisher.
   Lieber ein allgemeiner Text als gar keiner. */
async function festerTextZumBild(bucket: string, url: string): Promise<string | null> {
  const name = decodeURIComponent(url.split("?")[0].split("/").pop() || "");
  if (!name) return null;
  const res = await fetch(
    `${SB_URL}/rest/v1/media_caption?select=caption` +
      `&bucket=eq.${encodeURIComponent(bucket)}&name=eq.${encodeURIComponent(name)}`,
    { headers: sbHeaders() },
  );
  if (!res.ok) return null;
  const zeilen = await res.json();
  return Array.isArray(zeilen) && zeilen.length ? String(zeilen[0].caption) : null;
}
```

Und in `runJob` wird bei `instagram-post` und `telegram-post` erst das
Bild geholt, dann sein Text gesucht. Aus

```ts
const t = await beitragstext("instagram", cfg, heute);
const bild = await nextMedia("insta-photos");
```

wird

```ts
const bild = await nextMedia("insta-photos");
const fest = await festerTextZumBild("insta-photos", bild);
const t = fest
  ? { text: fest, ersatz: false }
  : await beitragstext("instagram", cfg, heute);
```

Die Reihenfolge dreht sich also um: erst das Bild, dann der Text. Fuer
Telegram dasselbe mit `telegram-photos` und `bilder[0]`.

Nichts weiter aendert sich. Fehlt zu einem Foto eine Zeile, laeuft alles
wie bisher: Claude schreibt, und faellt der aus, kommt der feste
Ersatztext.

### 3. Danach pruefen

`instagram-post` von Hand ausloesen und in `content_queue` nachsehen, ob
die Bildunterschrift zum `image_url` derselben Zeile passt.

## Warum das hier liegt und nicht laengst angewandt ist

Der Supabase-Connector dieser Sitzung zeigt auf ein anderes Konto, das
dieses Projekt nicht sieht, und das hinterlegte Netzwerk-Secret ist der
oeffentliche Schluessel. Damit laesst sich nichts schreiben. Ein im
Befehl mitgegebener Schluessel hilft nicht: der Proxy ersetzt den
`apikey`-Header durch den hinterlegten.
