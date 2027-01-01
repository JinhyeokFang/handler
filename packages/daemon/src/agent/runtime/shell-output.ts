import { tr } from "@handler/shared/i18n";
import { StringDecoder } from "node:string_decoder";

const HEAD_CHARS = 10_000;
const TAIL_CHARS = 20_000;

export class ShellOutput {
  private readonly decoder = new StringDecoder("utf8");
  private head = "";
  private tail = "";
  private left = 0;

  add(data: Buffer | string): string {
    const text = typeof data === "string" ? data : this.decoder.write(data);
    const room = HEAD_CHARS - this.head.length;
    this.head += text.slice(0, room);
    this.tail += text.slice(room);
    const over = this.tail.length - TAIL_CHARS;
    if (over > TAIL_CHARS) this.cut(over);
    return text;
  }

  text(): string {
    this.add(this.decoder.end());
    this.cut(this.tail.length - TAIL_CHARS);
    const whole = this.left > 0 ? tr("agent.character_omitted", { head: this.head, left: this.left, tail: this.tail }) : this.head + this.tail;
    return whole.replace(/\n$/, "");
  }

  private cut(over: number): void {
    if (over <= 0) return;
    this.left += over;
    this.tail = this.tail.slice(over);
  }
}
