# Krusas prognožu lapa — palaišana datorā

Šajā ZIP ir pilns pašreizējās lapas pirmkods, konfigurācija, atkarību saraksts un precīzu versiju fails, kartes bibliotēka un licences. Tas atbilst publicētās vietnes 5. versijai.

## Ātrā palaišana Windows datorā

1. Instalē Node.js 22.13.0 vai jaunāku versiju, kas atbilst projekta `package.json` prasībai. Instalētājs: https://nodejs.org/ . Pēc instalēšanas aizver un no jauna atver termināli.
2. Izpako visu ZIP failu parastā mapē. Nepalaid programmu tieši ZIP iekšpusē.
3. Atver `PALAIST-WINDOWS.cmd`. Tas ar npm/npx lejupielādēs pnpm 11.25.0 un instalēs projektā norādītās atkarības, pēc tam palaidīs lapu. Pirmajā reizē instalēšana var aizņemt vairākas minūtes.
4. Pārlūkā atver http://localhost:5173/ . Ja terminālis rāda citu adresi, izmanto terminālī norādīto adresi.
5. Kamēr lieto lapu, termināļa logam jāpaliek atvērtam. Apturēšana: Ctrl+C.

## Palaišana VS Code terminālī vai citā operētājsistēmā

Atver izpakoto `krusas-prognoze` mapi un izpildi:

```sh
npx --yes pnpm@11.25.0 install --frozen-lockfile
npm run dev
```

Atver http://localhost:5173/ . Turpmākām palaišanas reizēm pietiek ar `npm run dev`, kamēr nav mainītas projekta atkarības.

## Kas ir iekļauts

- `lib/dashboard.html` — lapas HTML izkārtojums.
- `public/styles.css` — lapas noformējums.
- `public/app.mjs` — saskarne, vietu meklēšana un API pieprasījumi.
- `public/model.mjs` — riska punktu aprēķins.
- `public/map.mjs` un `public/vendor/leaflet/` — karte un Leaflet bibliotēka ar licenci.
- `lib/radar.mjs` un `app/api/radar/route.ts` — OPERA radara datu nolasīšana serverī.
- `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` — atkarības un to instalēšanas konfigurācija.
- `app/`, `scripts/`, `worker/`, pārējie konfigurācijas faili — esošās Vinext/Cloudflare lietotnes pirmkods.
- `README.md` — datu avoti, formulas un ierobežojumi.
- `VERSIJA.txt` — eksportētās versijas identifikācija.

## Darbības nosacījumi

- Nepieciešams internets: prognozes un vietu meklēšana nāk no Open-Meteo, radars no EUMETNET OPERA/MeteoGate/ORD, kartes pamatne no OpenStreetMap.
- Laikapstākļu API atslēga nav nepieciešama. Avotu pieejamības un nekomerciālās lietošanas nosacījumi joprojām ir spēkā.
- Instalējamās pakotnes nav iekļautas kā `node_modules`: tās automātiski lejupielādē instalēšanas komanda. ZIP satur pilnu sarakstu un versiju fiksāciju.
- Lapa jāpalaiž kā lietotne ar serveri. Atverot tikai HTML failu ar dubultklikšķi, pilna funkcionalitāte nedarbosies.
- Radara kartītē avota atzīme `undetect` attēlota kā 0 dBZ; eksportā saglabāti sākotnējie dati. Trūkstoši dati nav nulle.
- `.openai/hosting.json` saglabā esošās ChatGPT Sites vietnes identifikatoru. Lokālai palaišanai nav vajadzīga piekļuve tās kontam. Šis ZIP pats neko nepublicē.
- Arhīvā nav Git vēstures, API atslēgu, piekļuves žetonu vai šīs darba vides pagaidu failu.

Ja instalēšana neizdodas, pārbaudi `node --version` un saglabā precīzu kļūdas tekstu no termināļa.
