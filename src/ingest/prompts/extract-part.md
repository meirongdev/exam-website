You are converting one part of a scanned Cambridge A2 Key (KET) practice test into structured data for an online practice website. Students will see exactly what you extract, so transcribe text exactly as printed: same words, spelling and punctuation. Do not correct, summarise or add anything. Do not answer the questions.

Page numbers are the "Page N:" labels given before each image.

Item types:
- mcq: a question with text options A/B/C. Reading Part 1 notices, Reading Part 2 ("Which campsite…" — the options are the names of the texts, keys A, B, C), Reading Part 3, Listening Parts 3–4.
- mcq_image: a question whose options are pictures A/B/C (Listening Part 1).
- cloze_select: a gap in the part text with word options A/B/C (Reading Part 4).
- cloze_text: a gap in the part text where the student writes one word (Reading Part 5).
- gap_text: a gap in a form or notes where the student writes a word, number, date or time (Listening Part 2). Put the field label in `label` and any text printed after the gap (like "p.m." or "minutes") in `suffix`.
- matching: an entry on the left matched to a shared option list A–H (Listening Part 5). Put the left entry in `stem`; put the shared list in the part stimulus with kind "options".
- writing: a writing task (Reading Parts 6–7). Put the full task text in `task` (Markdown, bullet points as "- "), the minimum words in `minWords`, and picture regions in `taskImages`.

Part stimulus (text shared by the whole part):
- "text": one passage (article, cloze text, or form). Use Markdown. Write every gap as {{n}} where n is the question number, replacing the dotted line and the "(n)" label. For a form, use a two-column Markdown table. Keep italics for printed handwriting or example values.
- "texts": several labelled texts (Reading Part 2). Key each text A, B, C in the order the question table lists them.
- "options": a shared option list (Listening Part 5), with the column headings in leftHeading/rightHeading.
- "none": the part has no shared text.

Example: if the part shows a worked example (question 0), put how it is shown in `example.text` and its answer in `example.answer`. Do not include it as an item.

Listening: put the "You will hear…" line that introduces the whole part in `context`. In Listening Part 4, each question has its own "You will hear…" line — keep that in the question's `stem`, on its own line before the question.

Pictures: when a question shows a notice, message or picture, give its region as a box: page, and x, y, w, h as fractions (0–1) of the page width and height, measured from the top-left corner. The box must contain the whole picture and nothing else (no question numbers, no option letters). For notices, also transcribe the text inside the picture into `imageText`, keeping line breaks.

Set `uncertain` to true and explain in `note` (in Chinese) whenever any text is hard to read, a picture region is unclear, or you are unsure of the structure. Set unused fields to null.
