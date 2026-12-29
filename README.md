# Job offer triage: AI-assisted pipeline for job alert e-mails

A Node.js/TypeScript command-line application that turns a flood of job-alert e-mails into a short, reasoned shortlist on your phone. It reads alert e-mails, filters offers by role profiles, fetches the full offer text, scores each offer against a candidate profile and CV with an LLM (OpenAI, structured output), enforces hard rules in code, stores everything in Google Sheets and sends push notifications.

One invocation performs one complete run and exits, so it is meant to be started on a schedule: by Windows Task Scheduler or cron on a laptop, or as a scheduled container (Google Cloud Run Job with Cloud Scheduler, or Railway; a `Dockerfile` is included and the schedule itself is set on the platform).

A separate read-only **MCP server** lets an AI client (e.g. Claude) query the collected offers and ratings.

> **Sample data.** This repository is a public snapshot of a tool I built for my own job search. It ships with a **fictional candidate** (profile, CV, location, salary threshold) and placeholder IDs, while the scoring method is the same. Code comments, CLI command names, sheet tab names and column names are in Polish, the working language of the project. Some comments refer to internal design documents and IDs (`docs/migracja/`, `W-xx` requirements, `DJ-xx` decisions) that are not part of this repository.

## What it does

1. **Collects** unread job-alert e-mails over IMAP (Pracuj.pl and LinkedIn alerts), routed by sender; other e-mails are left untouched. For testing, the same run can read saved `.eml` files instead of the mailbox.
2. **Parses** offers from the alert HTML with CSS selectors and normalizes them (title, company, location, clean URL, dedup key). An e-mail whose structure does not add up (e.g. 5 titles but 4 URLs) is skipped and reported instead of producing misaligned rows.
3. **Pre-filters** titles with keyword profiles and noise rules, so only relevant offers reach the (paid) AI step. Selected titles can be admitted without a profile match, and offers from excluded companies are recorded but never fetched or scored.
4. **Deduplicates** against the spreadsheet and appends new offers; the e-mail is marked as read only after the rows are saved.
5. **Scores Pracuj.pl offers with an LLM:**
   - fetches the full offer page through Jina Reader, optionally falling back to a direct fetch (`FETCH_MODE=jina-then-direct`), with detection of blocked, incomplete and expired pages. HTTP errors are never treated as offer text: when the reader is rate-limited or rejects the key, fetching stops and the remaining offers wait for a later run;
   - builds a clean description and asks the model to follow a 3-step method (role profiles, CV evidence per requirement, mandate signals), answering through a strict JSON schema (function calling).
6. **Applies hard rules in code**: the model only reports facts (e.g. number of unmet hard requirements, on-site location, "advanced Python required"), the code decides the ceiling for the recommendation. The raw model answer and the applied rule are kept for audit.
7. **Records LinkedIn offers without AI scoring.** LinkedIn alert e-mails do not contain the offer description and this version does not download LinkedIn pages, so LinkedIn offers that pass the filter are saved with a "not evaluated, review manually" status and a link.
8. **Writes 25 result columns** to Google Sheets, keeps a company cache and a backlog queue for offers not evaluated in this run.
9. **Notifies** via ntfy: ratings (split into parts that the phone can actually display), problems of the run, a daily heartbeat, and a failure push with the stage where the run stopped. Pushes that could not be sent are kept in a queue sheet and retried in the next runs.
10. **Logs every run** in a run-log sheet with counters, and uses it as a lock against two concurrent runs.

## Architecture

```mermaid
flowchart LR
  A[IMAP mailbox or .eml files<br/>job alerts] --> B[Routing by sender]
  B --> C[HTML parsing<br/>Pracuj.pl / LinkedIn]
  C --> D[Keyword filter<br/>role profiles + noise rules]
  D --> E[Dedup + append<br/>Google Sheets]
  E --> F[Classification<br/>copy recent rating / evaluate / over limit]
  Q[Backlog queue] --> F
  F --> G[Fetch offer text<br/>Jina Reader]
  G --> H[LLM scoring<br/>OpenAI, strict JSON schema]
  H --> I[Rules in code<br/>ceiling, location, Python]
  I --> J[Results + company cache<br/>Google Sheets]
  E --> LI[LinkedIn offers<br/>saved for manual review]
  J --> K[Push notifications<br/>ntfy]
  J --> L[Run log + lock<br/>Google Sheets]
```

## Key design decisions

- **The LLM proposes, the code decides.** The model fills a strict schema (unmet hard requirements, location mode, "advanced Python required", company facts). `src/eval/rules.ts` enforces the thresholds: 2 unmet hard requirements cap the recommendation at "watch", 3+ force "skip", a full-time on-site role in another city forces "skip", a required professional-level Python forces "skip", and so does a required language other than Polish or English at B2 or above. The code never raises a rating. Columns `rekomendacja_ai` (raw model answer), `regula_kodu` (applied rule) and `wersja_promptu` (methodology + CV version) make every decision auditable.
- **Cost and stability of the LLM call.** The system prompt and tool schema form a stable prefix, so prompt caching works across offers (cached tokens are shown in the token-usage column). Company facts are cached in a separate sheet and passed to the model as known, so it does not re-guess them. Repeated offers (same company and title) reuse the last rating within 30 days, and duplicates within one run are evaluated once. A per-run limit (`LIMIT_AI`) and a soft time limit (`LIMIT_CZASU_MIN`) cap the cost of a single run.
- **Safe, idempotent runs.** Dedup key per offer, e-mails marked as read only after saving, a backlog queue for offers that hit the per-run limit or the time limit, a lock row in the run log, a `--dry-run` mode that writes and sends nothing (and calls the LLM only with `--z-ai`), and a failure push with the stage where the run stopped.
- **Measured, not assumed.** Notification limits were found by testing on a real iPhone: messages around 3.7 KB (or 2.7 KB with high priority) reach the app but show no notification, so ratings are split into parts of at most 2,800 bytes with normal priority, "apply" offers always come first with full reasoning, and the run date and time are in the first line.
- **One codebase, three runtimes.** Laptop (`TRYB=laptop`), Google Cloud Run Job (`TRYB=gcp`) and Railway (`TRYB=railway`), configuration from environment variables validated with `zod`. On Google Cloud the job uses its attached service account (Application Default Credentials), so there is no key to store; `TRYB=gcp` refuses to start if a key is configured. Elsewhere the service-account key is passed as a file (`GOOGLE_SA_FILE`) or a base64 variable (`GOOGLE_SA_JSON_BASE64`).
- **Read-only MCP server with minimal exposure.** It requests a read-only Sheets scope, returns a fixed list of fields, hides the private notes column unless `MCP_NOTATKI=tak`, returns error codes instead of raw errors, and tells the client to treat sheet content as untrusted data.

## Tests

185 tests with Vitest (184 run by default; 1 is skipped unless a master `.docx` CV is present on disk), all on synthetic data and in-memory doubles (spreadsheet, reader service, OpenAI, ntfy), no external network calls:

- `test/unit/przebieg.test.ts`: the whole run end to end: alert e-mails, filter, dedup, fetch, LLM scoring, rules, results, push, run log; second run deduplicates; dry run writes nothing.
- `test/unit/ocena.test.ts`: description building, company cache, request shape, response parsing and every code rule.
- `test/unit/pushe.test.ts`: notification format, splitting within the byte limit, problems report, daily heartbeat.
- `test/unit/pracuj_pobranie.test.ts`, `pracuj_metadane.test.ts`: page fetching, HTTP errors, retry times, incomplete pages.
- `test/unit/pushe_zalegle.test.ts`: queue of unsent notifications.
- `test/unit/mcp.test.ts`, `mcp_stdio.test.ts`: MCP queries, field allow-list, and a real stdio handshake with an MCP client.
- `test/unit/filtr.test.ts`: profiles, title admissions, noise rules, excluded companies.
- `test/unit/gcp_auth.test.ts`, `model_config.test.ts`: credential modes and model settings.
- `test/unit/kolejka.test.ts`, `powtorki.test.ts`, `arkusz.test.ts`, `cv.test.ts`: backlog queue, duplicate handling, sheet contract, CV conversion from `.docx`.

```bash
cd app
npm ci
npm test
```

## Tech stack

Node.js 24, TypeScript, Vitest, `imapflow` + `mailparser` (IMAP), `cheerio` (HTML), Google Sheets API (service account), OpenAI Responses API (function calling, strict schema), Jina Reader (page text), ntfy (push), MCP TypeScript SDK, `zod` (config), Docker, GitHub Actions (tests, build, image build).

## Project structure

```
app/
  src/
    cli.ts              commands: sprawdz (diagnostics), run, odswiez-cv (CV for the model from .docx)
    pipeline.ts         one run, step by step
    mail/               IMAP, MIME parsing, routing by sender
    sources/            alert parsers (Pracuj.pl, LinkedIn)
    filter/             keyword profiles, title admissions and noise rules
    eval/               classification, backlog, fetch, description, prompt, OpenAI call, rules, excluded companies, LinkedIn entry without AI
    mcp/                read-only MCP server (stdio)
    sheets/             Google Sheets client, offers sheet contract, dates
    notify/             ratings push, problems push, heartbeat, ntfy, queue of unsent pushes
    cv/                 .docx -> markdown CV for the model, with quality checks
    runlog.ts           run log and lock
  dane/cv.md            sample CV (fictional candidate)
  test/unit/            tests on synthetic data
  Dockerfile, railway.json
```

## Running it

You need: an IMAP mailbox that receives the job alerts, a Google Sheet shared with a service account, an OpenAI API key, and an ntfy topic. The sheet needs two tabs with header rows: `Oferty` (offers and results) and `Firmy` (company cache); the column names are defined in `src/sheets/oferty.ts` and `src/eval/companies.ts`. `sprawdz` reports missing columns and creates the run-log tab `Przebiegi` if it does not exist; the queue tab `Pushe_zalegle` is created when a push first has to wait.

```bash
cd app
npm ci
cp .env.example .env      # fill in: IMAP, Google service account, sheet ID, OpenAI key, ntfy topic
npm run build
node dist/cli.js sprawdz                                  # diagnostics: config, sheet, headers, IMAP, OpenAI, test push
node dist/cli.js run --eml <folder with .eml> --dry-run   # preview on saved e-mails, writes nothing
node dist/cli.js run                                      # real run on unread alerts
```

To score offers for a different candidate, replace `app/dane/cv.md` (or generate it from a `.docx` CV with `odswiez-cv`) and adjust the profiles, location and salary threshold in `src/eval/prompt.ts`, `src/filter/profiles.ts`, `src/filter/keywords.ts` and `src/eval/rules.ts`, and the sample company list in `src/eval/excluded_companies.ts`.

### Google Cloud Run Job

Build the image from `app/`, attach a service account that has access to the sheet, set `TRYB=gcp` and `GOOGLE_AUTH_MODE=adc`, and keep the IMAP password, OpenAI key and ntfy topic address in Secret Manager. Do not set `GOOGLE_SA_FILE` or `GOOGLE_SA_JSON_BASE64`.

### MCP server

After `npm run build`, register the server in your MCP client:

```json
{
  "mcpServers": {
    "job-offers": {
      "command": "node",
      "args": ["/absolute/path/to/app/dist/mcp/cli.js"],
      "env": {
        "SHEET_ID": "your-sheet-id",
        "GOOGLE_SA_FILE": "/absolute/path/to/service-account.json"
      }
    }
  }
}
```

Tools: `list_offers` (filter by recommendation, paging), `get_offer_details` (stored reasoning for one offer) and `get_recent_runs` (run statuses and counters). None of them calls the scoring model or writes to the sheet. Data returned by the tools is sent to the AI client you connect, so use a separate service account with Viewer access to this one sheet.

## Known limitations

- `npm audit` reports `domutils` advisories (denial of service on extremely nested HTML), pulled in by `cheerio` 1.2.0. No compatible fix was available in December 2026: forcing the patched major version breaks the parsers. Patched `css-what` and `parse5` are pinned through `overrides`.
- LinkedIn offers are not scored, because the app does not download LinkedIn pages.
- The parsers depend on the current HTML of the alert e-mails and need an update when the sender changes the template.

## How it was built

Designed and operated by Jakub Skowroński; implemented through AI-assisted development (Claude Code), with requirements, decisions, acceptance tests and staged rollouts defined and reviewed by me.

The system started as an n8n workflow and was later rebuilt as this application. The rewrite was checked with "golden" tests that ran the old n8n node code and the new TypeScript code on the same inputs (including real e-mails) and compared the outputs. Those tests contain personal data and are not part of this repository; the tests here use synthetic data.

## License

MIT, see [LICENSE](LICENSE).
