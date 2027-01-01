import { tr } from "@handler/shared/i18n";
export type ClaudeItemKind = "bool" | "enum" | "text" | "number" | "list";

export interface ClaudeItem {
  key: string;
  label: string;
  help: string;
  kind: ClaudeItemKind;
  values?: [string, string][];
  fallback?: string;
  restart?: boolean;
  placeholder?: string;
}

export interface ClaudeGroup {
  title: string;
  items: ClaudeItem[];
}

export const EFFORTS: [string, string][] = [
  ["low", "low"],
  ["medium", "medium"],
  ["high", "high"],
  ["xhigh", "xhigh"],
];

export const PERMISSION_MODES: [string, string][] = [
  ["default", tr("settings.ask_before_edits")],
  ["acceptEdits", tr("settings.accept_edits")],
  ["plan", tr("settings.plan_mode")],
  ["auto", tr("settings.auto_mode")],
  ["dontAsk", tr("settings.deny_if_approval_is_needed")],
  ["bypassPermissions", tr("settings.bypass_permissions")],
];

const CACHE_TTL: [string, string][] = [
  ["5m", tr("settings.n5_minutes")],
  ["1h", tr("settings.n1_hour")],
];

export const CLAUDE_GROUPS: ClaudeGroup[] = [
  {
    title: tr("settings.model_and_thinking"),
    items: [
      { key: "model", label: tr("settings.default_model"), help: tr("settings.the_model_new_sessions_use_enter"), kind: "text", placeholder: "claude-opus-5-6", restart: true },
      { key: "fallbackModel", label: tr("settings.fallback_models"), help: tr("settings.tried_from_the_top_when_the"), kind: "list", restart: true },
      { key: "effortLevel", label: tr("settings.effort"), help: tr("settings.the_effort_level_for_new_sessions"), kind: "enum", values: EFFORTS, restart: true },
      { key: "alwaysThinkingEnabled", label: tr("settings.thinking"), help: tr("settings.when_off_claude_answers_without_a"), kind: "bool", fallback: tr("settings.on") },
      { key: "showThinkingSummaries", label: tr("settings.show_thinking_summaries"), help: tr("settings.shows_a_summary_of_claudes_thinking"), kind: "bool" },
      { key: "fastMode", label: tr("settings.fast_mode"), help: tr("settings.the_same_setting_as_fast"), kind: "bool", fallback: tr("settings.off") },
    ],
  },
  {
    title: tr("settings.permissions_and_safety"),
    items: [
      { key: "permissions.defaultMode", label: tr("settings.starting_permission_mode"), help: tr("settings.new_panes_you_open_in_handler"), kind: "enum", values: PERMISSION_MODES, restart: true },
      { key: "useAutoModeDuringPlan", label: tr("settings.automatic_decisions_in_plan_mode"), help: tr("settings.if_auto_mode_is_available_plan"), kind: "bool", fallback: tr("settings.on") },
      { key: "sandbox.enabled", label: tr("settings.bash_sandbox"), help: tr("settings.runs_bash_commands_with_limited_access"), kind: "bool", fallback: tr("settings.off") },
      { key: "fileCheckpointingEnabled", label: tr("settings.copies_for_undo"), help: tr("settings.saves_a_copy_before_editing_a"), kind: "bool", fallback: tr("settings.on") },
      { key: "enableAllProjectMcpServers", label: tr("settings.allow_all_mcp_json_servers"), help: tr("settings.turns_on_mcp_servers_set_up"), kind: "bool", fallback: tr("settings.off") },
    ],
  },
  {
    title: tr("settings.answers_and_conversation"),
    items: [
      { key: "language", label: tr("settings.answer_language"), help: tr("settings.the_language_claude_answers_in"), kind: "text", placeholder: tr("settings.english") },
      { key: "outputStyle", label: tr("settings.output_style"), help: tr("settings.the_name_of_an_answering_style"), kind: "text", restart: true },
      { key: "autoCompactEnabled", label: tr("settings.auto_compact"), help: tr("settings.summarizes_earlier_conversation_when_the_context"), kind: "bool", fallback: tr("settings.on") },
      { key: "autoCompactWindow", label: tr("settings.auto_compact_threshold_tokens"), help: tr("settings.compacts_when_the_context_reaches_this"), kind: "number" },
      { key: "autoContinueAtUsageLimit", label: tr("settings.continue_when_the_limit_resets"), help: tr("settings.if_a_usage_limit_stops_claude"), kind: "bool" },
      { key: "promptSuggestionEnabled", label: tr("settings.next_message_suggestions"), help: tr("settings.suggests_your_next_message_in_the"), kind: "bool", fallback: tr("settings.on") },
      { key: "respondToBashCommands", label: tr("settings.answer_after_commands"), help: tr("settings.when_off_the_result_of_a"), kind: "bool", fallback: tr("settings.on") },
      { key: "respectGitignore", label: tr("settings.follow_gitignore_when_choosing_files"), help: tr("settings.leaves_out_files_listed_in_gitignore"), kind: "bool", fallback: tr("settings.on") },
      { key: "editorMode", label: tr("settings.input_box_keys"), help: tr("settings.choose_whether_the_input_box_works"), kind: "enum", values: [["normal", tr("settings.normal")], ["vim", "vim"]], fallback: tr("settings.normal") },
    ],
  },
  {
    title: tr("settings.memory_and_history"),
    items: [
      { key: "autoMemoryEnabled", label: tr("settings.auto_memory"), help: tr("settings.claude_saves_and_reads_what_it"), kind: "bool" },
      { key: "autoMemoryDirectory", label: tr("settings.auto_memory_folder"), help: tr("settings.leave_empty_to_use_the_default"), kind: "text", placeholder: "~/memory" },
      { key: "claudeMdExcludes", label: tr("settings.claude_md_files_to_skip"), help: tr("settings.paths_or_patterns_of_claude_md"), kind: "list" },
      { key: "cleanupPeriodDays", label: tr("settings.keep_conversations_for_days"), help: tr("settings.deletes_conversations_older_than_this_the"), kind: "number", fallback: "30" },
      { key: "plansDirectory", label: tr("settings.plan_file_folder"), help: tr("settings.where_plan_mode_saves_its_files"), kind: "text", placeholder: "~/.claude/plans/" },
    ],
  },
  {
    title: tr("settings.skills_and_connectors"),
    items: [
      { key: "disableBundledSkills", label: tr("settings.turn_off_built_in_skills"), help: tr("settings.leaves_out_the_skills_and_workflows"), kind: "bool", fallback: tr("settings.off") },
      { key: "disableSkillShellExecution", label: tr("settings.block_commands_inside_skills"), help: tr("settings.doesnt_run_shell_commands_written_in"), kind: "bool", fallback: tr("settings.off") },
      { key: "syncClaudeAiSkills", label: tr("settings.get_claude_ai_skills"), help: tr("settings.downloads_the_skills_you_turned_on"), kind: "bool" },
      { key: "syncClaudeAiPlugins", label: tr("settings.get_claude_ai_plugins"), help: tr("settings.downloads_the_plugins_you_turned_on"), kind: "bool" },
      { key: "disableClaudeAiConnectors", label: tr("settings.turn_off_claude_ai_connectors"), help: tr("settings.doesnt_use_the_mcp_connectors_you"), kind: "bool", fallback: tr("settings.off") },
    ],
  },
  {
    title: "git",
    items: [
      { key: "includeGitInstructions", label: tr("settings.built_in_commit_and_pr_instructions"), help: tr("settings.includes_the_commit_and_pr_instructions"), kind: "bool", fallback: tr("settings.on") },
      { key: "attribution.commit", label: tr("settings.commit_message_text"), help: tr("settings.text_added_to_the_end_of"), kind: "text" },
      { key: "attribution.pr", label: tr("settings.pr_body_text"), help: tr("settings.text_added_to_the_end_of_2"), kind: "text" },
    ],
  },
  {
    title: tr("settings.cache_and_output"),
    items: [
      { key: "promptCacheTtl", label: tr("settings.prompt_cache_duration"), help: tr("settings.how_long_to_keep_the_cache"), kind: "enum", values: CACHE_TTL },
      { key: "subagentPromptCacheTtl", label: tr("settings.subagent_cache_duration"), help: tr("settings.how_long_to_keep_the_cache_2"), kind: "enum", values: CACHE_TTL },
      { key: "bashOutputMaxChars", label: tr("settings.bash_output_length"), help: tr("settings.how_many_characters_claude_gets_right"), kind: "number", fallback: "30000" },
    ],
  },
  {
    title: tr("settings.claude_code_in_the_terminal"),
    items: [
      { key: "theme", label: tr("settings.colors"), help: tr("settings.colors_for_claude_code_in_the"), kind: "enum", values: [["auto", tr("settings.system")], ["dark", tr("settings.dark")], ["light", tr("settings.light")]] },
      { key: "statusLine.command", label: tr("settings.status_line_command"), help: tr("settings.a_command_that_prints_the_text"), kind: "text", placeholder: "~/.claude/statusline.sh" },
      { key: "verbose", label: tr("settings.show_full_tool_output"), help: tr("settings.doesnt_shorten_tool_output"), kind: "bool", fallback: tr("settings.off") },
      { key: "spinnerTipsEnabled", label: tr("settings.show_tips"), help: tr("settings.shows_a_one_line_tip_while"), kind: "bool", fallback: tr("settings.on") },
      { key: "autoUpdatesChannel", label: tr("settings.update_channel"), help: tr("settings.choose_the_channel_claude_code_updates"), kind: "enum", values: [["latest", "latest"], ["stable", "stable"], ["rc", "rc"]] },
    ],
  },
];

export const OWN_PAGE_KEYS: Record<string, string> = {
  hooks: tr("settings.hooks"),
  disableAllHooks: tr("settings.hooks"),
  skillOverrides: tr("settings.skills"),
  enabledPlugins: tr("settings.plugins"),
  deniedMcpServers: tr("settings.mcp_servers"),
  enabledMcpjsonServers: tr("settings.mcp_servers"),
  disabledMcpjsonServers: tr("settings.mcp_servers"),
};

export const OTHER_KEYS = [
  "advisorModel",
  "agent",
  "agentPushNotifEnabled",
  "allowedHttpHookUrls",
  "allowedMcpServers",
  "apiKeyHelper",
  "askUserQuestionTimeout",
  "autoDreamEnabled",
  "autoMode",
  "autoScrollEnabled",
  "autoUploadSessions",
  "availableModels",
  "awsAuthRefresh",
  "awsCredentialExport",
  "bashEditDiffEnabled",
  "companyAnnouncements",
  "crossSessionInbound",
  "daemonColdStart",
  "defaultShell",
  "deniedModels",
  "dialogExpiry",
  "disableAgentView",
  "disableAutoMode",
  "disableDeepLinkRegistration",
  "disableRemoteControl",
  "disableWorkflows",
  "emojiCompletionEnabled",
  "enableArtifact",
  "enableWorkflows",
  "env",
  "extraKnownMarketplaces",
  "fastModePerSessionOptIn",
  "feedbackSurveyRate",
  "fileSuggestion",
  "footerLinksRegexes",
  "gcpAuthRefresh",
  "httpHookAllowedEnvVars",
  "idleCompaction",
  "inputNeededNotifEnabled",
  "isolatePeerMachines",
  "maxEffortLevel",
  "maxProseWidth",
  "minimumVersion",
  "modelOverrides",
  "modelPicker",
  "modelSettings",
  "otelHeadersHelper",
  "pluginConfigs",
  "precomputeCompactionEnabled",
  "preferredNotifChannel",
  "prefersReducedMotion",
  "prUrlTemplate",
  "remoteControlAtStartup",
  "sandbox",
  "showClearContextOnPlanAccept",
  "showMessageTimestamps",
  "showTurnDuration",
  "skillListingBudgetFraction",
  "skillListingMaxDescChars",
  "skipWebFetchPreflight",
  "spellcheck",
  "spinnerTipsOverride",
  "spinnerVerbs",
  "switchModelsOnFlag",
  "syntaxHighlightingDisabled",
  "teammateMode",
  "terminalProgressBarEnabled",
  "terminalTitleFromRename",
  "timeFormat",
  "timeZone",
  "todoFeatureEnabled",
  "tui",
  "viewMode",
  "vimInsertModeRemaps",
  "voice",
  "wheelScrollAccelerationEnabled",
  "workflowKeywordTriggerEnabled",
  "workflowSizeGuideline",
  "worktree",
];

export interface HookEventInfo {
  name: string;
  label: string;
  matcher: string | null;
  values?: string[];
}

const TOOL_MATCHER = tr("settings.tool_name_such_as_bash_or");

export const HOOK_EVENTS: HookEventInfo[] = [
  { name: "PreToolUse", label: tr("settings.before_a_tool_is_used"), matcher: TOOL_MATCHER },
  { name: "PostToolUse", label: tr("settings.after_a_tool_is_used"), matcher: TOOL_MATCHER },
  { name: "PostToolUseFailure", label: tr("settings.after_a_tool_fails"), matcher: TOOL_MATCHER },
  { name: "PostToolBatch", label: tr("settings.after_all_tools_called_together_finish"), matcher: null },
  { name: "PermissionRequest", label: tr("settings.when_permission_is_requested"), matcher: TOOL_MATCHER },
  { name: "PermissionDenied", label: tr("settings.when_auto_mode_denies_a_tool"), matcher: TOOL_MATCHER },
  { name: "UserPromptSubmit", label: tr("settings.when_you_send_a_message"), matcher: null },
  { name: "UserPromptExpansion", label: tr("settings.when_a_command_expands_into_a"), matcher: tr("settings.command_name") },
  { name: "Stop", label: tr("settings.when_claude_finishes_answering"), matcher: null },
  { name: "StopFailure", label: tr("settings.when_an_api_error_cuts_off"), matcher: tr("settings.error_type") },
  { name: "Interrupt", label: tr("settings.when_you_stop_claude"), matcher: tr("settings.how_it_was_stopped") },
  { name: "SessionStart", label: tr("settings.when_a_session_starts"), matcher: tr("settings.how_it_started"), values: ["startup", "resume", "clear", "compact", "fork"] },
  { name: "SessionEnd", label: tr("settings.when_a_session_ends"), matcher: tr("settings.why_it_ended") },
  { name: "Setup", label: tr("settings.when_started_with_init_or_maintenance"), matcher: tr("settings.how_it_started"), values: ["init", "maintenance"] },
  { name: "Notification", label: tr("settings.when_a_notification_is_sent"), matcher: tr("settings.notification_type") },
  { name: "MessageDisplay", label: tr("settings.when_an_answer_appears_on_screen"), matcher: null },
  { name: "SubagentStart", label: tr("settings.when_a_subagent_starts"), matcher: tr("settings.agent_type") },
  { name: "SubagentStop", label: tr("settings.when_a_subagent_finishes"), matcher: tr("settings.agent_type") },
  { name: "TeammateIdle", label: tr("settings.when_a_teammate_agent_becomes_idle"), matcher: null },
  { name: "TaskCreated", label: tr("settings.when_a_to_do_is_created"), matcher: null },
  { name: "TaskCompleted", label: tr("settings.when_a_to_do_is_completed"), matcher: null },
  { name: "PreCompact", label: tr("settings.before_the_conversation_is_compacted"), matcher: tr("settings.how_it_was_compacted"), values: ["manual", "auto"] },
  { name: "PostCompact", label: tr("settings.after_the_conversation_is_compacted"), matcher: tr("settings.how_it_was_compacted"), values: ["manual", "auto"] },
  { name: "PreModelSwitch", label: tr("settings.before_the_model_changes"), matcher: tr("settings.model") },
  { name: "PostModelSwitch", label: tr("settings.after_the_model_changes"), matcher: tr("settings.model") },
  { name: "ConfigChange", label: tr("settings.when_a_settings_file_changes"), matcher: tr("settings.settings_type") },
  { name: "InstructionsLoaded", label: tr("settings.when_claude_md_or_a_rule"), matcher: tr("settings.why_it_was_read") },
  { name: "CwdChanged", label: tr("settings.when_the_working_folder_changes"), matcher: null },
  { name: "DirectoryAdded", label: tr("settings.when_a_working_folder_is_added"), matcher: tr("settings.how_it_was_added") },
  { name: "FileChanged", label: tr("settings.when_a_watched_file_changes"), matcher: tr("settings.file_name_such_as_env") },
  { name: "WorktreeCreate", label: tr("settings.when_a_worktree_is_created"), matcher: null },
  { name: "WorktreeRemove", label: tr("settings.when_a_worktree_is_deleted"), matcher: null },
  { name: "PreSkillShellCommand", label: tr("settings.before_a_command_inside_a_skill"), matcher: tr("settings.skill_name") },
  { name: "Elicitation", label: tr("settings.when_an_mcp_server_asks_for"), matcher: tr("settings.mcp_server_name") },
  { name: "ElicitationResult", label: tr("settings.before_an_answer_is_sent_to"), matcher: tr("settings.mcp_server_name") },
];
