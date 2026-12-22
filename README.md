# Good Boy 🐶

A personal English vocabulary trainer, built as an iPhone web app (PWA).

- Spaced repetition: each word comes back just before you'd forget it
- Seven practice modes: flashcards, multiple choice, type the word, listen and spell, fill in the blank, write your own sentence, Chinese → English
- Curated decks: daily life, academic, speaking, finance, politics, and *Scythe* themes
- Works offline; progress is stored on the phone

## Install on iPhone

Open the site in Safari → Share → **Add to Home Screen**.

## Development

```sh
npm run build:words   # merge data/*.json into words.json
npm test              # scheduling and session logic tests
```

Words live in `data/*.json` (one file per deck). Entries with `"priority": 1` are introduced first.
Bump `VERSION` in `sw.js` on every release so installed apps pick up new code.
