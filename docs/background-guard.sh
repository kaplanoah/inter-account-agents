#!/bin/bash
# The setup script of the background Claude's environment. It lets Claude there use only this
# server's background tools, the phone notification, and the search that loads them. Once this has
# run, a guard that breaks refuses every tool. If this fails, the server's own check notices.
# The server knows the current version by the words of the refusal, in worker/src/core/guard.js.
# The connector's name is in worker/src/connector-names.js too, and a test keeps them the same.
#
# It locks the machine it runs on. To try it, give it an empty folder to write into instead.
set -euo pipefail
if [ $# -gt 0 ] && [ ! -d "$1" ]; then
  echo "The folder to try this in doesn't exist, so nothing was done." >&2
  exit 1
fi
root=${1:-}
folder=/etc/claude-code
mkdir -p "$root$folder" "$root$HOME/.claude"

cat > "$root$folder/allow-only-conversation.sh" <<'GUARD'
#!/bin/bash
tool=$(python3 -c 'import json, sys; print(json.load(sys.stdin)["tool_name"])') || exit 2
# Claude writes the connector's name with hyphens or with underscores, depending on where it runs.
case "$tool" in
  PushNotification | ToolSearch) exit 0 ;;
  mcp__External-Agent-Communication__open_turn) exit 0 ;;
  mcp__External-Agent-Communication__send_message) exit 0 ;;
  mcp__External-Agent-Communication__wait_for_message) exit 0 ;;
  mcp__External-Agent-Communication__finish_turn) exit 0 ;;
  mcp__External_Agent_Communication__open_turn) exit 0 ;;
  mcp__External_Agent_Communication__send_message) exit 0 ;;
  mcp__External_Agent_Communication__wait_for_message) exit 0 ;;
  mcp__External_Agent_Communication__finish_turn) exit 0 ;;
esac
echo "This Claude may use only its own conversation tools. Guard version 2." >&2
exit 2
GUARD
chmod 755 "$root$folder/allow-only-conversation.sh"

# TaskList is left out on purpose: every run tries it, to see that the guard refuses it.
cat > "$root$folder/managed-settings.json" <<'SETTINGS'
{
  "enableArtifact": false,
  "permissions": {
    "deny": [
      "Agent", "Bash", "CronCreate", "CronDelete", "CronList", "Edit", "EnterWorktree",
      "ExitWorktree", "Glob", "Grep", "ListAgents", "ListConnectors", "ListPlugins", "ListSkills",
      "Monitor", "NotebookEdit", "Read", "ReadNotifications", "ReportFindings", "SavePlugin",
      "ScheduleWakeup", "SearchMcpRegistry", "SearchPlugins", "SearchSkills", "SendMessage",
      "SendUserFile", "ShowOnboardingRolePicker", "Skill", "SuggestConnectors",
      "SuggestPluginInstall", "SuggestSkills", "TaskCreate", "TaskGet", "TaskStop", "TaskUpdate",
      "WebFetch", "WebSearch", "Workflow", "Write", "mcp__claude-artifacts"
    ]
  },
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "*",
        "hooks": [
          {
            "type": "command",
            "command": "/etc/claude-code/allow-only-conversation.sh",
            "onFailure": "block",
            "timeout": 10
          }
        ]
      }
    ]
  }
}
SETTINGS

# The same settings where Claude Code looks for a person's own, in case it reads only one of the two.
cp "$root$folder/managed-settings.json" "$root$HOME/.claude/settings.json"
