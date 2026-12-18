# otp

OpenTripPlanner 2.10 för SL-trafiken: GTFS Regional (static + realtid) och OSM för Stockholms län.
Samma image körs lokalt på Macen, på NAS:en och på Fly. Grafen byggs nattligt i GitHub Actions.

```
data (navets GTFS + Geofabrik) → graf (work/graph.obj) → image (OTP + graf) → ghcr.io → Mac / NAS / Fly
```

## Snabbast: nattens färdiga graf

Ingen egen grafbyggning och inga nycklar: realtiden kommer från navet-api. Kräver bara Docker Desktop (minst 7 GB RAM).

```bash
make run-ghcr               # hämtar ghcr.io/bangzulu/otp:latest och startar OTP på http://localhost:8080
make web                    # i ett annat fönster: resesöket på http://localhost:8000
```

Imagen finns för både Apple-chip (arm64) och Intel/NAS/Fly (amd64).

## Bygga grafen själv på Macen

Krav: Docker Desktop (ge den minst 10 GB RAM under Settings → Resources), `brew install osmium-tool`, python3 (`make data` skapar själv en `.venv` med pyosmium).

```bash
make data                   # SL-GTFS (från navet) + OSM-utdrag för länet → work/
make graph                  # bygger work/graph.obj
make serve                  # http://localhost:8080 (med realtid)
make serve RT=0             # utan realtid, sparar kvot
make smoke                  # röktest: Skärholmen → T-Centralen, och stegfritt Kellgrensgatan → T-Centralen via Stadshagen
```

`make serve` stoppar om grafen är äldre än OSM/GTFS/build-config (t.ex. om `make graph` misslyckats). Resesöket visar
när grafen byggdes i toppfältet.

- Debug-UI: http://localhost:8080
- GraphQL (GTFS-API): `POST /otp/gtfs/v1` (sökning: `planConnection`), GraphiQL: http://localhost:8080/graphiql

### Resesök i SL-stil

```bash
make serve          # fönster 1: OTP
make web            # fönster 2: http://localhost:8000
```

Formulär, filter, resultatlista och detaljvy med karta är byggda efter SL:s resesök. Platsuppslaget är
[bangzulu/typeahead](https://github.com/bangzulu/typeahead) (API på platsuppslag.fly.dev).
`web/serve.py` serverar sidan och skickar `/otp/…` vidare till OTP. Byt OTP med `OTP_URL` och platsuppslag med `PLACES_URL`.
Kartbakgrund: med `CARTO_KEY` (i `.env` eller som Fly-secret) CARTO Positron/Dark Matter. Utan nyckel OpenStreetMaps kartbilder,
färgade i CSS till samma stil: grå i ljust läge, mörkgrå i mörkt läge (`.karta-ljus`/`.karta-mork` i style.css).
Sökningen ligger i adressfältet, så en sökning kan delas eller laddas om.

Störningar hämtas från SL Deviations (samma källa som sl.se/trafikläget och tabellen) via `web/serve.py`, högst ett anrop per minut.
Ett meddelande visas på en delsträcka om det gäller linjen och, om det anger hållplatser, någon hållplats på sträckan.
Hissar och entréer visas vid den hållplats man kliver på eller av. Skyltar, utrop, trygghet och halka visas inte.
Om Deviations inte svarar används OTP:s egna meddelanden (GTFS-RT). Då filtreras meddelanden som bara är avsedda för skyltar bort med regler i `web/config.json` (`hideAlerts`).
Varje regel är ett reguljärt uttryck mot rubriken (`header`) och/eller texten (`text`). Dubbletter inom samma delsträcka visas bara en gång.

**Urval och rangordning (som Google):** resesöket kör flera sökprofiler mot OTP parallellt (standard, mindre gång,
färre byten, spårtrafik) och rangordnar kandidaterna själv: restid med vikt per trafikslag (tunnelbana gynnas), gång och
väntan vid byten, plus bytesstraff per par av trafikslag (tunnelbana–tunnelbana billigt, buss–annat dyrt). Listan blandar
de bästa olika vägarna (sträckor, så 17/18/19 räknas som en väg) med nästa avgångar för den bästa vägen, sorterat på avgångstid.
Allt styrs i `web/config.json` → `alternatives` (profiler) och `ranking` (vikter, bytesstraff, marginaler, antal).
Med Viktning öppen visas OTP:s kostnad och resesökets poäng per resa.

**Stegfritt:** SL:s GTFS saknar uppgift om rullstolsåtkomst för hållplatserna, så `routingDefaults.wheelchairAccessibility` i
router-config släpper igenom okända hållplatser och turer utan extra kostnad (`unknownCost: 0`). Med en kostnad per okänd
hållplats och tur blev varje byte så dyrt att OTP hellre lät folk gå 1,6 km (Slussen → Gotlandsgatan i stället för byte till
Skanstull). Om vägen är stegfri avgör OSM-gångnätet (hissar, trappor, rulltrappor). Med stegfritt skickar resesöket
dessutom `walk.reluctance` 4 och `walk.boardCost` 300 (i stället för 2,5 och 600), så att byte + hiss väger lättare än en lång
promenad. Resesökets egen rangordning räknar då gång ×3 i stället för ×1,3 (`ranking.stegfrittWalkWeight`). Reglagen
under Viktning går före.
`transferRequests` i build-config beräknar även stegfria byten. Gångsträckorna visar hissar, rulltrappor, trappor och entréer
från OSM (t.ex. Stadshagen, där hissar och rulltrappor har SL:s referensnummer).
`scripts/fix_osm.py` körs i `make data` och rättar hisslinjer (`highway=elevator` på en way) vars punkter också är taggade
som hissar. OTP hoppar annars över hela hissen, och då försvinner t.ex. Stadshagen ur stegfria resor.

**Bara gång:** `itineraryFilters.nonTransitGeneralizedCostLimit` = `"2m + 1.1 t"` i router-config tar bort resor helt till fots
när de är mer än 10 % (+2 min) "dyrare" än bästa kollektivtrafikresan (OTP:s standard är `1h + 2.0 t`). Gång vid byten påverkas inte.

**Viktning (test)** under formuläret har reglage för OTP:s kostnadsparametrar: gång, väntan, byten, viktning per trafikslag,
realtid och resultatfilter. Med en sökning gjord uppdateras resultatet direkt, och varje resa visar sin generaliserade kostnad.
*Visa som router-config* ger de ändrade värdena som `routingDefaults`, färdiga att klistra in i `config/router-config.json`. Frågan finns i `web/plan.graphql`.

Testa den deploybara imagen precis som den körs på NAS/Fly:

```bash
make image && make run-image
```

### Trafiklab-kvot

OTP drar ingen egen kvot. Statisk GTFS kommer från navets datarelease och realtid från navet-api
([bangzulu/navet](https://github.com/bangzulu/navet)), som hämtar från Trafiklab högst var 30:e sekund (ServiceAlerts
var 120:e) och fördelar Bronze-kvoten (30 000/månad) över alla prototyper. När kvoten är slut för stunden får OTP
senast hämtade data.

## GitHub Actions (nattlig graf)

`.github/workflows/build-graph.yml` körs ca 04:47 varje natt (efter navets datarelease), vid ändringar i config/,
scripts/, docker/ eller Makefile, och kan köras manuellt:
data → graf → image → röktest → push till `ghcr.io/bangzulu/otp:latest` och `:<otp-version>-<datum>` (amd64 + arm64).
Pushas bara om röktestet går igenom, annars ligger gårdagens image kvar.

Secrets/variabler (Settings → Secrets and variables → Actions):

| Namn | Typ | |
|---|---|---|
| `BUILD_HEAP` | variable | standard `11g`. Sänk om runnern har mindre RAM |
| `FLY_API_TOKEN` + `FLY_APP` | secret + variable | valfritt, aktiverar deploy till Fly |

## NAS (Ugreen / valfri Docker-host)

```bash
cd deploy/nas
docker login ghcr.io          # PAT med read:packages om paketet är privat
docker compose up -d
```

Lägg `deploy/nas/update.sh` i cron efter bygget, t.ex. `30 4 * * *`. Den hämtar ny image och startar om bara om den har ändrats.
OTP behöver ca 5 GB heap + overhead (`mem_limit` 6,5 GB), så uppgradera NAS:en till 16 GB RAM.
Nå den utifrån via Tailscale eller Cloudflare Tunnel, ingen portforward.

## Fly

Resesöket ligger på **https://resesok.fly.dev** och, tills vidare, även på **https://sl-resesok.fly.dev** (den nya adressen stoppas av vissa nätverksfilter för nya domäner; se `VIDAREKOPPLA` i `fly.yml`). Två appar i `arn`:

| App | Vad | Kostnad |
|---|---|---|
| `resesok` | `web/serve.py` + sidan, 256 MB. Startar vid besök, väcker OTP och navet-api, stänger av sig efter 60 min utan anrop | bara när den används |
| `sl-otp` | OTP + nattens graf, 6 GB, **privat** (bara `http://sl-otp.flycast`), stoppas när ingen söker | bara de timmar den kör |

Öppnar du resesöket startar OTP och navet-api direkt i bakgrunden (OTP tar ca 30–60 s). Medan sidan används hålls OTP vaken;
efter en timme utan anrop stängs allt av. Realtid och platsuppslag kommer från navet-api.

- `.github/workflows/build-graph.yml` deployar nattens graf till `sl-otp`.
- `.github/workflows/fly.yml` deployar båda vid ändringar i `web/` eller `deploy/fly/` (eller manuellt) och röktestar en sökning Skärholmen → T-Centralen.
- Kräver secret `FLY` (Fly organisationstoken). Vill du ha OTP alltid igång: `min_machines_running = 1` i `deploy/fly/fly.toml`.

## Justera

- **Version:** `OTP_VERSION` i `Makefile`. Grafen måste byggas med samma version som den körs med, vilket imagen garanterar.
- **Område:** `OSM_BBOX` (lon_min,lat_min,lon_max,lat_max) i `scripts/fetch-data.sh`.
- **Tidsfönster:** `transitServiceStart/End` i `config/build-config.json` (−2 d … +45 d håller nere RAM-behovet).
- **Realtid:** frekvenser i `config/router-config.json`. Flödena kommer från navet-api (`https://navet-api.fly.dev/v1/rt/…`), som håller Trafiklab-nyckeln och kvotvakten.
