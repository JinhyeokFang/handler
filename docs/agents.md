# What each agent can do

<!-- Written by `node scripts/agent-table.mjs`. Edit scripts/fixtures/agents/parity.json instead. -->

Claude can do everything in this table. For the other agents, the table is based on their public documentation, protocols, and source code as of January 2, 2027.

- **Yes**: Works in Handler. Tested with a fake server that follows the published protocol. **None of these has been tested with the real program.**
- **No**: The agent, or the protocol it offers to other apps, doesn’t have the feature. Handler hides the button.
- **—**: Public material doesn’t say. The button appears if the agent reports the feature when it connects.

These work with every agent: queued messages, to-dos, `!` shell commands, notifications, “Waiting for your answer” on the dashboard, conversation search, the terminal screen over SSH, `handler agent` commands, and the conversation features of the plugin API.

| Feature | Codex | Gemini | OpenCode | Cursor | Copilot | Qwen Code |
|---|---|---|---|---|---|---|
| Open a conversation | Yes | Yes | Yes | Yes | Yes | Yes |
| Sign in | Yes | Yes | Yes | Yes | Yes | Yes |
| Messages and queue | Yes | Yes | Yes | Yes | Yes | Yes |
| Read a message while working | Yes | No | Yes | — | — | No |
| Stop | Yes | Yes | Yes | Yes | Yes | Yes |
| Answers and thinking | Yes | Yes | Yes | Yes | Yes | Yes |
| Tool activity | Yes | Yes | Yes | Yes | Yes | Yes |
| Allow once | Yes | Yes | Yes | Yes | Yes | Yes |
| Always allow | Yes | Yes | Yes | — | — | Yes |
| Deny and say why | Yes | Yes | Yes | Yes | Yes | Yes |
| Run modes | Yes | Yes | Yes | — | — | Yes |
| Plan mode | Yes | Yes | Yes | — | — | Yes |
| Questions | Yes | No | Yes | — | — | Yes |
| Choose a model | Yes | Yes | Yes | — | — | Yes |
| Choose effort | Yes | No | Yes | — | — | Yes |
| Attach images | Yes | Yes | Yes | — | — | Yes |
| Attach files | Yes | Yes | Yes | Yes | Yes | Yes |
| / commands and skills | Yes | Yes | Yes | — | Yes | Yes |
| See and turn MCP servers on or off | Yes | No | No | No | No | No |
| Sign in to MCP servers | Yes | No | No | No | No | No |
| Step list | Yes | No | No | — | — | Yes |
| Subagents | Yes | No | Yes | — | — | Yes |
| Background tasks | Yes | No | No | — | — | No |
| Changed files | Yes | Yes | Yes | Yes | Yes | Yes |
| Reopen a conversation | Yes | Yes | Yes | — | — | Yes |
| Choose a past conversation | Yes | Yes | Yes | — | — | Yes |
| Rewind, or edit and resend | Yes | No | No | No | No | Yes |
| Restore files | No | No | No | No | No | No |
| Duplicate a conversation | Yes | No | Yes | — | — | Yes |
| Duplicate from a message | Yes | No | No | — | — | No |
| Compact | Yes | No | Yes | — | Yes | Yes |
| Context use | Yes | Yes | Yes | — | — | — |
| Cost | No | No | Yes | — | — | No |
| Usage limits | Yes | No | No | No | No | No |
| Continue after a limit resets | Yes | No | No | No | No | No |
| Several accounts (through a plugin) | Yes | Yes | Yes | Yes | Yes | Yes |
| Edit instruction files | Yes | Yes | Yes | Yes | Yes | Yes |
| Edit hook, permission, and MCP files | Yes | Yes | Yes | Yes | Yes | Yes |
| Workspace instructions | Yes | Yes | Yes | Yes | Yes | Yes |
| Ask without adding to the conversation | Yes | No | Yes | No | No | Yes |
| Report | Yes | No | Yes | No | No | Yes |
| Add a working folder | Yes | No | Yes | No | No | No |
| Change the working folder | Yes | No | No | No | No | No |
| The agent’s own remote control | Yes | No | No | No | No | No |

| Feature | Kimi Code | Kiro | Droid | Devin | Grok | Antigravity |
|---|---|---|---|---|---|---|
| Open a conversation | Yes | Yes | Yes | Yes | Yes | Yes |
| Sign in | Yes | Yes | Yes | Yes | Yes | Yes |
| Messages and queue | Yes | Yes | Yes | Yes | Yes | Yes |
| Read a message while working | Yes | Yes | — | — | Yes | Yes |
| Stop | Yes | Yes | Yes | Yes | Yes | Yes |
| Answers and thinking | Yes | Yes | Yes | Yes | Yes | Yes |
| Tool activity | Yes | Yes | Yes | Yes | Yes | Yes |
| Allow once | Yes | Yes | Yes | Yes | Yes | Yes |
| Always allow | Yes | — | — | — | Yes | Yes |
| Deny and say why | Yes | Yes | Yes | Yes | Yes | Yes |
| Run modes | Yes | Yes | — | — | — | Yes |
| Plan mode | Yes | Yes | — | — | — | Yes |
| Questions | Yes | — | — | — | — | Yes |
| Choose a model | Yes | Yes | — | Yes | Yes | Yes |
| Choose effort | Yes | Yes | — | — | — | Yes |
| Attach images | Yes | Yes | — | — | No | Yes |
| Attach files | Yes | Yes | Yes | Yes | Yes | Yes |
| / commands and skills | Yes | Yes | — | Yes | Yes | Yes |
| See and turn MCP servers on or off | No | — | No | No | Yes | No |
| Sign in to MCP servers | No | No | No | No | Yes | No |
| Step list | Yes | — | — | — | — | — |
| Subagents | No | — | — | — | — | — |
| Background tasks | No | — | — | — | Yes | — |
| Changed files | Yes | Yes | Yes | Yes | Yes | Yes |
| Reopen a conversation | Yes | Yes | — | — | Yes | Yes |
| Choose a past conversation | Yes | Yes | — | — | Yes | Yes |
| Rewind, or edit and resend | No | — | No | No | Yes | No |
| Restore files | No | No | No | No | Yes | No |
| Duplicate a conversation | Yes | Yes | — | — | Yes | Yes |
| Duplicate from a message | No | — | — | — | Yes | — |
| Compact | Yes | Yes | — | Yes | Yes | Yes |
| Context use | Yes | Yes | — | — | — | — |
| Cost | No | — | — | — | No | No |
| Usage limits | No | No | No | No | No | No |
| Continue after a limit resets | No | No | No | No | No | No |
| Several accounts (through a plugin) | Yes | Yes | Yes | Yes | Yes | Yes |
| Edit instruction files | Yes | Yes | Yes | Yes | Yes | Yes |
| Edit hook, permission, and MCP files | Yes | Yes | Yes | Yes | Yes | Yes |
| Workspace instructions | Yes | Yes | Yes | Yes | Yes | Yes |
| Ask without adding to the conversation | Yes | Yes | No | No | Yes | Yes |
| Report | Yes | Yes | No | No | Yes | Yes |
| Add a working folder | Yes | — | No | No | No | Yes |
| Change the working folder | No | No | No | No | No | No |
| The agent’s own remote control | No | No | No | No | No | No |

| Feature | Cline | Kilo Code | Qoder | Hermes | OMP | MastraCode |
|---|---|---|---|---|---|---|
| Open a conversation | Yes | Yes | Yes | Yes | Yes | Yes |
| Sign in | Yes | Yes | Yes | Yes | Yes | Yes |
| Messages and queue | Yes | Yes | Yes | Yes | Yes | Yes |
| Read a message while working | No | No | — | No | Yes | No |
| Stop | Yes | Yes | Yes | Yes | Yes | Yes |
| Answers and thinking | Yes | Yes | Yes | Yes | Yes | Yes |
| Tool activity | Yes | Yes | Yes | Yes | Yes | Yes |
| Allow once | Yes | Yes | Yes | Yes | Yes | Yes |
| Always allow | Yes | Yes | — | Yes | Yes | Yes |
| Deny and say why | Yes | Yes | Yes | Yes | Yes | Yes |
| Run modes | Yes | Yes | Yes | Yes | Yes | Yes |
| Plan mode | Yes | Yes | — | Yes | Yes | Yes |
| Questions | No | No | — | Yes | Yes | No |
| Choose a model | Yes | Yes | — | Yes | Yes | Yes |
| Choose effort | Yes | Yes | — | Yes | Yes | Yes |
| Attach images | Yes | Yes | Yes | Yes | Yes | No |
| Attach files | Yes | Yes | Yes | Yes | Yes | Yes |
| / commands and skills | No | Yes | Yes | Yes | Yes | Yes |
| See and turn MCP servers on or off | No | No | No | No | No | No |
| Sign in to MCP servers | No | No | No | No | No | No |
| Step list | No | No | — | Yes | Yes | No |
| Subagents | No | No | — | No | No | No |
| Background tasks | No | No | — | No | No | No |
| Changed files | Yes | Yes | Yes | Yes | Yes | Yes |
| Reopen a conversation | Yes | Yes | — | Yes | Yes | No |
| Choose a past conversation | Yes | Yes | — | Yes | Yes | No |
| Rewind, or edit and resend | No | No | No | No | No | No |
| Restore files | No | No | No | No | No | No |
| Duplicate a conversation | No | Yes | — | Yes | Yes | No |
| Duplicate from a message | No | No | — | No | No | No |
| Compact | No | Yes | — | Yes | Yes | No |
| Context use | No | Yes | — | Yes | Yes | Yes |
| Cost | No | Yes | — | — | Yes | No |
| Usage limits | No | No | No | No | No | No |
| Continue after a limit resets | No | No | No | No | No | No |
| Several accounts (through a plugin) | Yes | Yes | Yes | Yes | Yes | Yes |
| Edit instruction files | Yes | Yes | Yes | Yes | Yes | Yes |
| Edit hook, permission, and MCP files | Yes | Yes | Yes | Yes | Yes | Yes |
| Workspace instructions | Yes | Yes | Yes | Yes | Yes | Yes |
| Ask without adding to the conversation | No | Yes | No | Yes | Yes | No |
| Report | No | Yes | No | Yes | Yes | No |
| Add a working folder | No | No | No | No | No | No |
| Change the working folder | No | No | No | No | No | No |
| The agent’s own remote control | No | No | No | No | No | No |

| Feature | Maki | Muse Code | Pi | Amp | Letta Code |
|---|---|---|---|---|---|
| Open a conversation | Yes | Yes | Yes | Yes | Yes |
| Sign in | Yes | Yes | No | Yes | Yes |
| Messages and queue | Yes | Yes | Yes | Yes | Yes |
| Read a message while working | No | — | Yes | Yes | No |
| Stop | Yes | Yes | Yes | Yes | Yes |
| Answers and thinking | Yes | Yes | Yes | Yes | Yes |
| Tool activity | Yes | Yes | Yes | Yes | Yes |
| Allow once | Yes | Yes | Yes | Yes | Yes |
| Always allow | Yes | — | No | Yes | Yes |
| Deny and say why | Yes | Yes | Yes | Yes | Yes |
| Run modes | Yes | Yes | No | Yes | Yes |
| Plan mode | Yes | — | No | No | No |
| Questions | Yes | — | Yes | No | No |
| Choose a model | Yes | — | Yes | Yes | Yes |
| Choose effort | Yes | — | Yes | Yes | Yes |
| Attach images | Yes | — | Yes | Yes | Yes |
| Attach files | Yes | Yes | Yes | Yes | Yes |
| / commands and skills | Yes | — | Yes | Yes | Yes |
| See and turn MCP servers on or off | No | No | No | No | No |
| Sign in to MCP servers | No | No | No | No | No |
| Step list | No | — | No | Yes | No |
| Subagents | No | — | No | No | No |
| Background tasks | No | — | No | No | No |
| Changed files | Yes | Yes | Yes | Yes | Yes |
| Reopen a conversation | Yes | Yes | Yes | Yes | Yes |
| Choose a past conversation | Yes | — | Yes | Yes | Yes |
| Rewind, or edit and resend | No | No | Yes | No | No |
| Restore files | No | No | No | No | No |
| Duplicate a conversation | No | — | Yes | No | No |
| Duplicate from a message | No | — | Yes | No | No |
| Compact | Yes | — | Yes | No | Yes |
| Context use | Yes | — | Yes | Yes | No |
| Cost | Yes | — | Yes | Yes | No |
| Usage limits | No | No | No | No | No |
| Continue after a limit resets | No | No | No | No | No |
| Several accounts (through a plugin) | Yes | Yes | Yes | Yes | Yes |
| Edit instruction files | Yes | Yes | Yes | Yes | No |
| Edit hook, permission, and MCP files | Yes | Yes | Yes | Yes | Yes |
| Workspace instructions | Yes | Yes | Yes | Yes | Yes |
| Ask without adding to the conversation | No | No | Yes | No | No |
| Report | No | No | Yes | No | No |
| Add a working folder | No | No | No | No | No |
| Change the working folder | No | No | No | No | No |
| The agent’s own remote control | No | No | No | No | No |

## Sources

- **Codex**: <https://github.com/openai/codex/tree/main/codex-rs/app-server-protocol>, <https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md>, <https://developers.openai.com/codex>
- **Gemini**: <https://github.com/google-gemini/gemini-cli/tree/main/packages/cli/src/acp>, <https://geminicli.com/docs>
- **OpenCode**: <https://github.com/anomalyco/opencode/tree/dev/packages/cli/src/acp>, <https://opencode.ai/docs/acp>
- **Cursor**: <https://github.com/agentclientprotocol/registry/blob/main/cursor/agent.json>, <https://docs.grok.com/build/agents-window/rules.md>
- **Copilot**: <https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server>, <https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference>
- **Qwen Code**: <https://github.com/QwenLM/qwen-code/tree/main/packages/cli/src/acp-integration>, <https://qwenlm.github.io/qwen-code-docs>
- **Kimi Code**: <https://github.com/MoonshotAI/kimi-code/tree/main/packages/acp-server>, <https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/reference/kimi-acp.md>
- **Kiro**: <https://kiro.dev/docs/cli/acp/>, <https://kiro.dev/docs/cli/v3/acp-migration/>
- **Droid**: <https://docs.factory.com/droid-exec/overview.md>, <https://docs.factory.com/droid-cli/cli-reference.md>
- **Devin**: <https://docs.devin.ai/cli/acp/zed.md>, <https://docs.devin.ai/cli/reference/commands.md>
- **Grok**: <https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-shell/src/agent/mvp_agent/acp_agent.rs>, <https://github.com/xai-org/grok-build/tree/main/crates/codegen/xai-grok-pager/docs/user-guide>
- **Antigravity**: <https://antigravity.google/docs/ide/extensions/acp/>
- **Cline**: <https://github.com/cline/cline/tree/main/apps/cli/src/acp>, <https://docs.cline.bot>
- **Kilo Code**: <https://github.com/Kilo-Org/kilocode/tree/main/packages/opencode/src/acp>, <https://kilo.ai/docs>
- **Qoder**: <https://docs.qoder.com/cli/acp.md>
- **Hermes**: <https://github.com/NousResearch/hermes-agent/tree/main/acp_adapter>
- **OMP**: <https://github.com/can1357/oh-my-pi/tree/main/packages/coding-agent/src/modes/acp>
- **MastraCode**: <https://github.com/mastra-ai/mastra/tree/main/mastracode/sdk/src/acp>
- **Maki**: <https://github.com/tontinton/maki/tree/main/maki-acp/src>
- **Muse Code**: <https://github.com/agentclientprotocol/registry/blob/main/muse-code/agent.json>, <https://dev.meta.ai/docs/muse-code>, <https://dev.meta.ai/docs/muse-code/changelog>
- **Pi**: <https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc-commands.md>
- **Amp**: <https://github.com/tao12345666333/amp-acp>, <https://ampcode.com/docs>
- **Letta Code**: <https://github.com/letta-ai/letta-acp>, <https://docs.letta.com/platform/acp/index.md>
