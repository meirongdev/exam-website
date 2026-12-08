/**
 * Appended to every system prompt so the model answers with one JSON object. It is code rather
 * than a file: the production image has no `src/` to read from at runtime.
 */
export const JSON_OUTPUT_INSTRUCTION = `Reply with a single JSON object that matches the JSON Schema below, and nothing else: no explanation, no Markdown code fence. Use null for any nullable field that does not apply. Do not add properties that are not in the schema.

JSON Schema:

{{schema}}`;
