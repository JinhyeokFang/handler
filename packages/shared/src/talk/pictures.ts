function objectUrl(mediaType: string, data: string): string {
  const letters = atob(data);
  const bytes = new Uint8Array(letters.length);
  for (let at = 0; at < letters.length; at += 1) bytes[at] = letters.charCodeAt(at);
  return URL.createObjectURL(new Blob([bytes], { type: mediaType }));
}

export class Pictures {
  private kept = new Map<string, string>();
  private left = new Map<string, string>();

  constructor(
    private readonly make: (mediaType: string, data: string) => string = objectUrl,
    private readonly drop: (url: string) => void = (url) => URL.revokeObjectURL(url),
  ) {}

  known(key: string | null): string | null {
    const known = key === null ? undefined : (this.kept.get(key) ?? this.left.get(key));
    if (key === null || !known) return null;
    this.left.delete(key);
    this.kept.set(key, known);
    return known;
  }

  url(key: string | null, mediaType: string, data: string): string {
    const known = this.known(key);
    if (known) return known;
    const url = this.make(mediaType, data);
    this.kept.set(key ?? url, url);
    return url;
  }

  begin(): void {
    this.settle();
    this.left = this.kept;
    this.kept = new Map();
  }

  settle(): void {
    for (const url of this.left.values()) this.drop(url);
    this.left.clear();
  }

  clear(): void {
    this.begin();
    this.settle();
  }
}
