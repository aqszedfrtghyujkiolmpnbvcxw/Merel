# Merel

Merel is een persoonlijke AI-chat die volledig in de browser draait. Er is geen account, geen server en geen betaalde API. Het taalmodel wordt één keer gedownload en blijft daarna op het toestel.

## Wat ze doet

- Praat standaard Nederlands, warm en behulpzaam.
- Bewaart gesprekken lokaal in IndexedDB.
- Werkt als installeerbare webapp, ook offline na de eerste download.
- Leest antwoorden voor met de stem van het toestel.

## Slot

Bij de eerste start vraagt Merel om Face ID via WebAuthn, of om een pincode als Face ID niet beschikbaar is. Daarna moet je opnieuw ontgrendelen bij elke start en nadat de app een minuut op de achtergrond stond. Dit is een lokaal privacy-slot, geen serverlogin.

## Lokaal starten

```bash
npm install
npm run dev
```

De persoonlijkheid en de openingszin staan in `src/persona.js`.

## Modellen

- Klein en snel: Qwen2.5 0.5B Instruct, ongeveer 276 MB.
- Groter en slimmer: Qwen2.5 1.5B Instruct, ongeveer 840 MB.

Op een iPhone is het kleine model de veilige keuze. Safari geeft een webpagina maar beperkt geheugen.

## Hosting

De app is een statische site en gebruikt relatieve paden, dus ze werkt ook in een submap. De workflow in `.github/workflows/pages.yml` bouwt `dist` en zet die op GitHub Pages. Face ID werkt alleen op HTTPS of localhost.
