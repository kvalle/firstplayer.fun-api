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

## Konfigurasjon

| Variabel | Standard | |
| --- | --- | --- |
| `PORT` | `3000` | |
| `DATABASE_PATH` | `./data/api.sqlite` (`/data/api.sqlite` i Docker) | Mappa lages ved oppstart. |
| `ALLOWED_ORIGINS` | `https://firstplayer.fun,https://test.firstplayer.fun` | CORS, kommaseparert. Legg til `http://localhost:5173` lokalt. |
| `RATE_LIMIT_PER_MINUTE` | `120` | Per IP, i minnet (ADR 0002). |
| `EMAIL_PROVIDER` | `fake` | `fake` (holder e-post i minnet, logger bare emnet) eller `scaleway`. |
| `EMAIL_FROM` | | Kreves for `scaleway`. `no-reply@firstplayer.fun` i prod. |
| `SCALEWAY_SECRET_KEY`, `SCALEWAY_PROJECT_ID` | | Kreves for `scaleway`. Nøkkelen kan bare sende (region fr-par). |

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
