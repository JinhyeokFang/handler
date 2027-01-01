const LEADS = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const VOWELS = "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ";
const TAILS = " ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ";
const PAIRS: Record<string, string> = {
  ㅗㅏ: "ㅘ",
  ㅗㅐ: "ㅙ",
  ㅗㅣ: "ㅚ",
  ㅜㅓ: "ㅝ",
  ㅜㅔ: "ㅞ",
  ㅜㅣ: "ㅟ",
  ㅡㅣ: "ㅢ",
  ㄱㅅ: "ㄳ",
  ㄴㅈ: "ㄵ",
  ㄴㅎ: "ㄶ",
  ㄹㄱ: "ㄺ",
  ㄹㅁ: "ㄻ",
  ㄹㅂ: "ㄼ",
  ㄹㅅ: "ㄽ",
  ㄹㅌ: "ㄾ",
  ㄹㅍ: "ㄿ",
  ㄹㅎ: "ㅀ",
  ㅂㅅ: "ㅄ",
};

export function isJamo(key: string): boolean {
  return /^[ㄱ-ㅣ]$/.test(key);
}

function syllable(lead: string, vowel: string, tail: string): string {
  if (!lead || !vowel) return lead + vowel;
  return String.fromCharCode(0xac00 + (LEADS.indexOf(lead) * VOWELS.length + VOWELS.indexOf(vowel)) * TAILS.length + (tail ? TAILS.indexOf(tail) : 0));
}

export function assemble(jamo: string): string {
  let out = "";
  let lead = "";
  let vowel = "";
  let tail = "";
  const start = (nextLead: string, nextVowel: string) => {
    out += syllable(lead, vowel, tail);
    lead = nextLead;
    vowel = nextVowel;
    tail = "";
  };
  for (const key of jamo) {
    if (VOWELS.includes(key)) {
      if (tail) {
        const pair = Object.keys(PAIRS).find((each) => PAIRS[each] === tail);
        const moved = pair ? pair[1]! : tail;
        tail = pair ? pair[0]! : "";
        start(moved, key);
      } else if (vowel && PAIRS[vowel + key]) vowel = PAIRS[vowel + key]!;
      else if (vowel) start("", key);
      else vowel = key;
    } else if (lead && vowel && !tail && TAILS.includes(key)) tail = key;
    else if (tail && PAIRS[tail + key]) tail = PAIRS[tail + key]!;
    else {
      start(LEADS.includes(key) ? key : "", "");
      if (!lead) out += key;
    }
  }
  return out + syllable(lead, vowel, tail);
}
