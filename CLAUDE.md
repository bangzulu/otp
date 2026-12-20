# otp: OpenTripPlanner för Stockholm/SL

- Självhostad OpenTripPlanner för SL-trafik, som test.
- Hosting: Fly, så billigt som möjligt (app `sl-otp`, `deploy/fly/fly.toml`, skalar till noll). Grafen byggs varje natt i GitHub Actions (`build-graph.yml`, efter navets datarelease).
- Bygg inte grafen i containern `dev`: det kräver ungefär 4–8 GB minne och containern har 3 GB.
- Webbgränssnittet ska se ut och fungera som SL:s resesök och använda den egna typeahead-tjänsten (via navet) för platsuppslag.
- Rangordning: färre byten väger tungt, särskilt mellan buss och andra trafikslag, men restiden ska fortfarande vägas in. Ge en varierad blandning av alternativ, ungefär som Google Maps.
- Secrets: FLY, CARTO, CARTO_KEY, VAPID (privat nyckel för aviseringar i resesöket), valfria SMTP (smtps://användare:lösenord@värd:465) och MAIL_FROM för aviseringar via e-post.
