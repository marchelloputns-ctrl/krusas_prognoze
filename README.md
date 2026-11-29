# Krusas risks Latvijā

Mārtiņa Ērgļa pētījuma eksperimentāls punktu modelis. Esošās vietnes v3 ar vietas meklēšanu un kartes piespraudi, aktuālu GFS prognozi, modeļu salīdzinājumu, konkrētu modeļa aprēķinu arhīvu un OPERA radara pikseļa nolasīšanu.

## Vietas izvēle un pārklājums

Vietu meklē pēc nosaukuma ar Open-Meteo/GeoNames vai izvēlas Leaflet kartē (klikšķis, pārvietojama piespraude, koordinātas). Kartes pamatne ir OpenStreetMap; karte nav radara pārklājuma attēls. Saskarnes secība: vieta, karte, risks, pieci riska faktori. Koordinātas netiek saglabātas lokālajā krātuvē.

GFS un IFS ir globāli modeļi abām puslodēm. ICON-EU aptver Eiropas reģionu; ārpus tā salīdzinājums var nebūt pieejams. OPERA ir Eiropas radaru kompozīts ar pārklājuma robiem. Ārpus tā režģa atbilde ir `outside`; nav piešķirta skaitliska nulles atstarojamība vai kopējais radara vērtējums. Punktu modeļa globāla precizitāte nav validēta.

LI ir NOAA GFS 0.25° `lifted_index` no Open-Meteo; pozitīvām vērtībām rāda plusa zīmi. Avotu sadaļā pieejama pieprasījuma saite un derīguma/saņemšanas laiks. `undetect` kartītē attēlo kā “0 dBZ”, ar skaidrojumu detaļās par šo attēlošanas konvenciju. Avota statuss un `dbz: null` tiek saglabāti aprēķinos un eksportā. Izmērīti 0 dBZ paliek skaitlis 0; `nodata` ir trūkstoši dati un netiek parādīts kā 0 dBZ.

## Dati

- Open-Meteo: fiksēts `gfs_global`, 48 stundas, SI mērvienības, Unix laiks UTC. Attēlojums `Europe/Riga` ar UTC nobīdi, tostarp pārejā uz ziemas laiku.
- Salīdzinājums: `icon_eu` un `ecmwf_ifs025`. Trūkstošos parametrus neaizstāj ar nullēm un pilnu punktu summu nerēķina.
- Single Runs API: izvēlēta GFS inicializācija no 2026-04-02; inicializācija nav publicēšanas laiks. Arhīva prognozei jaunāko radaru nepievieno.
- MeteoGate: aktuālā OPERA DBZH maksimuma GeoTIFF katalogs. Rezerves ceļš ir pakalpojuma sniedzēja dokumentētā publiskās ORD krātuves saraksta piekļuve. Netiek izmantotas CoverageJSON nulles kā radara dBZ.
- Serveris GeoTIFF failu lasa ar HTTP Range, nolasa projekciju un dBZ izvēlētās vietas 1 km pikselī. Atsevišķi apstrādā `undetect` un `nodata`. Pieprasījumi ir tikai lapas atvēršanas vai lietotāja atjaunošanas laikā; kataloga kešs 2 minūtes. Nav API atslēgu vai ieplānotu ārēju pieprasījumu.

## Aprēķins un ierobežojumi

CAPE >1000 J/kg (+2), LI <=-4 (+2), nulles līnija <=3000 m virs jūras (+2), vēja vektoru starpība >10 m/s (+1). Vēja u/v komponentes interpolē 6000 m virs modeļa zemes virsmas, izmantojot 600/500/400 hPa ģeopotenciālos augstumus, salīdzinot ar 10 m vēju. Parametrs `elevation=nan` izslēdz statistisko reljefa pielāgošanu, tāpēc 6 km atskaites punkts ir modeļa režģa vidējais virsmas augstums. Ja nav atbilstoša profila, rezultāts ir nepilnīgs.

Radars >55 dBZ dod +2 tikai apvienotajam novērojuma laika rezultātam: radars ne vecāks par 30 minūtēm, GFS derīguma stunda ne tālāk par 30 minūtēm no novērojuma. Kamēr lapa atvērta, derīgumu pārbauda katru minūti bez ārējo datu pieprasījumiem.

Punkti nav kalibrēta krusas varbūtība vai oficiāls brīdinājums. Zema nulles līnija var dot punktus arī bez konvekcijas. Radara kompozīts negarantē vienmērīgu pārklājumu, un liels dBZ pats par sevi neapstiprina krusu. Vēsturiska validācija pret novērotiem krusas gadījumiem vēl jāveic.

## Izsekojamība

JSON eksports ietver sākotnējās API atbildes, pieprasījumu adreses, atrašanās vietu, derīguma un saņemšanas laikus, aprēķinus, formulas versiju un radara avota failu. Aktuālajai prognozei nepiedēvē izdomātu inicializācijas laiku.

## Uzbūve

- `lib/dashboard.html`, `public/app.mjs`, `public/styles.css`: saskarne.
- `public/map.mjs`, `public/vendor/leaflet/`: Leaflet 1.9.4 karte; licence pievienota.
- `public/model.mjs`: prognozes datu transformācija un punktu modelis.
- `lib/radar.mjs`, `app/api/radar/route.ts`: radara servera piekļuve.
- Vinext / Cloudflare Workers; publicēšana ar Sites darbplūsmu.

Datu izmantošana atbilstoši Open-Meteo nekomerciālās piekļuves nosacījumiem. Datu attiecinājums: Open-Meteo, NOAA, DWD, ECMWF un EUMETNET OPERA; CC BY 4.0. Avotu dokumentācija pieejama lapā.
