import type { AnswerKey, ItemPrompt, ItemType, Stimulus } from "./content";

/**
 * Exhaustive registry of item-type capabilities and formatting rules.
 *
 * Centralizing these behaviours behind `Record<ItemType, ...>` means adding a
 * new `ItemType` in `content.ts` triggers a compile-time error here until its
 * label, grading mode, option lookup, and display rules are all defined.
 */
export type ItemTypeSpec<T extends ItemType = ItemType> = {
  /** Human-readable Chinese label shown in the admin review editor. */
  readonly label: string;
  /** Which AnswerKey variant this item type accepts. */
  readonly answerKind: AnswerKey["kind"];
  /** Rendered inline inside the part's passage (`{{n}}` gaps) rather than as a card. */
  readonly inline: boolean;
  /** Marked manually by a teacher instead of auto-graded. */
  readonly manual: boolean;
  /** Valid choice keys for validation, or null for non-choice item types. */
  readonly optionKeys: (prompt: Extract<ItemPrompt, { type: T }>, stimulus: Stimulus) => string[] | null;
  /** Labelled text options for human-readable answer display, or null if none. */
  readonly textOptions: (prompt: Extract<ItemPrompt, { type: T }>, stimulus: Stimulus) => readonly { key: string; text: string }[] | null;
  /** Short stem/label shown in result summaries and admin detail views. */
  readonly formatStem: (prompt: Extract<ItemPrompt, { type: T }>, itemNumber: number, partNumber: number) => string | null;
};

type ItemTypeRegistry = { readonly [K in ItemType]: ItemTypeSpec<K> };

export const ITEM_TYPE_REGISTRY: ItemTypeRegistry = {
  mcq: {
    label: "单选",
    answerKind: "choice",
    inline: false,
    manual: false,
    optionKeys: (p) => p.options.map((o) => o.key),
    textOptions: (p) => p.options,
    formatStem: (p) => p.stem,
  },
  mcq_image: {
    label: "看图单选",
    answerKind: "choice",
    inline: false,
    manual: false,
    optionKeys: (p) => p.options.map((o) => o.key),
    textOptions: () => null,
    formatStem: (p) => p.stem,
  },
  cloze_select: {
    label: "完形选词",
    answerKind: "choice",
    inline: true,
    manual: false,
    optionKeys: (p) => p.options.map((o) => o.key),
    textOptions: (p) => p.options,
    formatStem: (_p, itemNumber, partNumber) => `Part ${partNumber} 第 ${itemNumber} 空`,
  },
  cloze_text: {
    label: "完形填词",
    answerKind: "text",
    inline: true,
    manual: false,
    optionKeys: () => null,
    textOptions: () => null,
    formatStem: (_p, itemNumber, partNumber) => `Part ${partNumber} 第 ${itemNumber} 空`,
  },
  gap_text: {
    label: "听力填空",
    answerKind: "text",
    inline: true,
    manual: false,
    optionKeys: () => null,
    textOptions: () => null,
    formatStem: (p) => p.label,
  },
  matching: {
    label: "匹配",
    answerKind: "choice",
    inline: false,
    manual: false,
    optionKeys: (_p, stimulus) => (stimulus.kind === "options" ? stimulus.options.map((o) => o.key) : null),
    textOptions: (_p, stimulus) => (stimulus.kind === "options" ? stimulus.options : null),
    formatStem: (p) => p.stem,
  },
  writing: {
    label: "写作",
    answerKind: "rubric",
    inline: false,
    manual: true,
    optionKeys: () => null,
    textOptions: () => null,
    formatStem: (p) => `写作（${p.minWords}+ 词）`,
  },
};

export function itemTypeSpec<T extends ItemType>(type: T): ItemTypeSpec<T> {
  return ITEM_TYPE_REGISTRY[type];
}

export function isInlineItemType(type: ItemType): boolean {
  return ITEM_TYPE_REGISTRY[type].inline;
}

export function isManualItemType(type: ItemType): boolean {
  return ITEM_TYPE_REGISTRY[type].manual;
}

export function itemOptionKeys(prompt: ItemPrompt, stimulus: Stimulus): string[] | null {
  const spec = ITEM_TYPE_REGISTRY[prompt.type] as ItemTypeSpec<typeof prompt.type>;
  return spec.optionKeys(prompt, stimulus);
}

export function itemTextOptions(prompt: ItemPrompt, stimulus: Stimulus): readonly { key: string; text: string }[] | null {
  const spec = ITEM_TYPE_REGISTRY[prompt.type] as ItemTypeSpec<typeof prompt.type>;
  return spec.textOptions(prompt, stimulus);
}

export function formatItemStem(prompt: ItemPrompt, itemNumber: number, partNumber: number): string | null {
  const spec = ITEM_TYPE_REGISTRY[prompt.type] as ItemTypeSpec<typeof prompt.type>;
  return spec.formatStem(prompt, itemNumber, partNumber);
}

/** Formats an option key (e.g. "B") with its option text ("B  banana") when available. */
export function formatOptionValue(prompt: ItemPrompt, stimulus: Stimulus, value: string | null): string | null {
  if (!value) return null;
  const text = itemTextOptions(prompt, stimulus)?.find((o) => o.key === value)?.text;
  return text ? `${value}  ${text}` : value;
}
