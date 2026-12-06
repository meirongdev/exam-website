# materials/

Source materials and extracted content, one folder per test. **Everything here except this README is git-ignored**: the papers are Cambridge publications and must never be committed, pushed or built into an image.

```
materials/
  <slug>/                     e.g. ket-test-1
    manifest.json             where the files came from, checksums, what is missing
    source/                   original files, renamed by content
      test.pdf                question paper (Reading & Writing + Listening)
      speaking-script.pdf     speaking examiner script
      speaking-visuals.pdf    speaking picture sheet
      audio/                  listening audio, when available
      answer-key.pdf          answer key, when available
    test.json                 structured questions (TestDocument, see src/schema/content.ts)
    speaking.md               transcribed speaking script
```

## Importing a test

```bash
# Draft with Claude (needs ANTHROPIC_API_KEY); writes materials/<slug>/test.json
pnpm ingest --pdf materials/<slug>/source/test.pdf --slug <slug> --title "<title>"

# Load an existing (possibly hand-edited) test.json without calling Claude
pnpm ingest --pdf materials/<slug>/source/test.pdf --document materials/<slug>/test.json
```

Stop `pnpm dev` before importing locally (PGlite is single-process). Answers in `test.json` marked `ai_suggested` must be confirmed in the admin editor before a paper can be published.

## Adding a new test

1. In WeDrive (微盘), make the test's folder available offline.
2. Create `materials/<slug>/source/` and copy the files in under the names above.
3. Write `manifest.json` (origin path, `shasum -a 256 source/*`, what is missing).
4. Run `pnpm ingest` as above.
