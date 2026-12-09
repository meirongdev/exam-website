import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AttemptState } from "@/attempts/service";

vi.mock("./actions", () => ({
  saveResponseAction: vi.fn(),
  checkItemsAction: vi.fn(),
  submitAttemptAction: vi.fn(),
}));

import { Player } from "./Player";

const T0 = Date.parse("2026-12-09T10:00:00Z");

function makeState(overrides: Partial<AttemptState> = {}): AttemptState {
  return {
    id: 42,
    mode: "exam",
    startedAt: new Date(T0),
    deadlineAt: new Date(T0 + 60 * 60_000),
    submitted: false,
    isRetry: false,
    responses: {
      1: { value: "B", flagged: true, checked: null },
    },
    paper: {
      id: 1,
      kind: "reading_writing",
      durationMin: 60,
      title: "Sample KET",
      parts: [
        {
          id: 10,
          number: 1,
          instructions: "Read and choose.",
          context: null,
          stimulus: { kind: "text", title: "Fruit", body: "Fresh **fruit** every day." },
          example: null,
          audioAsset: null,
          audioPlays: 1,
          items: [
            {
              id: 1,
              number: 1,
              points: 1,
              prompt: {
                type: "mcq",
                stem: "Which fruit?",
                image: null,
                imageText: null,
                options: [
                  { key: "A", text: "apple" },
                  { key: "B", text: "banana" },
                ],
              },
            },
          ],
        },
        {
          id: 11,
          number: 2,
          instructions: "Complete the gaps.",
          context: null,
          stimulus: { kind: "text", title: null, body: "I {{2}} to {{3}}." },
          example: null,
          audioAsset: null,
          audioPlays: 1,
          items: [
            {
              id: 2,
              number: 2,
              points: 1,
              prompt: {
                type: "cloze_select",
                options: [
                  { key: "A", text: "went" },
                  { key: "B", text: "go" },
                ],
              },
            },
            { id: 3, number: 3, points: 1, prompt: { type: "cloze_text" } },
          ],
        },
      ],
    },
    ...overrides,
  };
}

describe("Player", () => {
  it("renders exam header, timer, split reading pane, question item, and navigator", () => {
    const html = renderToStaticMarkup(createElement(Player, { state: makeState(), serverNow: T0 }));
    expect(html).toContain("data-player");
    expect(html).toContain('role="timer"');
    expect(html).toContain("60:00");
    expect(html).toContain('aria-label="阅读材料"');
    expect(html).toContain('aria-label="题目"');
    expect(html).toContain('role="separator"');
    expect(html).toContain('name="attempt-42-item-1"');
    expect(html).toContain("<strong>fruit</strong>");
    expect(html).toContain('data-answered="true"');
    expect(html).toContain('data-flagged="true"');
  });

  it("renders inline cloze gaps inside Passage without losing controls", () => {
    const base = makeState();
    const inlineOnly = makeState({
      mode: "practice",
      deadlineAt: null,
      paper: { ...base.paper, parts: [base.paper.parts[1]] },
    });
    const html = renderToStaticMarkup(createElement(Player, { state: inlineOnly, serverNow: T0 }));
    expect(html).not.toContain('role="timer"');
    expect(html).toContain('aria-label="第 2 题"');
    expect(html).toContain('aria-label="第 3 题"');
    expect(html).toContain("检查本部分答案");
  });
});
