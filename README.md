# firstplayer.fun API

Backend for nettsiden [firstplayer.fun](https://firstplayer.fun). Specer og
beslutninger ligger i `firstplayer.fun-docs`. Kjører som tjenesten `api` i
Docker Compose i `firstplayer.fun-infra`, bak Caddy, på
`api.firstplayer.fun`.

- **Node 26** (se `.nvmrc`). Node kjører TypeScript direkte, så det er ingen
  byggsteg. `tsc` brukes bare til typesjekk.
- **Hono** som webrammeverk, **Vitest** til tester.
- **SQLite** via Nodes innebygde `node:sqlite`, én fil (WAL-modus for
  Litestream).

## Kom i gang

```sh
fnm use        # eller nvm use
npm install
npm test
npm run typecheck
npm run dev    # http://localhost:3000/health
```

`npm run dev` henter lokale standardverdier fra `dev.env`: API-et på
`http://localhost:3000`, CORS for nettsidens `npm run dev`
(`http://localhost:5173`), `fake` e-post som logger lenkene, og høyere grenser for Sign-in Links.
Variabler satt i skallet vinner. Start nettsiden med `npm run dev` i
`firstplayer.fun-web`, og logg inn: Sign-in Link-en står i API-loggen
(`"email sent (fake)"`, feltet `links`).

## Konfigurasjon

| Variabel | Standard | |
| --- | --- | --- |
| `PORT` | `3000` | |
| `DATABASE_PATH` | `./data/api.sqlite` (`/data/api.sqlite` i Docker) | Mappa lages ved oppstart. |
| `ALLOWED_ORIGINS` | `https://firstplayer.fun,https://test.firstplayer.fun` | CORS, kommaseparert. `dev.env` setter `http://localhost:5173` lokalt. |
| `RATE_LIMIT_PER_MINUTE` | `300` | Per IP, i minnet (ADR 0002). |
| `SIGN_IN_LIMIT_PER_EMAIL_PER_HOUR` | `3` | Sign-in Links per e-postadresse per time. |
| `SIGN_IN_LIMIT_PER_IP_PER_HOUR` | `10` | Sign-in Links per IP per time. |
| `SIGN_IN_LIMIT_PER_HOUR` | `100` | Sign-in Links totalt per time. |
| `SIGN_IN_LIMIT_PER_DAY` | `250` | Sign-in Links totalt per døgn (Scaleway-kvoten er 10 000 i måneden). |
| `EMAIL_PROVIDER` | `fake` | `fake` (holder e-post i minnet, logger bare emnet) eller `scaleway`. |
| `EMAIL_FROM` | | Kreves for `scaleway`. `no-reply@firstplayer.fun` i prod. |
| `SCALEWAY_SECRET_KEY`, `SCALEWAY_PROJECT_ID` | | Kreves for `scaleway`. Nøkkelen kan bare sende (region fr-par). |
| `FAKE_EMAIL_LOG_LINKS` | `false` | `true` logger lenkene i e-post fra `fake`, så Sign-in Links kan åpnes lokalt. Bare lokalt: lenkene inneholder tokens. |
| `EMAIL_ALLOWLIST` | | Kommaseparerte adresser. Er den satt, sendes e-post bare til disse innboksene (`+`-varianter og store/små bokstaver regnes som samme innboks). Andre blir ikke sendt, logges uten adresse, og svaret er det samme. Bare på test-API-et. |
| `EMAIL_ALLOWLIST_REQUIRED` | | `true` gjør at API-et ikke starter uten `EMAIL_ALLOWLIST`. Satt på test-API-et. |
| `API_BASE_URL` | `https://api.firstplayer.fun` | Innloggingslenkene peker hit. `dev.env` setter `http://localhost:3000` lokalt. |
| `AUTH_SECRET` | | Signerer sesjonscookies, minst 32 tegn. Kreves på https; lokalt (http) brukes en dev-verdi. |

## Innlogging

Better Auth med magic-link-pluginen (`src/auth.ts`), under `/api/auth`:

- `POST /api/auth/sign-in/magic-link` med `{ email, callbackURL }` sender en
  innloggingslenke. Svaret er alltid det samme. `callbackURL` må være på et
  av `ALLOWED_ORIGINS`.
- `GET /api/auth/magic-link/verify?token=…` (lenken i e-posten) lager
  brukeren om den ikke finnes, setter sesjonscookien og sender videre til
  `callbackURL`. Ved feil: `callbackURL?error=INVALID_TOKEN`.
- `GET /api/auth/get-session` gir innlogget bruker, eller `null`.
- `POST /api/auth/sign-out` logger ut.

Lenken virker én gang og i 15 minutter, og en ny lenke gjør de gamle
ugyldige. Bare en hash av tokenet lagres. Sesjonen varer ett år og
forlenges (maks én gang i døgnet) mens brukeren er aktiv. Cookien er
`HttpOnly`, `Secure`, `SameSite=Lax` og host-only på `api.firstplayer.fun`.
Nettsiden og API-et er same-site, så cookien sendes likevel med
`credentials: "include"`, men aldri til andre subdomener.

Bare de fire rutene over slippes gjennom til Better Auth. Alt annet under
`/api/auth` gir 404.

Tabellene (`user`, `session`, `account`, `verification`) lages/oppdateres
ved oppstart. `user` har også `name` (alltid tom, uansett hva klienten sender), `image` (alltid null),
`emailVerified` og `updatedAt`, fordi Better Auth krever dem. Vi lagrer ikke
IP-adresse eller user agent på sesjonen.

## Favorites

`src/favorites.ts`. Tabellen `favorite` har `user_id`, `rule_id` og
`created_at`, unik per (user, rule), og slettes med brukeren
(`ON DELETE CASCADE`). Rule-id-er er UUID-er fra `rules.json`; API-et
sjekker bare formatet. Favorite Count telles alltid fra radene, ingen egen
teller.

- `GET /favorites` gir `{ ruleIds }` for innlogget bruker.
- `PUT /favorites/:ruleId` og `DELETE /favorites/:ruleId` er idempotente og
  svarer `{ ruleId, favorite, favoriteCount }`.
- `GET /favorite-counts?ruleIds=a,b` (maks 100) gir `{ counts }`. Offentlig,
  `Cache-Control: public, max-age=30`.

Uten sesjon gir de tre første `401 { error: "unauthorized" }`.

## Slette bruker

`src/me.ts`. `DELETE /me` sletter innlogget bruker med en gang: sesjoner,
ubrukte Sign-in Links, Favorites og selve brukeren, i én transaksjon. Svarer
`{ deleted: true }` og tømmer sesjonscookien, også om utloggingen etterpå
feiler (da logges en advarsel). Uten sesjon `401`. Origin må stå i
`ALLOWED_ORIGINS`, ellers `403`, siden slettingen ikke kan angres. Logger man
inn igjen med samme e-post, blir det en ny, tom bruker.

## E-post

`src/email.ts` skjuler leverandøren bak `Mailer.send()`. Scaleway brukes via
HTTP-API-et. Mottakeradressen logges aldri, heller ikke i feilmeldinger.

Testmail fra serveren:
```sh
docker compose exec api node src/send-test-email.ts deg@example.com
```

## Personvern i logger

Requestloggen har bare metode, sti, status og tid. Aldri IP, headere eller
query string (innloggingslenker vil ha token og e-post i query). IP brukes
bare som nøkkel for rate limit, i minnet.

Klient-IP leses fra siste verdi i `X-Forwarded-For`, som Caddy setter.
API-et må derfor bare være nåbart via Caddy (ingen publisert port).

## Docker

GitHub Actions (`.github/workflows/build.yml`) tester og bygger imaget på
hver push, og publiserer det til `ghcr.io/kvalle/firstplayer.fun-api` med
taggene `sha-<kort hash>` og branch-navnet (`main`, `feature-…`). Pakken er
offentlig, så serveren henter uten token. Ingen hemmeligheter i imaget:
de settes som miljøvariabler på serveren.

Lokalt:
```sh
docker build -t firstplayer-api .
docker run --rm -p 3000:3000 --read-only --tmpfs /tmp --cap-drop ALL \
  --security-opt no-new-privileges:true -v firstplayer-api-data:/data firstplayer-api
```
