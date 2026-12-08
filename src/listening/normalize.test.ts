import { describe, expect, it } from "vitest";
import { normalizeForSpeech as n } from "./normalize";

/** Invented sentences in the style of a listening test; no exam text. */
describe("normalizeForSpeech", () => {
  describe("spelled names", () => {
    it.each([
      ["It's H-A-W-K-I-N-S.", "It's H, A, W, K, I, N, S."],
      ["That's B-O-B.", "That's B, O, B."],
      ["His name is P E T E R, yes.", "His name is P, E, T, E, R, yes."],
      ["Try the T-shirt.", "Try the T-shirt."], // a hyphenated word is not a spelling
      ["Is it A or B?", "Is it A or B?"], // two letters apart are not a spelling
      ["I A", "I A"],
      // "double R" is heard as "double-u R" by the speech model and the recognizer alike: the letter is said twice
      ["It's B-A-double R-O-N.", "It's B, A, R, R, O, N."],
      ["W-I-double L-O-W", "W, I, L, L, O, W"],
      ["M-I-double L-E-R.", "M, I, L, L, E, R."],
      ["It's 0-double 8-5, 4-1-2-9.", "It's zero-double eight-five, four-one-two-nine."], // digits are not a spelling: the double stays
    ])("%s", (input, out) => {
      expect(n(input)).toBe(out);
    });
  });

  describe("web addresses", () => {
    it.each([
      ["It's www.sunnyfarm.com.", "It's w w w dot sunnyfarm dot com."],
      ["Go to www.city-library.org.uk for more.", "Go to w w w dot city-library dot org dot uk for more."],
      ["Upload it at www.sunnyfarm.com. I'll spell that.", "Upload it at w w w dot sunnyfarm dot com. I'll spell that."],
    ])("%s", (input, out) => {
      expect(n(input)).toBe(out);
    });
  });

  describe("phone numbers", () => {
    it.each([
      ["It's 0795 231 846.", "It's oh seven nine five, two three one, eight four six."],
      ["Call 07951 234 567 now.", "Call oh seven nine five one, two three four, five six seven now."],
      ["The number is 020-7946-0958.", "The number is oh two oh, seven nine four six, oh nine five eight."],
      ["It is 07951234567.", "It is oh seven nine five one two three four five six seven."],
      ["Room 12 15 20.", "Room twelve fifteen twenty."], // too few digits to be a phone number
    ])("%s", (input, out) => {
      expect(n(input)).toBe(out);
    });
  });

  describe("times", () => {
    it.each([
      ["The tour starts at 10.15.", "The tour starts at ten fifteen."],
      ["See you at 4:30.", "See you at four thirty."],
      ["At 4.05 we leave.", "At four oh five we leave."],
      ["It opens at 9.00.", "It opens at nine o'clock."],
      ["It closes at 6.45 pm.", "It closes at six forty-five p m."],
      ["Come at 8 am.", "Come at eight a m."],
      ["Come at 7 p.m.", "Come at seven p m."],
    ])("%s", (input, out) => {
      expect(n(input)).toBe(out);
    });
  });

  describe("money", () => {
    it.each([
      ["It costs £4.50.", "It costs four pounds fifty."],
      ["It costs £4.", "It costs four pounds."],
      ["Just £1.", "Just one pound."],
      ["That's £17.50 in total.", "That's seventeen pounds fifty in total."],
      ["It's £0.50.", "It's fifty pence."],
      ["A coffee is 80p.", "A coffee is eighty pence."],
      ["It's £4.05.", "It's four pounds five."],
      ["Only $5.", "Only five dollars."],
      ["That's €3.20.", "That's three euros twenty."],
    ])("%s", (input, out) => {
      expect(n(input)).toBe(out);
    });
  });

  describe("dates and years", () => {
    it.each([
      ["On 22nd March.", "On the twenty-second of March."],
      ["On 3 May.", "On the third of May."],
      ["On the 1st of June.", "On the first of June."],
      ["On March 22nd.", "On March the twenty-second."],
      ["On May 5.", "On May the fifth."],
      ["She was born in 1999.", "She was born in nineteen ninety-nine."],
      ["It opened in 2005.", "It opened in two thousand and five."],
      ["In March 2019 we moved.", "In March twenty nineteen we moved."],
      ["On 22nd March 2019.", "On the twenty-second of March twenty nineteen."],
      ["It is 1500 metres long.", "It is one thousand five hundred metres long."], // not a year without a year word
      ["Take the 3rd turning.", "Take the third turning."],
    ])("%s", (input, out) => {
      expect(n(input)).toBe(out);
    });
  });

  describe("plain numbers", () => {
    it.each([
      ["There are 25 students.", "There are twenty-five students."],
      ["About 1,200 people came.", "About one thousand two hundred people came."],
      ["It is 3.5 kilometres.", "It is three point five kilometres."],
      ["Half price is 50%.", "Half price is fifty percent."],
      ["Room 105 is free.", "Room one hundred and five is free."],
    ])("%s", (input, out) => {
      expect(n(input)).toBe(out);
    });
  });

  describe("abbreviations", () => {
    it.each([
      ["Mr Brown and Mrs Green.", "Mister Brown and Missus Green."],
      ["Dr. Lee is in.", "Doctor Lee is in."],
      ["Ms Park, OK?", "Miss Park, okay?"],
    ])("%s", (input, out) => {
      expect(n(input)).toBe(out);
    });
  });

  describe("stage directions and typography", () => {
    it.each([
      ["Well [pause] I think so.", "Well I think so."],
      ["Yes (laughs) of course.", "Yes of course."],
      ["It’s “good”…", 'It\'s "good"...'],
      ["Wait — stop.", "Wait, stop."],
      ["Too   many    spaces .", "Too many spaces."],
    ])("%s", (input, out) => {
      expect(n(input)).toBe(out);
    });
  });

  it("leaves ordinary text alone", () => {
    expect(n("Excuse me, where is the library?")).toBe("Excuse me, where is the library?");
  });

  it("is idempotent: text that is already spoken does not change again", () => {
    for (const s of ["It's oh seven nine five, two three one, eight four six.", "At ten fifteen on the twenty-second of March.", "That's H, A, W, K."]) {
      expect(n(n(s))).toBe(n(s));
    }
  });

  it("copes with an empty or whitespace-only string", () => {
    expect(n("")).toBe("");
    expect(n("  [pause]  ")).toBe("");
  });
});
