import { describe, expect, it } from "vitest";
import { checkDuration, compareSpeech, comparableWords, editDistance, longestSilence } from "./qa";

describe("comparableWords", () => {
  it("compares the spoken form: numbers, case, punctuation", () => {
    expect(comparableWords("It's 10.15, on the 22nd!")).toEqual(["it", "is", "ten", "fifteen", "on", "the", "twenty", "second"]);
  });

  it("joins a spelling so it equals how a recognizer writes the name", () => {
    expect(comparableWords("It's H-A-W-K-I-N-S.")).toEqual(["it", "is", "hawkins"]);
    expect(comparableWords("It's Hawkins.")).toEqual(["it", "is", "hawkins"]);
  });

  it("reads a digit string the same way on both sides", () => {
    expect(comparableWords("0795231846")).toEqual(comparableWords("0795 231 846"));
  });
});

describe("editDistance", () => {
  it("counts substitutions, insertions and deletions once each", () => {
    expect(editDistance(["a", "b", "c"], ["a", "b", "c"])).toBe(0);
    expect(editDistance(["a", "b", "c"], ["a", "x", "c"])).toBe(1);
    expect(editDistance(["a", "b", "c"], ["a", "c"])).toBe(1);
    expect(editDistance(["a", "c"], ["a", "b", "c"])).toBe(1);
    expect(editDistance([], ["a", "b"])).toBe(2);
  });
});

describe("compareSpeech", () => {
  const sentence = "The tour starts at ten fifteen and costs seventeen pounds fifty.";

  it("accepts what was said, however the recognizer writes it", () => {
    expect(compareSpeech(sentence, "The tour starts at 10.15 and costs £17.50.").level).toBe("ok");
    expect(compareSpeech("It's 0795 231 846.", "It's 0795231846").level).toBe("ok");
  });

  it("does not count a word the recognizer splits or joins differently (alright / all right, tooth ache / toothache)", () => {
    expect(compareSpeech("Well, that's alright by me.", "Well, that's all right by me.")).toMatchObject({ errors: 0, level: "ok" });
    expect(compareSpeech("right. That's alright.", "Right, that's all right.")).toMatchObject({ errors: 0, level: "ok" });
    expect(compareSpeech("She has a tooth ache.", "She has a toothache.")).toMatchObject({ errors: 0, level: "ok" });
    // a recognizer writes a contraction out, or the other way round; a lost "not" is still found
    expect(compareSpeech("What's that noise?", "What is that noise?")).toMatchObject({ errors: 0, level: "ok" });
    expect(compareSpeech("That isn't funny.", "That is not funny.")).toMatchObject({ errors: 0, level: "ok" });
    expect(compareSpeech("I can't hear you and we don't mind.", "I cannot hear you and we do not mind.").errors).toBe(0);
    expect(compareSpeech("That isn't funny.", "That is a funny.").level).toBe("bad");
    expect(compareSpeech("It's a lovely day.", "It is not a lovely day.").errors).toBeGreaterThan(0);
    // a lost or added "not" is always red, even in a short cue where one wrong word is otherwise fine
    expect(compareSpeech("We can't go today.", "We can go today.").level).toBe("bad");
    expect(compareSpeech("We can go today.", "We cannot go today.").level).toBe("bad");
    expect(compareSpeech("No, thanks.", "No thanks.").level).toBe("ok");
    // spelling and accents
    expect(compareSpeech("My favourite café is near the bus station.", "My favorite cafe is near the bus station.").errors).toBe(0);
    expect(compareSpeech("We organise it.", "We organize it.").errors).toBe(0);
    expect(compareSpeech("It's www.sunnyfarm.com.", "It's www.sunnyfarm.com.").errors).toBe(0);
    expect(compareSpeech("Go to www.sunnyfarm.com now.", "Go to www.sunnyfarm.com now").errors).toBe(0);
    // the same letters in a different order are a different sentence
    expect(compareSpeech("Take the bus to the school.", "Take the school to the bus.").errors).toBeGreaterThan(0);
  });

  it("asks for a listen when a word or two is off, and fails a cue that is cut off", () => {
    const check = compareSpeech(sentence, "The tour starts at ten fifteen and costs seventy pounds fifty.");
    expect(check.errors).toBe(1);
    expect(check.level).toBe("ok"); // 1 of 11 words is under 10 %
    expect(compareSpeech(sentence, "The tour starts at ten fifteen and costs seventy pounds sixty.").level).toBe("check");
    expect(compareSpeech(sentence, "The tour starts at").level).toBe("bad");
    expect(compareSpeech(sentence, "").level).toBe("bad");
  });

  it("does not fail a short cue for a single word", () => {
    expect(compareSpeech("Yes, please.", "Yes please").level).toBe("ok");
    expect(compareSpeech("Yes, please.", "Yes, police.").level).toBe("ok");
    expect(compareSpeech("Yes, please.", "No police.").level).toBe("bad");
  });

  it("handles an empty reference", () => {
    expect(compareSpeech("", "").wer).toBe(0);
    expect(compareSpeech("", "something").wer).toBe(1);
  });
});

describe("checkDuration", () => {
  it("passes a normal pace and flags a cue that is cut off or runs on", () => {
    const text = "Excuse me where is the nearest bus stop please"; // 9 words
    expect(checkDuration(text, 3.0)).toBe("ok");
    expect(checkDuration(text, 0.8)).toBe("too-short");
    expect(checkDuration(text, 20)).toBe("too-long");
    expect(checkDuration("", 0)).toBe("ok");
  });
});

describe("longestSilence", () => {
  it("finds the longest run below the threshold", () => {
    const rate = 1000;
    const samples = Int16Array.from([...new Array(300).fill(0), ...new Array(50).fill(10000), ...new Array(500).fill(0), 9000]);
    expect(longestSilence(samples, rate)).toBeCloseTo(0.5, 5);
    expect(longestSilence(new Int16Array(0), rate)).toBe(0);
  });
});
