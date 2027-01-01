const PUBLIC_ID_ALPHABET = "123456789ABCDEFGHJKMNPQRSTVWXYZ0";

export function encodePublicNumber(value: number): string {
  if (value === 0) return "0";
  const encoded: string[] = [];
  let rest = value;
  while (rest > 0) {
    const digit = (rest - 1) % PUBLIC_ID_ALPHABET.length;
    encoded.push(PUBLIC_ID_ALPHABET[digit]!);
    rest = Math.floor((rest - 1) / PUBLIC_ID_ALPHABET.length);
  }
  return encoded.reverse().join("");
}

export function decodePublicNumber(value: string): number | undefined {
  let decoded = 0;
  for (const ch of value) {
    const digit = PUBLIC_ID_ALPHABET.indexOf(ch);
    if (digit < 0) return undefined;
    decoded = decoded * PUBLIC_ID_ALPHABET.length + digit + 1;
  }
  return decoded;
}

export function workspaceId(counter: number): string {
  return `w${encodePublicNumber(counter)}`;
}

export function tabId(workspaceId: string, tabNumber: number): string {
  return `${workspaceId}:t${encodePublicNumber(tabNumber)}`;
}

export function paneId(workspaceId: string, paneNumber: number): string {
  return `${workspaceId}:p${encodePublicNumber(paneNumber)}`;
}
