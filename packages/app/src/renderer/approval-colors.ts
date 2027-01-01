type Put = (name: string, value: string | null) => void;

const colors = new Map<string, string | null>();
let put: Put = () => undefined;

export function setApprovalColor(name: string, value: string | null): void {
  colors.set(name, value);
  put(name, value);
}

export function onApprovalColors(run: Put): void {
  put = run;
  for (const [name, value] of colors) run(name, value);
}
