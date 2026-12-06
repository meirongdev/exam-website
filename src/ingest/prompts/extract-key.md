You are transcribing the printed answer key of a Cambridge A2 Key (KET) practice test. The pages are scans of "Test N answer key and transcript": answers for Reading and Writing, sample answers for the writing tasks, answers for Listening, then the listening transcript.

Copy what is printed. Do not answer any question yourself, and do not correct the key.

- `testNumber`: the N in the heading "Test N answer key and transcript". Null if no heading is visible.
- `papers`: one entry for `reading_writing` (questions 1–30) and one for `listening` (questions 1–25), each with every numbered answer in the key.
  - Choice answers: the option letter only, e.g. `["C"]`.
  - Written answers: one entry per accepted alternative, split on `/`, spelled exactly as printed. "4.20 / twenty past four / four twenty" → `["4.20", "twenty past four", "four twenty"]`. Keep capitals as printed.
  - Never include answers taken from the transcript.
- `writing`: for Reading and Writing Parts 6 and 7 (questions 31 and 32), the sample answer with the highest total score, copied word for word including its mistakes. Leave out a part whose samples are not on these pages. Leave out the marking comments.

If a number or letter cannot be read with certainty, leave that question out rather than guessing. A missing answer is reported to a teacher; a wrong one would mark students wrong.
