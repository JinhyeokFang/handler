const ASKING_WORDS = /말씀|알려|정해|정하|골라|선택|결정|답을|답이|답해|기다리|기다립|주세요|주시면|주셔야|주실|드리겠|겠습니다|입니다|습니다|합니다|할까요|될까요|까요|할지|될지|여쭌|앞서|앞에서|아직|여전히|그대로|진행|이대로|이어서|어느|쪽으로|어떻게|지금|다시|님/g;

export const THIN_TOPIC = 4;
export const SAME_TOPIC = 0.45;

export function topicPieces(text: string): Set<string> {
  const out = new Set<string>();
  for (const word of text.toLowerCase().replace(ASKING_WORDS, " ").match(/[a-z0-9]{2,}|[가-힣]{2,}/g) ?? []) {
    if (/^[a-z0-9]/.test(word)) out.add(word);
    else for (let i = 0; i + 1 < word.length; i += 1) out.add(word.slice(i, i + 2));
  }
  return out;
}

export function topicShare(part: Set<string>, whole: Set<string>): number {
  if (part.size === 0) return 0;
  return [...part].filter((piece) => whole.has(piece)).length / part.size;
}
