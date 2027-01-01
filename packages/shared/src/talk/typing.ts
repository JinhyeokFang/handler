export const TYPING_MS = 700;

export function stillTyping(typedAt: number, shownAt: number | null = 0, now = Date.now()): boolean {
  return shownAt === null || now - Math.max(typedAt, shownAt) < TYPING_MS;
}
