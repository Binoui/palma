# Palma

An open, multi-sign-language pose dictionary. Look up a word and watch an ink-drawn avatar sign it at adjustable speed and angle, with regional variants side by side.

Contributors record signs in their own browser. MediaPipe Holistic extracts body, hand, and face landmarks locally; **raw video never leaves the device** — only compact pose JSON is published, under an open license. Deaf and fluent signers review clips through a three-way vote.

## Packages

- `packages/core` — domain types, vote state machine, pose cleaning, canvas avatar renderer
- `packages/server` — Node 22 HTTP + `node:sqlite` REST API, seed data, open JSON/NDJSON exports
- `packages/web` — mobile-first Vite web app (dictionary, Rapid Record, review queue, open data)

## Getting started

Requires Node 22.5+.

```bash
npm install
curl -L --create-dirs -o packages/web/public/models/holistic_landmarker.task \
  https://storage.googleapis.com/mediapipe-models/holistic_landmarker/holistic_landmarker/float16/latest/holistic_landmarker.task
npm run build
npm test
npm run seed
node packages/server/dist/index.js
```

## Data and licensing

Code is MIT-licensed (see [LICENSE](LICENSE)). Pose data keeps its own license per clip:

- Lingua Libre (LSF) — CC0
- [PopSign ASL v1.0](https://signdata.cc.gatech.edu/) (Georgia Tech & DPAN) — CC-BY-4.0
- Community contributions — CC0, CC-BY, or CC-BY-SA as chosen by the contributor

Public exports exclude withdrawn clips and private consent records.

See [DESIGN.md](DESIGN.md) and [PRODUCT.md](PRODUCT.md) for design and product details.
