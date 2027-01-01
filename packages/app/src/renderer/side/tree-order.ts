const byName = new Intl.Collator();

export function treeOrder(a: string, b: string, folder = false): number {
  const one = a.split("/");
  const other = b.split("/");
  const shared = Math.min(one.length, other.length);
  for (let at = 0; at < shared; at += 1) {
    if (one[at] === other[at]) continue;
    const oneFolder = at < one.length - 1;
    const otherFolder = at < other.length - 1 || folder;
    if (oneFolder !== otherFolder) return oneFolder ? -1 : 1;
    return byName.compare(one[at]!, other[at]!) || (one[at]! < other[at]! ? -1 : 1);
  }
  return one.length - other.length;
}
