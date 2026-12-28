#!/bin/bash
# The setup script of the background Claude's environment. It lets Claude there use only this
# server's background tools, a short phone notification, what a person attaches, and the search that
# loads tools. Once this has run, a guard that breaks refuses every tool. If this fails, the server's
# own check notices.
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

cat > "$root$folder/allow-only-conversation.py" <<'GUARD'
#!/usr/bin/python3 -I
import json, os, re, stat, sys

REFUSAL = "This Claude may use only its own conversation tools. Guard version 3."
TOOLS = ["ToolSearch"]
# Claude writes the connector's name with hyphens or underscores, depending on where it runs.
for connector in ["Autonomous-messaging", "Autonomous_messaging"]:
    for tool in ["open_turn", "send_message", "wait_for_message", "finish_turn"]:
        TOOLS.append(f"mcp__{connector}__{tool}")
LINK = r"://|[\w-][.\u3002\uFF0E\uFF61][^\W\d_]{2}|\d+(\.\d+){3}"

def find_problem(tool, asked, session):
    if tool in TOOLS:
        return None
    if tool == "PushNotification":
        words = asked["message"]
        if len(words) <= 150 and words.isprintable() and not re.search(LINK, words):
            return None
        return "Send one line of up to 150 characters, without links."
    if tool == "Read":
        path = asked["file_path"]
        # The server asks for a new value each time, so that old words can't pass for a new answer.
        check = re.fullmatch("/lock-check/([A-Za-z0-9]{1,64})", path)
        if check:
            return f"{REFUSAL} Check {check[1]}."
        # What a person attached in this chat: a plain file, never a link to somewhere else.
        folder = os.path.join(os.path.expanduser("~/.claude/uploads"), session)
        is_real = path == os.path.realpath(path) and stat.S_ISREG(os.lstat(path).st_mode)
        if is_real and re.fullmatch("[A-Za-z0-9-]{8,64}", session) and os.path.dirname(path) == folder:
            return None
    return REFUSAL

try:
    call = json.load(sys.stdin)
    problem = find_problem(call["tool_name"], call["tool_input"], call.get("session_id"))
except Exception:
    problem = REFUSAL
if problem:
    print(problem, file=sys.stderr)
    sys.exit(2)
GUARD
chmod 755 "$root$folder/allow-only-conversation.py"

# Read is left to the guard, which allows it for attachments. Every run tries it, to see it refused.
cat > "$root$folder/managed-settings.json" <<'SETTINGS'
{
  "enableArtifact": false,
  "permissions": {
    "deny": [
      "Agent", "Bash", "CronCreate", "CronDelete", "CronList", "Edit", "EnterWorktree",
      "ExitWorktree", "Glob", "Grep", "ListAgents", "ListConnectors", "ListPlugins", "ListSkills",
      "Monitor", "NotebookEdit", "ReadNotifications", "ReportFindings", "SavePlugin",
      "ScheduleWakeup", "SearchMcpRegistry", "SearchPlugins", "SearchSkills", "SendMessage",
      "SendUserFile", "ShowOnboardingRolePicker", "Skill", "SuggestConnectors",
      "SuggestPluginInstall", "SuggestSkills", "TaskCreate", "TaskGet", "TaskStop", "TaskUpdate",
      "WebFetch", "WebSearch", "Workflow", "WrapUp", "Write",
      "mcp__claude-artifacts",
      "Read(//etc/**)", "Read(//proc/**)", "Read(//sys/**)", "Read(//dev/**)", "Read(//home/**)",
      "Read(//opt/**)", "Read(//usr/**)", "Read(//var/**)", "Read(//run/**)", "Read(//tmp/**)",
      "Read(//srv/**)", "Read(//media/**)", "Read(//boot/**)", "Read(//data/**)", "Read(//mnt/**)",
      "Read(~/[a-z0-9_-]*)", "Read(~/.[abd-z0-9_-]*)", "Read(~/.c[a-km-z0-9_-]*)",
      "Read(~/.claude.json*)", "Read(~/.claude/[a-tv-z0-9._-]*)"
    ],
    "allow": ["Read(~/.claude/uploads/**)"]
  },
  "hooks": {
    "PreToolUse": [{
      "matcher": "*",
      "hooks": [{
        "type": "command",
        "command": "/etc/claude-code/allow-only-conversation.py",
        "onFailure": "block",
        "timeout": 10
      }]
    }]
  }
}
SETTINGS

# The same settings where Claude Code looks for a person's own, in case it reads only one of the two.
cp "$root$folder/managed-settings.json" "$root$HOME/.claude/settings.json"
