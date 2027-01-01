export interface FileName {
  path: string;
  whole: string;
}

export function fileName(path: string): FileName {
  return { path, whole: path.normalize("NFC").toLowerCase() };
}

export function matchFiles(files: FileName[], words: string[]): string[] {
  const needles = words.map((word) => word.toLowerCase());
  return files
    .flatMap(({ path, whole }) => {
      if (!needles.every((word) => whole.includes(word))) return [];
      const name = whole.slice(whole.lastIndexOf("/") + 1);
      return [{ path, rank: name.startsWith(needles[0]!) ? 0 : needles.every((word) => name.includes(word)) ? 1 : 2 }];
    })
    .sort((a, b) => a.rank - b.rank || a.path.length - b.path.length || a.path.localeCompare(b.path))
    .map(({ path }) => path);
}
