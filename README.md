# Novellia Health – FHIR API

Work in progress. Design and decisions are in [docs/PLAN.md](docs/PLAN.md).

## Run

Requires Node 22.5 or newer.

```bash
npm install
npm start        # http://localhost:3000/health
npm test
```

Or with Docker:

```bash
docker build -t novellia-api .
docker run --rm -p 3000:3000 novellia-api
```

If port 3000 is already in use (for example by `npm start` in another terminal),
pick another one. Locally: `PORT=3001 npm start`. With Docker, change the first
number, which is the port on your machine: `docker run --rm -p 3001:3000 novellia-api`.

| Env var | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | |
| `DATA_FILE` | `backend-takehome-fhir-resources.txt` | JSONL file to load |
| `DB_PATH` | `data/novellia.db` | SQLite file (`:memory:` for a throwaway database) |
