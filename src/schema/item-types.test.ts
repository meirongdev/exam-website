import { describe, expect, it } from "vitest";
import { ANSWER_KIND_FOR_TYPE, ITEM_TYPES, type Stimulus } from "./content";
import {
  formatItemStem,
  formatOptionValue,
  isInlineItemType,
  isManualItemType,
  ITEM_TYPE_REGISTRY,
  itemOptionKeys,
} from "./item-types";

describe("ITEM_TYPE_REGISTRY", () => {
  it("covers every ItemType and agrees with ANSWER_KIND_FOR_TYPE", () => {
    expect(Object.keys(ITEM_TYPE_REGISTRY).sort()).toEqual([...ITEM_TYPES].sort());
    for (const type of ITEM_TYPES) {
      expect(ITEM_TYPE_REGISTRY[type].answerKind).toBe(ANSWER_KIND_FOR_TYPE[type]);
      expect(ITEM_TYPE_REGISTRY[type].label.length).toBeGreaterThan(0);
    }
  });

  it("classifies inline and manual types consistently", () => {
    expect(ITEM_TYPES.filter(isInlineItemType)).toEqual(["cloze_select", "cloze_text", "gap_text"]);
    expect(ITEM_TYPES.filter(isManualItemType)).toEqual(["writing"]);
  });

  it("extracts option keys and formats choice values for mcq, cloze_select, mcq_image, and matching", () => {
    const none: Stimulus = { kind: "none" };
    const shared: Stimulus = {
      kind: "options",
      leftHeading: null,
      rightHeading: null,
      options: [
        { key: "A", text: "library" },
        { key: "B", text: "garden" },
      ],
    };

    const mcq = {
      type: "mcq" as const,
      stem: "Pick one",
      image: null,
      imageText: null,
      options: [
        { key: "A", text: "apple" },
        { key: "B", text: "banana" },
      ],
    };
    expect(itemOptionKeys(mcq, none)).toEqual(["A", "B"]);
    expect(formatOptionValue(mcq, none, "B")).toBe("B  banana");
    expect(formatOptionValue(mcq, none, null)).toBeNull();

    const matching = { type: "matching" as const, stem: "Tom" };
    expect(itemOptionKeys(matching, none)).toBeNull();
    expect(itemOptionKeys(matching, shared)).toEqual(["A", "B"]);
    expect(formatOptionValue(matching, shared, "A")).toBe("A  library");

    const imgMcq = {
      type: "mcq_image" as const,
      stem: "Which picture?",
      options: [
        { key: "A", image: { page: 1, x: 0, y: 0, w: 0.3, h: 0.3, asset: null } },
        { key: "B", image: { page: 1, x: 0.4, y: 0, w: 0.3, h: 0.3, asset: null } },
      ],
    };
    expect(itemOptionKeys(imgMcq, none)).toEqual(["A", "B"]);
    expect(formatOptionValue(imgMcq, none, "A")).toBe("A");
  });

  it("formats stems for every item type", () => {
    expect(formatItemStem({ type: "cloze_text" }, 25, 5)).toBe("Part 5 第 25 空");
    expect(formatItemStem({ type: "gap_text", label: "Price:", suffix: null }, 9, 2)).toBe("Price:");
    expect(formatItemStem({ type: "writing", task: "Email", images: [], minWords: 25 }, 31, 6)).toBe("写作（25+ 词）");
  });
});
