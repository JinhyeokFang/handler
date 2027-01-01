import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { Duplex, PassThrough, type Readable, type Writable } from "node:stream";
import { os } from "./os/index.js";
import { cutProblem } from "./ssh-problem.js";
import { REMOTE_PATH } from "./ssh.js";

const READY = Buffer.from("\n@handler-relay\n");
const NO_PERL = "@handler-no-perl";
const HEAD_BYTES = 9;
const PIECE_BYTES = 32 * 1024;
const MOST_GREETING = 1024 * 1024;
const MOST_SAID = 4096;

const FAR_SIDE = String.raw`
use strict;
use Socket;
use Fcntl;
$| = 1;
$SIG{PIPE} = 'IGNORE';
binmode STDIN;
binmode STDOUT;
my ($in, $out) = ('', "\n\@handler-relay\n");
my (%at, %gone);
sub tell_near { my ($kind, $id, $data) = @_; $out .= pack('aNN', $kind, $id, length $data) . $data }
sub loosen { fcntl($_[0], F_SETFL, fcntl($_[0], F_GETFL, 0) | O_NONBLOCK) }
sub start_command {
  my ($id, $command) = @_;
  my ($r0, $w0, $r1, $w1, $r2, $w2);
  return tell_near('f', $id, "$!") unless pipe($r0, $w0) && pipe($r1, $w1) && pipe($r2, $w2);
  my $pid = fork;
  return tell_near('f', $id, "$!") unless defined $pid;
  if (!$pid) {
    open(STDIN, '<&', $r0);
    open(STDOUT, '>&', $w1);
    open(STDERR, '>&', $w2);
    $SIG{PIPE} = 'DEFAULT';
    { no warnings; exec 'sh', '-lc', $command }
    kill 9, $$;
  }
  loosen($w0);
  $at{$id} = { pid => $pid, in => $w0, out => $r1, err => $r2, send => '' };
}
sub open_socket {
  my ($id, $path) = @_;
  my $name = eval { sockaddr_un($path) };
  my $socket;
  return tell_near('f', $id, $@ || "$!") unless $name && socket($socket, AF_UNIX, SOCK_STREAM, 0) && connect($socket, $name);
  loosen($socket);
  $at{$id} = { in => $socket, out => $socket, send => '' };
  tell_near('o', $id, '');
}
sub finish_input {
  my ($c) = @_;
  return unless $c->{in} && $c->{ended} && !length $c->{send};
  shutdown($c->{in}, 1) unless $c->{pid};
  delete $c->{in};
}
sub take {
  while (length $in >= 9) {
    my ($kind, $id, $size) = unpack('aNN', $in);
    last if length($in) < 9 + $size;
    my $data = substr($in, 9, $size);
    substr($in, 0, 9 + $size, '');
    if ($kind eq 'r') { start_command($id, $data); next }
    if ($kind eq 's') { open_socket($id, $data); next }
    my $c = $at{$id} or next;
    if ($kind eq 'd') { $c->{send} .= $data if $c->{in} }
    elsif ($kind eq 'e') { $c->{ended} = 1; finish_input($c) }
    elsif ($kind eq 'k') { $gone{$c->{pid}} = 1 if $c->{pid}; delete $at{$id} }
  }
}
while (1) {
  my ($r, $w) = ('', '');
  my $waiting = keys %gone;
  vec($r, 0, 1) = 1;
  vec($w, 1, 1) = 1 if length $out;
  for my $c (values %at) {
    if (length($out) < 262144) { vec($r, fileno $c->{$_}, 1) = 1 for grep { $c->{$_} } 'out', 'err' }
    vec($w, fileno $c->{in}, 1) = 1 if $c->{in} && length $c->{send};
    $waiting = 1 unless $c->{out} || $c->{err};
  }
  next if select($r, $w, undef, $waiting ? 0.05 : undef) < 0;
  if (vec($w, 1, 1)) {
    my $n = syswrite(STDOUT, $out, 65536);
    if (defined $n) { substr($out, 0, $n, '') } elsif (!$!{EAGAIN} && !$!{EINTR}) { exit }
  }
  for my $id (keys %at) {
    my $c = $at{$id};
    if ($c->{in} && length $c->{send} && vec($w, fileno $c->{in}, 1)) {
      my $n = syswrite($c->{in}, $c->{send}, 65536);
      if (defined $n) { substr($c->{send}, 0, $n, '') }
      elsif (!$!{EAGAIN} && !$!{EINTR}) { $c->{send} = ''; delete $c->{in} }
      finish_input($c);
    }
    for my $from ('out', 'err') {
      next unless $c->{$from} && vec($r, fileno $c->{$from}, 1);
      my $n = sysread($c->{$from}, my $data, 32768);
      if ($n) { tell_near($from eq 'out' ? 'd' : 'x', $id, $data) }
      elsif (defined $n || (!$!{EAGAIN} && !$!{EINTR})) { delete $c->{$from} }
    }
    next if $c->{out} || $c->{err};
    my $code = 0;
    if ($c->{pid}) {
      next unless waitpid($c->{pid}, 1);
      $code = $? & 127 ? 128 + ($? & 127) : $? >> 8;
    }
    tell_near('c', $id, $code);
    delete $at{$id};
  }
  if (vec($r, 0, 1)) {
    my $n = sysread(STDIN, $in, 65536, length $in);
    exit if defined $n ? !$n : !$!{EAGAIN} && !$!{EINTR};
    take();
  }
  for my $pid (keys %gone) { delete $gone{$pid} if waitpid($pid, 1) }
}
`;

export interface FarProcess extends Pick<ChildProcess, "on" | "kill"> {
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
}

export interface RelayFailure {
  failed: "ssh" | "perl" | "late";
  said: string;
}

export interface RelayOptions {
  program: string;
  args: string[];
  target: string;
  env: Record<string, string>;
  timeout: number;
  asks?: boolean;
}

export function farQuoted(value: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}

export function openSshRelay({ program, args, target, env, timeout, asks = false }: RelayOptions): Promise<SshRelay | RelayFailure> {
  try {
    const ssh = os.program(program, [...args, "-T", target, "--", "sh", "-lc", farQuoted(relayCommand())], env);
    const child = spawn(ssh.file, ssh.args, { env, stdio: ["pipe", "pipe", "pipe"], ...ssh.options, ...(asks ? { windowsHide: false } : {}) });
    return SshRelay.open(child, { timeout, told: asks ? (text) => void process.stderr.write(text) : undefined });
  } catch (error) {
    return Promise.resolve({ failed: "ssh", said: (error as Error).message });
  }
}

function relayCommand(): string {
  const size = Buffer.byteLength(FAR_SIDE);
  return [
    `PATH="${REMOTE_PATH}"`,
    `command -v perl >/dev/null 2>&1 || { echo ${NO_PERL}; exit 0; }`,
    `exec perl -e 'while (length($s) < ${size}) { sysread(STDIN, $s, ${size} - length($s), length($s)) or exit 1 } eval $s; die $@ if $@'`,
  ].join("\n");
}

class Channel extends Duplex {
  constructor(
    private readonly id: number,
    private readonly tell: (kind: string, id: number, data: Buffer, done: (error?: Error | null) => void) => void,
    private readonly forget: (id: number) => void,
    readonly said: PassThrough | null,
    readonly finish: (code: number) => void,
  ) {
    super();
  }

  override _read(): void {}

  override _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void): void {
    const next = (from: number) => (error?: Error | null) => {
      if (error || from >= chunk.length || this.destroyed) return done(error);
      this.tell("d", this.id, chunk.subarray(from, from + PIECE_BYTES), next(from + PIECE_BYTES));
    };
    next(0)();
  }

  override _final(done: (error?: Error | null) => void): void {
    this.tell("e", this.id, Buffer.alloc(0), done);
  }

  override _destroy(error: Error | null, done: (error?: Error | null) => void): void {
    this.forget(this.id);
    if (this.said && !this.said.writableEnded) this.said.destroy();
    done(error);
  }
}

export class SshRelay {
  readonly ended: Promise<string>;
  private readonly channels = new Map<number, Channel>();
  private counter = 0;
  private lost: string | null = null;

  private constructor(
    private readonly child: ChildProcess,
    ended: Promise<string>,
  ) {
    this.ended = ended;
    void ended.then((said) => {
      this.lost = said;
      for (const channel of this.channels.values()) channel.destroy(new Error(cutProblem(said)));
    });
  }

  static open(child: ChildProcess, { timeout, told }: { timeout: number; told?: (text: string) => void }): Promise<SshRelay | RelayFailure> {
    let said = "";
    child.stderr!.setEncoding("utf8").on("data", (chunk: string) => {
      said = `${said}${chunk}`.slice(-MOST_SAID);
      told?.(chunk);
    });
    child.stdin!.on("error", () => undefined);
    const ended = new Promise<string>((resolve) => {
      child.once("error", (error) => resolve(error.message));
      child.once("close", () => resolve(said));
    });
    child.stdin!.write(FAR_SIDE);
    return new Promise((resolve) => {
      let held = Buffer.alloc(0);
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve({ failed: "late", said });
      }, timeout);
      const greeting = (chunk: Buffer) => {
        held = Buffer.concat([held, chunk]);
        const at = held.indexOf(READY);
        if (at < 0) {
          if (held.length > MOST_GREETING) child.kill("SIGKILL");
          return;
        }
        clearTimeout(timer);
        child.stdout!.off("data", greeting);
        const relay = new SshRelay(child, ended);
        relay.listen(held.subarray(at + READY.length));
        resolve(relay);
      };
      child.stdout!.on("data", greeting);
      void ended.then((text) => {
        clearTimeout(timer);
        resolve({ failed: held.includes(NO_PERL) ? "perl" : "ssh", said: text });
      });
    });
  }

  get cut(): string | null {
    return this.lost;
  }

  run(command: string): FarProcess {
    const shown = new EventEmitter();
    const stderr = new PassThrough();
    let code: number | null = null;
    const channel = this.channel("r", command, stderr, (given) => {
      code = given;
      for (const stream of [channel, stderr]) if (stream.readableFlowing === null) stream.resume();
    });
    const closed = [channel, stderr].map((stream) => new Promise<void>((resolve) => stream.once("close", resolve)));
    channel.on("error", (error) => shown.listenerCount("error") > 0 && shown.emit("error", error));
    void Promise.all(closed).then(() => shown.emit("close", code, null));
    return Object.assign(shown, {
      stdin: channel,
      stdout: channel,
      stderr,
      kill: () => {
        if (channel.destroyed) return false;
        channel.destroy();
        return true;
      },
    }) as unknown as FarProcess;
  }

  dial(path: string): Duplex {
    return this.channel("s", path, null, () => undefined);
  }

  close(): void {
    this.child.kill("SIGTERM");
  }

  private channel(kind: string, first: string, said: PassThrough | null, finish: (code: number) => void): Channel {
    const id = (this.counter += 1);
    const channel = new Channel(
      id,
      (each, to, data, done) => this.tell(each, to, data, done),
      (gone) => this.channels.delete(gone) && this.tell("k", gone, Buffer.alloc(0)),
      said,
      finish,
    );
    const { lost } = this;
    if (lost !== null) {
      process.nextTick(() => channel.destroy(new Error(cutProblem(lost))));
      return channel;
    }
    this.channels.set(id, channel);
    this.tell(kind, id, Buffer.from(first));
    return channel;
  }

  private tell(kind: string, id: number, data: Buffer, done: (error?: Error | null) => void = () => undefined): void {
    if (this.lost !== null) return done(new Error(cutProblem(this.lost)));
    const head = Buffer.alloc(HEAD_BYTES);
    head.write(kind, 0, "latin1");
    head.writeUInt32BE(id, 1);
    head.writeUInt32BE(data.length, 5);
    this.child.stdin!.write(data.length > 0 ? Buffer.concat([head, data]) : head, (error) => (error ? void this.ended.then((said) => done(new Error(cutProblem(said)))) : done()));
  }

  private listen(first: Buffer): void {
    let held = first;
    const take = () => {
      let at = 0;
      while (held.length - at >= HEAD_BYTES) {
        const size = held.readUInt32BE(at + 5);
        if (held.length - at < HEAD_BYTES + size) break;
        this.hear(held.toString("latin1", at, at + 1), held.readUInt32BE(at + 1), held.subarray(at + HEAD_BYTES, at + HEAD_BYTES + size));
        at += HEAD_BYTES + size;
      }
      held = held.subarray(at);
    };
    this.child.stdout!.on("data", (chunk: Buffer) => {
      held = held.length > 0 ? Buffer.concat([held, chunk]) : chunk;
      take();
    });
    take();
  }

  private hear(kind: string, id: number, data: Buffer): void {
    const channel = this.channels.get(id);
    if (!channel) return;
    if (kind === "d") channel.push(data);
    else if (kind === "x") channel.said?.write(data);
    else if (kind === "o") channel.emit("connect");
    else {
      this.channels.delete(id);
      if (kind === "f") return void channel.destroy(new Error(data.toString()));
      channel.push(null);
      channel.said?.end();
      if (!channel.writableEnded) channel.end();
      channel.finish(Number(data.toString()));
    }
  }
}
