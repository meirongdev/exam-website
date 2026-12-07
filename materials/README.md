# materials/

Local working folder for source materials and extracted content, one folder per test. The papers are Cambridge publications, so **nothing here is tracked in git except this README** (`.gitignore` and the pre-commit hook enforce it). The real data lives in the homelab services (database and Garage, see `deploy/README.md`); what you have here is a local working copy for importing and re-extracting. Never build any of this into an image.

```
materials/
  <slug>/                     e.g. ket-test-1
    manifest.json             where the files came from, checksums, what is missing
    source/                   original files, renamed by content
      test.pdf                question paper (Reading & Writing + Listening)
      speaking-script.pdf     speaking examiner script
      speaking-visuals.pdf    speaking picture sheet
      audio/                  listening audio, when available
      key.pdf                 answer key and listening transcript, when available
    test.json                 structured questions (TestDocument, see src/schema/content.ts)
    key.json                  transcribed answer key (written by pnpm apply-key --key)
    speaking.md               transcribed speaking script
```

## Importing a test

```bash
# Draft with the self-hosted vision model (export LLM_BASE_URL and LLM_MODEL, optionally LLM_API_KEY);
# writes materials/<slug>/test.json
pnpm ingest --pdf materials/<slug>/source/test.pdf --slug <slug> --title "<title>"

# Load an existing (possibly hand-edited) test.json without calling the model
pnpm ingest --pdf materials/<slug>/source/test.pdf --document materials/<slug>/test.json

# Fill answers from the printed answer key, then copy them into a test that is already imported
pnpm apply-key --document materials/<slug>/test.json --key materials/<slug>/source/key.pdf
pnpm sync-keys --write --publish
```

Stop `pnpm dev` before importing locally (PGlite is single-process). Answers in `test.json` marked `ai_suggested` must be confirmed in the admin editor before a paper can be published.

## Adding a new test

1. In WeDrive (微盘), make the test's folder available offline.
2. Create `materials/<slug>/source/` and copy the files in under the names above.
3. Write `manifest.json` (origin path, `shasum -a 256 source/*`, what is missing).
4. Run `pnpm ingest` as above.
