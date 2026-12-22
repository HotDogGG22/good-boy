# Good Boy 🐶

A personal English vocabulary trainer, built as an iPhone web app (PWA).

- Spaced repetition: each word comes back just before you'd forget it
- Seven practice modes: flashcards, multiple choice, type the word, listen and spell, fill in the blank, write your own sentence, Chinese → English
- Curated decks: daily life, academic, speaking, finance, politics, and *Scythe* themes
- Works offline; progress is stored on the phone, with an optional cloud backup
- Friends: add each other by code, a weekly leaderboard, race challenges, and sending each other words
- Claude coaching (owner only): sentences you write are checked automatically, and words you add become full cards

## Install on iPhone

Open the site in Safari → Share → **Add to Home Screen**.

## How the cloud part works

Accounts, backups and friends use [Supabase](https://supabase.com) (Postgres + auth). The browser only has the
public key in `js/config.js`; row-level security (`supabase/schema.sql`) decides what each signed-in person can
read or write. Friends see a name, emoji, streak and daily study counts, never anyone's words or sentences.

`tools/coach.js` runs on the owner's PC with the secret key from `.env` (never committed). It sets up the project,
waits for new sentences and word requests, saves Claude's feedback, and adds personal cards.

```sh
node tools/coach.js setup                     # schema, auth settings, keys (needs SUPABASE_ACCESS_TOKEN in .env)
node tools/coach.js sql supabase/test-rls.sql # privacy-rule tests, rolled back afterwards
node tools/coach.js coach                     # mark the owner's account as coached
node tools/coach.js wait                      # exits with JSON lines when something is waiting
node tools/coach.js reply feedback.json       # [{ "type": "sentence" | "word", "id": 1, "text": "..." }]
node tools/coach.js add-word cards.json       # cards just for the owner (same format as data/*.json)
```

## Development

```sh
npm run build:words   # merge data/*.json into words.json
npm test              # scheduling, session, sync and friends logic tests
```

Words for everyone live in `data/*.json` (one file per deck). Entries with `"priority": 1` are introduced first.
Bump `VERSION` in `sw.js` on every release so installed apps pick up new code.
