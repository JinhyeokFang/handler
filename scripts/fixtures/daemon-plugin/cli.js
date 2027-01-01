export async function run(args, cli) {
  if (args[0] === "ask") {
    const { params } = await cli.request("fixture.echo", { word: args[1] });
    cli.out(`heard ${params.word}`);
    return 0;
  }
  cli.out(`since ${cli.section("fixture").since} ${args.join(" ")}`.trim());
  return args[0] === "fail" ? 3 : 0;
}
