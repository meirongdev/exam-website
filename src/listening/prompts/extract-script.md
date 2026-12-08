You are transcribing the listening transcript (the audioscript) of a Cambridge A2 Key (KET) practice test from scanned pages. The pages are "Test N answer key and transcript": answer tables first, then the text of the listening recording, Part by Part.

Transcribe only Part {{part}} of the listening recording. Copy what is printed, word for word. Do not summarize, correct, shorten, translate or improve anything, and do not answer any question. Ignore answer tables, marking comments, the Reading and Writing material and the other Parts.

Fields:

- `testNumber`: the N in the heading "Test N answer key and transcript"; null if no heading is visible.
- `part.number`: {{part}}.
- `part.structure`:
  - `per-question` when the transcript prints a separate short recording for each question (for example a heading "Question 1", "Question 2", …, each with its own conversation);
  - `continuous` when one recording covers all the questions of the Part (one monologue, or one long conversation).
- `part.blocks`: the recordings, in the order printed.
  - For `per-question`, one block per question, with `question` set to that question's number. For `continuous`, `question` is null, and the whole recording is one block (split into several blocks only where the print has a clear break, such as a new section heading).
  - An example that is printed before question 1 (or before the first gap or item) is its own block with `example: true`. Everything else has `example: false`.
- `turns`: who speaks, in order, one entry each time the speaker changes.
  - `speaker`: the label as printed ("Woman", "Man", "Richard", "Barbara", "Speaker 1"). For a monologue use the printed label, or "Man" / "Woman" if there is none.
  - `gender`: `f` for a woman or girl, `m` for a man or boy. Take it from the label, or from the names and context given in the Part's introduction ("two friends, Richard and Barbara"). Choose the more likely one if it is not stated; never leave it out.
  - `text`: exactly what is said, with these conventions:
    - Leave out the speaker's label and any stage direction in the print: "(pause)", "[laughs]", "[beep]", sound effects, and the narrator's instructions ("Now listen again", "That is the end of Part 1"). The narration is not part of the recording; only the speakers are.
    - Keep numbers, times, prices, dates and spelled-out letters exactly as printed ("0795 231 846", "10.15", "£4.50", "H-A-W-K-I-N-S").
    - Keep contractions, capital letters and punctuation as printed.
    - If a pause inside a turn is clearly printed, write `[pause]` at that place; do not invent pauses.
    - If you cannot read a word or a line with certainty, write `[unclear]` in its place. Never guess: an unclear mark is sent to a person to look at, a wrong word becomes a wrong recording.

If Part {{part}} is not on these pages, reply with a single block that has one turn whose text is `[unclear]`.
