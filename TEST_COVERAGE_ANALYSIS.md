# Test Coverage Analysis: Claude Code

**Date:** 2026-03-01
**Version analyzed:** 2.1.42
**Analyst:** Claude (automated analysis of bundled distribution)

---

## Executive Summary

This document analyses the functional surface area of Claude Code and identifies subsystems
where test coverage is likely insufficient or where the risk of regressions is highest.
Because Claude Code is distributed as a compiled bundle, coverage metrics are unavailable
directly; instead this analysis is based on:

- Inspection of the bundled `cli.js` to enumerate subsystems, event names, and error paths.
- Identification of high-complexity, high-risk, or user-facing areas.
- Known patterns of defects in similar CLI / AI-agent tooling.

Each section names the subsystem, describes what it does, lists the specific gaps observed,
and proposes concrete test scenarios to add.

---

## 1. Tool Execution Engine

### What it does
Orchestrates invocation of all built-in and MCP-provided tools
(`BashTool`, `FileReadTool`, `FileEditTool`, `FileWriteTool`, `AgentOutputTool`,
`ListMcpResourcesTool`, `ReadMcpResourceTool`, `WebSearchTool`, `NotebookEdit`).
Manages streaming tool-use blocks, in-progress IDs, and the `diffTool` output.

### Observed gaps

| Gap | Risk |
|-----|------|
| No tests for partial / interrupted tool-use streams | High – corrupted output silently accepted |
| Error path when tool output exceeds buffer not covered | Medium |
| Concurrent tool invocations (agent sub-tasks) race conditions | High |
| `diffTool` rendering when edits span thousands of lines | Medium |
| Tool cancellation mid-stream leaves state inconsistent | High |

### Proposed tests

```
1. Stream a tool_use block, then drop the connection mid-stream.
   Assert the engine surfaces a clear error and does not commit partial output.

2. Start two overlapping BashTool invocations in the same session.
   Assert inProgressToolUseIDs is correct throughout and output is correctly attributed.

3. FileEditTool applied to a file that was deleted between read and write.
   Assert the error is surfaced to the user rather than silently ignored.

4. NotebookEdit on a malformed .ipynb file.
   Assert validation catches the problem before any write occurs.

5. Tool returns a response > 1 MB.
   Assert truncation logic fires and truncation is visible in the conversation.
```

---

## 2. Permission System

### What it does
Decides whether a tool call may proceed, prompts the user when permission is ambiguous,
enforces `--dangerously-skip-permissions`, `bypassPermissions`, and policy-restricted
(`allowManagedPermissionRulesOnly`) modes.  Key identifiers: `PermissionRequest`,
`PermissionSync`, `checkPermissions`, `ClearPermissions`, `PermissionDeniedError`.

### Observed gaps

| Gap | Risk |
|-----|------|
| Bypass flag interaction with MCP tool permissions | High – security boundary |
| `allowManagedPermissionRulesOnly` enforcement completeness | High |
| Race between permission grant and tool execution | Medium |
| `PermissionDeniedError` propagation to UI layer | Medium |
| Policy-restricted mode does not fall through to user prompt | High |

### Proposed tests

```
1. Run a BashTool call with bypassPermissions=true.
   Assert permission prompt is never shown even for dangerous commands.

2. Run a BashTool call with allowManagedPermissionRulesOnly=true and no policy rule.
   Assert PermissionDeniedError is raised, not a user prompt.

3. Approve a permission for tool X then immediately revoke it.
   Assert that a queued tool-X call that starts 1 ms later is denied.

4. MCP tool requires permission but the MCPCliPermissionRequest payload is malformed.
   Assert the engine rejects the tool call with a clear error, not a crash.

5. --dangerously-skip-permissions is passed via environment variable, not CLI flag.
   Assert it is not honored (env var should not be an escalation path).
```

---

## 3. Hooks Lifecycle System

### What it does
Fires shell scripts or MCP endpoints at lifecycle points:
`SessionStart`, `SessionEnd`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`,
`SubagentStart`, `SubagentStop`, `UserPromptSubmit`, `PreCompact`, `TaskCompleted`,
`TeammateIdle`.  A hook returning a non-zero exit code can block continuation.

### Observed gaps

| Gap | Risk |
|-----|------|
| Hook timeout / hanging process not killed | High – hangs CLI indefinitely |
| `PostToolUseFailure` not fired when tool crashes (vs. returns error) | High |
| Hook stdout/stderr interleaved with tool output | Medium |
| `hookSpecificOutput` field ignored on some hook types | Low |
| Hook errors during `SessionEnd` swallowed silently | Medium |
| `PreCompact` hook that modifies conversation not validated | High |

### Proposed tests

```
1. Register a PreToolUse hook that sleeps for 60 seconds.
   Assert the hook is killed after the configured timeout and the tool is blocked.

2. BashTool crashes with SIGSEGV (simulated).
   Assert PostToolUseFailure fires with the correct metadata, not PostToolUse.

3. SessionStart hook exits 1 (blocking error).
   Assert the session fails to start with a user-visible error message.

4. PreCompact hook modifies the conversation summary to be empty.
   Assert the compaction engine detects and rejects the invalid summary.

5. Hook command references an executable that does not exist.
   Assert a clear "hook not found" error is raised rather than a silent no-op.

6. Two hooks registered for the same event; the first exits 1.
   Assert the second hook is not run and the blocking error is propagated.
```

---

## 4. Context Compaction (Summarization)

### What it does
When the conversation approaches the model's context window, automatically summarizes
old turns into a compact representation, using a dedicated "compaction agent".
Key strings: `Compacting conversation`, `compact_boundary`, `compaction_reminder`,
`context_window_size`, `PreCompact`.

### Observed gaps

| Gap | Risk |
|-----|------|
| Compaction agent produces empty or trivially short summary | High – context lost |
| `context_window_size` reported incorrectly for Bedrock models | Medium |
| Compaction interrupted by network error leaves conversation in inconsistent state | High |
| `/rewind` after compaction does not fully restore prior state | High |
| Compaction triggered when context is not actually near limit | Low |

### Proposed tests

```
1. Fill a conversation to 95 % of the context window.
   Assert compaction is triggered, the summary is non-empty, and the session continues.

2. Simulate a network failure mid-compaction.
   Assert "Compaction interrupted" message is shown and the original conversation is intact.

3. Compaction agent returns a summary that is longer than the original context.
   Assert the engine falls back or errors gracefully.

4. Run /rewind immediately after compaction completes.
   Assert the conversation is rewound to the pre-compaction checkpoint.

5. Use a Bedrock model with a non-standard context_window_size.
   Assert compaction threshold is computed from the model's actual limit, not a hardcoded default.
```

---

## 5. MCP (Model Context Protocol)

### What it does
Connects to external MCP servers, exposes their tools to the model, handles
`ListMcpResourcesTool`, `ReadMcpResourceTool`, protocol negotiation, and permission
requests specific to MCP (`MCPCliPermissionRequest`).

### Observed gaps

| Gap | Risk |
|-----|------|
| MCP server disconnects mid-session | High |
| Malformed MCP tool schema causes crash | High |
| MCP tool name collides with built-in tool name | High |
| MCP resource read returns binary data | Medium |
| MCP server restarted during tool call | High |

### Proposed tests

```
1. MCP server closes the WebSocket after tool list is fetched.
   Assert the missing tools are removed from the model's available tools without crashing.

2. MCP server advertises a tool with a JSON Schema that has a circular reference.
   Assert the schema validator rejects it with a clear error.

3. MCP tool named "bash" is registered.
   Assert it does not shadow the built-in BashTool; a disambiguation strategy is applied.

4. ReadMcpResource returns a binary blob (e.g., a PNG).
   Assert it is base64-encoded or gracefully rejected rather than inserted as raw bytes.

5. MCP server is restarted while a call to it is in-flight.
   Assert the in-flight call receives a clear error and the session reconnects.
```

---

## 6. Bash / Shell Execution

### What it does
Executes shell commands via `BashTool`, captures stdout/stderr, manages timeouts,
handles background processes, and logs commands to `~/.claude/bash-command-log.txt`.

### Observed gaps

| Gap | Risk |
|-----|------|
| Commands that spawn background daemons that outlive the tool call | High |
| Very long-running commands without timeout | High |
| Commands that write to `/dev/tty` bypassing capture | Medium |
| `$BASHPID != $$` guard for subshell detection edge cases | Medium |
| Command log file grows without bound | Low |
| Windows `CLAUDE_CODE_GIT_BASH_PATH` fallback untested on Linux | Low |

### Proposed tests

```
1. Run `sleep infinity &` via BashTool.
   Assert the background process is tracked and killed when the session ends.

2. Run a command that produces 100 MB of stdout.
   Assert it is truncated at the documented limit and not buffered entirely in memory.

3. Execute a command that exceeds the timeout.
   Assert the process is killed and the user sees a clear timeout message.

4. Run a command that reads from /dev/tty (interactive).
   Assert BashTool rejects it or returns a clear "cannot use interactive commands" error.

5. Run 1 000 short commands sequentially.
   Assert the command log does not grow unboundedly (rotation or size cap applies).
```

---

## 7. File Operations

### What it does
`FileReadTool`, `FileEditTool`, and `FileWriteTool` implement reading, editing
(applying unified diffs or exact-string replacements), and writing files.
Also handles images and Jupyter notebooks.

### Observed gaps

| Gap | Risk |
|-----|------|
| `old_string` not unique in file – replacement ambiguity | High – wrong edit applied |
| File edited by another process between read and write | Medium |
| Symlink traversal outside project root | High – security |
| Large binary files read as text | Medium |
| FileEditTool applied to a read-only file | Medium |
| FileWriteTool overwrites a file that was never read | Medium |

### Proposed tests

```
1. FileEditTool with an old_string that appears three times in the file.
   Assert the tool rejects the edit with "not unique" rather than applying all occurrences.

2. Read a file, then have another process modify it, then apply an edit.
   Assert the tool detects the stale read (e.g., via mtime check) and errors.

3. FileReadTool targeting a symlink that points outside the project directory.
   Assert it is denied by path traversal checks.

4. FileReadTool on a 50 MB binary file.
   Assert it returns a truncation notice rather than sending the raw bytes to the model.

5. FileWriteTool called without a prior FileReadTool call on that path.
   Assert it raises an error per the documented invariant.
```

---

## 8. Configuration & Settings

### What it does
Reads and writes `~/.claude/settings.json` and project-level `CLAUDE.md` files,
manages model selection (`ModelPicker`), theme (`ThemePicker`), and environment
variables that affect behaviour.

### Observed gaps

| Gap | Risk |
|-----|------|
| Settings file corrupt / invalid JSON | High – silent fallback may apply wrong defaults |
| Unknown settings keys not warned about | Low |
| CLAUDE.md instructions conflict with system prompt | Medium |
| `ModelPicker` selects a model that is unavailable in the current region | Medium |
| Settings migration between major versions | Medium |

### Proposed tests

```
1. Start a session with a settings.json containing invalid JSON.
   Assert the error is surfaced clearly and safe defaults are applied.

2. CLAUDE.md contains an instruction that contradicts a built-in system prompt rule.
   Assert the conflict resolution is deterministic and documented.

3. ModelPicker selects claude-opus-4-6 but the API key only has access to Haiku.
   Assert a clear "model not available" error rather than a cryptic API error.

4. Settings file contains an unrecognised key.
   Assert a warning is logged rather than silent acceptance or a crash.

5. Upgrade from settings schema v1 to v2.
   Assert migration runs exactly once and the resulting file is valid.
```

---

## 9. Authentication & Credential Management

### What it does
Handles Anthropic API key auth, AWS Bedrock (`BedrockClient`, `CognitoIdentityClient`,
`AssumeRoleWithWebIdentity`), and credential refresh.

### Observed gaps

| Gap | Risk |
|-----|------|
| Expired Bedrock STS tokens not refreshed before tool call | High |
| API key stored in plaintext in logs | High – security |
| `AccessDeniedException` from Bedrock not retried with refresh | Medium |
| Credential rotation mid-session | Medium |

### Proposed tests

```
1. Bedrock session token expires during a multi-turn conversation.
   Assert the token is refreshed transparently and the conversation continues.

2. API key is logged at DEBUG level.
   Assert no credential material appears in any log output.

3. Bedrock returns AccessDeniedException.
   Assert the client attempts a credential refresh before surfacing the error.

4. API key is rotated (old key invalidated) while a request is in-flight.
   Assert the in-flight request fails gracefully and the next request uses the new key.
```

---

## 10. Streaming Response Handling

### What it does
Processes streaming SSE events from the Anthropic API, including `content_block`,
`delta`, and `message` events.  Manages real-time rendering of partial tokens.

### Observed gaps

| Gap | Risk |
|-----|------|
| Dropped SSE event leaves `content_block` open | High |
| Out-of-order delta events | Medium |
| Very rapid token stream causes UI to freeze | Medium |
| Reconnection after network blip replays already-rendered content | High |

### Proposed tests

```
1. Inject a stream that omits the content_block_stop event.
   Assert the engine closes the block on message_stop and does not hang.

2. Deliver delta events out of order (swap index 3 and 4).
   Assert either correct reordering or a clear error – never silently wrong output.

3. Stream 10 000 tokens per second (stress test).
   Assert the UI remains responsive (no dropped frames > 100 ms).

4. Simulate a 5-second network gap mid-stream, then resume.
   Assert already-rendered tokens are not duplicated in the output.
```

---

## 11. Agent / Subagent System

### What it does
Runs nested agent calls (`SubagentStart`, `SubagentStop`, `AgentOutputTool`),
manages agent isolation, and coordinates the swarm permission poller
(`SwarmPermissionPoller`).

### Observed gaps

| Gap | Risk |
|-----|------|
| Subagent inherits parent's tool permissions unintentionally | High – security |
| Subagent context window not isolated from parent | High |
| `SubagentStop` not fired when subagent is killed externally | Medium |
| Cost attribution across parent/subagent sessions | Medium |

### Proposed tests

```
1. Launch a subagent with a restricted tool list.
   Assert the subagent cannot invoke tools not on its allow-list.

2. Fill the parent's context to 90 %, then launch a subagent.
   Assert the subagent starts with a fresh context, not the parent's.

3. Kill the subagent process externally (SIGKILL).
   Assert SubagentStop fires (or a timeout-based cleanup fires) in the parent.

4. Run a subagent that uses 100 000 tokens.
   Assert those tokens are correctly attributed to the subagent in cost reporting.
```

---

## 12. Cost & Token Tracking

### What it does
Tracks input/output/cache token counts and computes cost per session.
Key identifiers: `context_window_size`, `latestVersion`, cache-related fields.

### Observed gaps

| Gap | Risk |
|-----|------|
| Cache hit/miss tokens counted incorrectly for cost | Medium |
| Cost computation does not account for Bedrock pricing differences | Medium |
| Token count overflows for very long sessions | Low |
| Cost display rounds incorrectly for sub-cent amounts | Low |

### Proposed tests

```
1. Send a request where all input tokens are cache hits.
   Assert cost reflects cache-read pricing, not full input pricing.

2. Run a session via Bedrock.
   Assert costs are computed with Bedrock's pricing, not Anthropic Direct's.

3. Run a session that accumulates 10 M tokens.
   Assert token counts remain accurate (no integer overflow / truncation).
```

---

## 13. IDE / Editor Integrations

### What it does
Detects and integrates with JetBrains, WezTerm, WarpTerminal, and other environments.
Provides native messaging hosts for browser extensions.

### Observed gaps

| Gap | Risk |
|-----|------|
| IDE detection falls back incorrectly in CI environments | Medium |
| Native messaging host protocol version mismatch | Medium |
| JetBrains plugin sends unexpected message format | Medium |

### Proposed tests

```
1. Run with JETBRAINS_REMOTE_DEV=1 but no JetBrains process present.
   Assert detection returns false without crashing.

2. Send a native messaging message with an unsupported version field.
   Assert the host responds with a version-mismatch error, not a crash.
```

---

## Priority Matrix

| Priority | Subsystem | Reason |
|----------|-----------|--------|
| **P0** | Permission System | Security boundary; bypass bugs are critical |
| **P0** | Tool Execution – concurrency | Race conditions produce incorrect or dangerous output |
| **P0** | File Operations – symlink traversal | Security: path escape from project root |
| **P1** | Hooks – timeout / kill | Hangs the CLI; very user-visible |
| **P1** | Context Compaction – network failure | Data loss risk |
| **P1** | MCP – schema validation | Crashes on bad third-party servers |
| **P1** | Streaming – dropped events | Corrupted output |
| **P2** | Bash – background daemons | Resource leak |
| **P2** | Auth – token refresh | Session disruption |
| **P2** | Subagent – permission isolation | Security |
| **P3** | Configuration – corrupt settings | Poor UX, safe defaults mitigate |
| **P3** | Cost/token tracking | Accuracy matters but not safety-critical |
| **P3** | IDE integrations | Narrow audience per integration |

---

## Recommended Next Steps

1. **Introduce an integration test harness** that can inject fake API streams, MCP
   servers, and hook scripts, allowing end-to-end scenario tests without network
   dependency.

2. **Add property-based tests** (e.g., fast-check) for the permission rule evaluator
   and the `FileEditTool` uniqueness checker, as these have complex logic over
   string inputs.

3. **Instrument the permission decision path** with structured logging so that
   coverage gaps can be detected from production telemetry (with user consent).

4. **Create a "chaos" test mode** that randomly drops SSE events, kills subagents,
   and introduces file-system races to surface concurrency and resilience bugs.

5. **Establish coverage thresholds** for the permission, hook, and tool-execution
   modules (target ≥ 90 % branch coverage) and fail CI if they regress.
