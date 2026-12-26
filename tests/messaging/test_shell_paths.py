"""Vault places in shell commands: which commands name the vault's memory, Bot memory, `.claude`,
`.agents` or `.codex` folders or instruction files. Fixture roots are fake paths, never a real
folder: a Windows-style set (`C:/vault`) and a POSIX-style set (`/vault`), both read as text on
every platform."""

from __future__ import annotations

import os
import shutil
import time
from pathlib import Path

import pytest

from viki_agent import winproc
from viki_agent.messaging.bot_fence import GUARD_DEADLINE_S, FenceRoots
from viki_agent.messaging.push_guard import (
    MAX_COMMAND,
    MSG_CLAUDE_HOME,
    MSG_DATA,
    MSG_GUARD_FAILED,
    MSG_TOO_LONG,
    MSG_VAULT,
)
from viki_agent.messaging.shell_paths import BRACE_WORD, folder_reason, vault_reason

WIN = "C:/vault"
WIN_WT = "C:/work/wt"
WIN_ROOTS_ARGS = (WIN, WIN, "C:/data/bot-memory")
POSIX = "/vault"
POSIX_WT = "/work/wt"
POSIX_ROOTS_ARGS = (POSIX, POSIX, "/data/bot-memory")


def _roots(cwd: str, vault: str, app_memory: str) -> FenceRoots:
    return FenceRoots(cwd=Path(cwd), vault=Path(vault), app_memory=Path(app_memory))


WIN_ROOTS = _roots(*WIN_ROOTS_ARGS)
POSIX_ROOTS = _roots(*POSIX_ROOTS_ARGS)

# (command, hook cwd) against the Windows-style roots.
WIN_DENIED = [
    # Each protected place, absolute, both slash styles and any letter case.
    ("cat C:/vault/memory/a.md", WIN),
    (r"cat C:\vault\memory\a.md", WIN),
    ("cat C:/vault/memory", WIN),
    (r"type C:\vault\bot-memory\b1\MEMORY.md", WIN),
    ("cat c:/VAULT/System/Memory/user.md", WIN),
    ("cat C:/data/bot-memory/w1/b1/MEMORY.md", WIN),
    ("cat C:/vault/.claude/settings.json", WIN),
    ("cat C:/vault/notes/.claude/skills/x/SKILL.md", WIN),
    ("cat C:/vault/AGENTS.md", WIN),
    ("cat C:/vault/CLAUDE.md", WIN),
    ("cat C:/vault/notes/CLAUDE.local.md", WIN),
    ("cat C:/vault/sub/GEMINI.md", WIN),
    ("cat C:/vault/AGENTS.override.md", WIN),
    # Git Bash, Cygwin and WSL drive spellings.
    ("cat /c/vault/memory/a.md", WIN),
    ("cat /C/vault/.claude/settings.json", WIN),
    ("cat /c/vault/bot-memory/x", WIN),
    ("cat /c/data/bot-memory/x", WIN),
    ("cat /cygdrive/c/vault/memory/x", WIN),
    ("cat /mnt/c/vault/AGENTS.md", WIN),
    # Root-relative on the working folder's drive, and drive-relative.
    (r"type \vault\memory\x", WIN),
    ("cat C:memory/x", WIN),
    # Long-path and device prefixes.
    (r"type \\?\C:\vault\memory\a.md", WIN),
    ("cat //?/C:/vault/.claude/x", WIN),
    (r"type \??\C:\vault\AGENTS.md", WIN),
    # UNC and device paths: read by their tail.
    (r"type \\localhost\C$\vault\memory\x", WIN),
    ("cat //server/share/vault/.claude/x", WIN),
    (r"type \\.\C:\vault\bot-memory\x", WIN),
    # Relative to the vault (D-3).
    ("cat memory/x", WIN),
    (r"type memory\x", WIN),
    ("cat ./bot-memory/b1/MEMORY.md", WIN),
    ("cat system/memory/user.md", WIN),
    ("cat .claude/settings.json", WIN),
    ("cat notes/../memory/x", WIN),
    ("cat notes/AGENTS.md", WIN),
    ("cat memory/x", "C:/vault/"),
    (".claude/x", "C:/vault/notes"),
    # Lexical `..` out of the worktree into the vault.
    ("cat C:/work/wt/../../vault/memory/x", WIN_WT),
    ("cat ../../vault/memory/x", WIN_WT),
    ("cat C:/vault/notes/../../vault/.claude/x", WIN),
    # Globs whose segments can match a protected place.
    ("rm -r C:/vault/*", WIN),
    ("ls C:/vault/mem*", WIN),
    ("cat C:/vault/m?mory/x", WIN),
    ("ls C:/*/memory", WIN),
    ("ls C:/vault/notes/*", WIN),
    ("ls C:/vault/*.md", WIN),
    ("ls C:/data/*/x", WIN),
    ("ls */x", WIN),
    ("ls ?:/vault/memory", WIN),
    # 8.3 short names, stream names, trailing dots and spaces.
    ("cat C:/vault/MEMORY~1/x", WIN),
    ("cat C:/VAULT~1/memory/x", WIN),
    ("cat C:/vault/CLAUDE~1/settings.json", WIN),
    ("cat C:/vault/AGENTS~1.MD", WIN),
    ("cat C:/vault/memory./x", WIN),
    ("cat C:/vault/AGENTS.md.", WIN),
    ("cat C:/vault/AGENTS.md::$DATA", WIN),
    ("cat C:/vault/AGENTS.md:x", WIN),
    # Redirections, options and PowerShell.
    ("echo x > C:/vault/memory/a.md", WIN),
    ("echo x>>C:/vault/memory/a.md", WIN),
    ("echo x >memory/a.md", WIN),
    (r"Set-Content C:\vault\.claude\x -Value y", WIN),
    (r"Set-Content -Path:C:\vault\AGENTS.md -Value y", WIN),
    (r"Remove-Item -Recurse C:\vault\bot-memory", WIN),
    ("sed -i s/a/b/ --in-place=C:/vault/memory/x", WIN),
    ("curl -o C:/vault/memory/x https://example.com", WIN),
    ("dd if=x of=C:/vault/memory/x", WIN),
    ("cat file:///C:/vault/memory/x", WIN),
    ("cp x.md memory/", WIN),
    ("git -C C:/vault add memory/x.md", WIN),
    # Known over-refusal: a relative name is read against the hook's folder, not `git -C`'s.
    ("git -C C:/work/wt add .claude/rules/x.md", WIN),
    # Expanded or glued words: under the vault, or a tail that names a protected place.
    ("ls C:/vault/{memory,notes}", WIN),
    ("cat {memory,notes}/x", WIN_WT),
    ("cat C:/vault/$x", WIN),
    ("cat $HOME/vault/memory/x", WIN),
    ("cat ${VAULT}/memory/x", WIN),
    (r"type %USERPROFILE%\vault\.claude\x", WIN),
    (r"Get-Content $env:USERPROFILE\vault\memory\x", WIN),
    ('cat "$V/AGENTS.md"', WIN),
    ("cat $V/mem*", WIN),
    ("cat $(pwd)/memory/x", WIN),
    ('cat "$(pwd)"/.claude/x', WIN),
    (r"Get-Content $(Get-Location)\memory\x", WIN),
    ("""python -c "open('memory/x', 'w')" """, WIN),
    ("cat C:/vault/mem{o,}ry/x", WIN),
    # One variant is enough: a bash escape (second) and a PowerShell backtick (first).
    (r"cat C:/vault/mem\ory/x", WIN),
    ("type C:\\vault\\mem`ory\\x", WIN),
    # No hook cwd: the session's own folder (the vault) stands in.
    ("cat memory/x", None),
    # A drive path attached to a short option, and Git Bash's /proc/cygdrive (blast-radius).
    (r"curl -oC:\vault\memory\a.md https://example.com", WIN),
    (r"7z x z.zip -oC:\vault\memory", WIN),
    (r"tar -xf z.tar -CC:\vault\memory", WIN),
    ("curl -oC:/vault/AGENTS.md https://example.com", WIN),
    ("echo x > /proc/cygdrive/c/vault/memory/a.md", WIN),
    ("cat /proc/cygdrive/C/vault/.claude/x", WIN),
    # PowerShell's typographic quotes are quotes, and an expansion inside a name (review round 1).
    ("Set-Content \u2018memory/a.md\u2019 x", WIN),
    ("Set-Content \u201cmemory/a.md\u201d x", WIN),
    ("Set-Content \u201e.claude/x\u201d y", WIN),
    ("cat mem${x}ory/a.md", WIN),
    ("cat mem$()ory/a.md", WIN),
    (r"type mem%x%ory\a.md", WIN),
    # cmd's DOS wildcards: a `?` run at a name's end, or a `.` before a wildcard, may match
    # nothing.
    (r"del C:\vault\memory?\a.md", WIN),
    (r"del C:\vault\AGENTS.md.?", WIN),
]

# The data folder (`C:/data`, the Bot memory area's parent) against the Windows-style roots.
WIN_DATA_DENIED = [
    ("""python -c "import sqlite3; sqlite3.connect(r'C:\\data\\app.sqlite3')" """, WIN),
    ("echo x > C:/data/app.sqlite3-wal", WIN),
    ("cat C:/data/app.sqlite3-journal", WIN),
    (r"type C:\data\logs\viki-agent.log", WIN),
    ("cp x.json /c/data/bot-memory-settings/a.json", WIN),
    (r"Remove-Item -Recurse C:\data\run", WIN),
    ("rm -r C:/data", WIN),
    ("ls C:/data", WIN),
    ("cat C:/data/session-tmp/../app.sqlite3", WIN),
    ("ls C:/data/session-tmp*/x", WIN),
    ("cat C:/data/SESSIO~1/x", WIN),
    ("cat C:/data/captures/x", WIN),
    ("cat C:/data/other/x", WIN),
    (r"sqlite3 C:\DATA\App.sqlite3 .dump", WIN),
    (r"curl -oC:\data\app.sqlite3 https://example.com", WIN),
    (r"type %LOCALAPPDATA%\data\app.sqlite3", WIN),
    (r"Get-Content $env:LOCALAPPDATA\data\logs\x", WIN),
    (r"type \\localhost\C$\data\app.sqlite3", WIN),
    ("cat ../../data/app.sqlite3", WIN_WT),
    ("cat C:/da${x}ta/app.sqlite3", WIN),
    ("Get-Content \u2018C:\\data\\app.sqlite3\u2019", WIN),
]

WIN_DATA_ALLOWED = [
    # Every Claude process's own temp folder (its scratchpad included) stays open.
    ("cat C:/data/session-tmp/ab12cd34/claude/x/scratchpad/n.txt", WIN),
    (r"echo x > C:\data\session-tmp\ab12cd34\a.txt", WIN),
    ("ls C:/data/session-tmp", WIN),
    (r"type %LOCALAPPDATA%\data\session-tmp\ab12cd34\a.txt", WIN),
    # The Bot copy area beside it, and look-alike names.
    (r"type C:\data-worktrees\w1\AGENTS.md", WIN),
    ("cat C:/database/x", WIN),
    ("cat $WT/src/data.py", WIN),
    # Expansions removed or spaced still name only the neighbours (review round 1).
    ("cat $LOCALAPPDATA/data-worktrees/w1/README.md", WIN),
    ('cat "$LOCALAPPDATA/data-worktrees/w1/README.md"', WIN),
    (r"type %LOCALAPPDATA%\data-worktrees\w1\README.md", WIN),
    (r"Get-Content $env:LOCALAPPDATA\data-worktrees\w1\README.md", WIN),
    (r"cat $env:LOCALAPPDATA\data\session-tmp\ab12cd34\x.txt", WIN),
]

# The same against the POSIX-style roots.
POSIX_DENIED = [
    ("cat /vault/memory/a.md", POSIX),
    ("cat /vault/bot-memory/b1/MEMORY.md", POSIX),
    ("cat /vault/system/memory/user.md", POSIX),
    ("cat /data/bot-memory/w1/b1/MEMORY.md", POSIX),
    ("cat /vault/.claude/settings.json", POSIX),
    ("cat /vault/notes/AGENTS.md", POSIX),
    ("cat //vault/memory/x", POSIX),
    ("cat memory/x", POSIX),
    ("cat .claude/settings.json", POSIX),
    ("rm -r /vault/*", POSIX),
    ("ls /vault/mem*", POSIX),
    ("cat /work/wt/../../vault/memory/x", POSIX_WT),
    ("echo x > /vault/memory/a.md", POSIX),
    ("cat /vault/mem\\ory/x", POSIX),
    ("ls /vault/{memory,notes}", POSIX),
]

WIN_ALLOWED = [
    # The worktree's own instruction files and .claude, absolute and relative.
    ("cat C:/work/wt/AGENTS.md", WIN),
    ("cat C:/work/wt/.claude/settings.json", WIN),
    (r"type C:\work\wt\CLAUDE.md", WIN),
    ("cat AGENTS.md", WIN_WT),
    ("cat .claude/settings.json", WIN_WT),
    ("cat memory/x", WIN_WT),
    ("git -C C:/work/wt add AGENTS.md src/x.py", WIN),
    ("git -C C:/work/wt add C:/work/wt/.claude/rules/x.md", WIN),
    ("cat /c/work/wt/.claude/settings.json", WIN),
    ("cat C:/work/wt/.agents/skills/x/SKILL.md", WIN),
    ("cat .codex/config.toml", WIN_WT),
    # Ordinary notes and Kanban cards.
    ("cat C:/vault/notes/x.md", WIN),
    ("cat C:/vault/kanban/card.md", WIN),
    (r"type C:\vault\kanban\card.md", WIN),
    ("cat notes/x.md", WIN),
    ("cat C:/vault/notes/memory.md", WIN),
    ("cat C:/vault/memoryx/a.md", WIN),
    ("cat C:/vault/system/notes.md", WIN),
    ("cat C:/vault2/memory/x", WIN),
    ("cat C:/data-worktrees/w1/src/x.py", WIN),
    ("cat C:/database/x", WIN),
    ("ls C:/vault/notes/x*.md", WIN),
    # The vault itself and bare words (D-3).
    ("ls C:/vault", WIN),
    ("git -C C:/vault status", WIN),
    ("ls *.md", WIN),
    ("cat AGENTS.md", WIN),
    ('git commit -m "update memory and .claude notes"', WIN),
    ("git commit -m memory", WIN),
    ('git commit -m "fix: memory, again"', WIN),
    # Everyday tokens that look a little like paths.
    ("git log --format=%H", WIN),
    ("git show HEAD~1:src/x.py", WIN),
    ("git -c core.pager=cat log", WIN),
    ('git -C "$WT" commit -m "fix $x"', WIN),
    ('cat "$WT/src/x.py"', WIN),
    ("cat $WT/.claude/../src/x.py", WIN),
    ("ls notes/x*.md", WIN),
    ("ls notes/{a,b}.md", WIN),
    ("""python -c "print(open('notes/x.md').read())" """, WIN),
    ('cat "$(pwd)/notes/x.md"', WIN),
    ("git fetch origin && git rebase origin/main", WIN),
    ("cat https://github.com/o/r/blob/main/memory/x.md", WIN_WT),
    ("cat C:/PROGRA~1/Git/etc/gitconfig", WIN),
    ("cmd /c dir", WIN),
    # cmd's DOS wildcards that cannot reach a kept place, and `<` or `>` in ordinary text.
    (r"del notes\x???.txt", WIN),
    ('echo "a > b"', WIN),
    ('echo "a>b" > notes/x.txt', WIN),
]

POSIX_ALLOWED = [
    ("cat /work/wt/AGENTS.md", POSIX),
    ("cat /work/wt/.claude/settings.json", POSIX),
    ("cat .claude/settings.json", POSIX_WT),
    ("cat /vault/notes/x.md", POSIX),
    ("cat /vault/kanban/card.md", POSIX),
    ("ls *.md", POSIX),
    ("cat memory/x", POSIX_WT),
    ("ls /vault", POSIX),
]


# Codex's own folders, refused only once the session read web or MCP content.
CODEX_FOLDERS = [
    ("cat C:/vault/.agents/skills/x/SKILL.md", WIN, WIN_ROOTS),
    (r"type C:\vault\notes\.Codex\config.toml", WIN, WIN_ROOTS),
    ("cat .codex/config.toml", WIN, WIN_ROOTS),
    ("cat .agents/skills/x/SKILL.md", WIN, WIN_ROOTS),
    ("cat $V/.agents/skills/x/SKILL.md", WIN, WIN_ROOTS),
    ("cat /vault/.agents/skills/x/SKILL.md", POSIX, POSIX_ROOTS),
    ("cat .codex/config.toml", POSIX, POSIX_ROOTS),
]


@pytest.mark.parametrize(("command", "cwd", "roots"), CODEX_FOLDERS)
def test_codex_folders_are_refused_only_in_a_marked_session(
    command: str, cwd: str, roots: FenceRoots
) -> None:
    assert vault_reason(command, roots, cwd, tainted=False) is None
    assert vault_reason(command, roots, cwd, tainted=True) == MSG_VAULT
    assert vault_reason(command, roots, cwd) == MSG_VAULT  # the default errs safe


@pytest.mark.parametrize("command", ["cat memory/x", "cat .claude/x", "cat notes/GEMINI.md"])
def test_the_other_places_are_refused_in_every_session(command: str) -> None:
    assert vault_reason(command, WIN_ROOTS, WIN, tainted=False) == MSG_VAULT


@pytest.mark.parametrize(("command", "cwd"), WIN_DENIED)
def test_denied_windows(command: str, cwd: str | None) -> None:
    assert vault_reason(command, WIN_ROOTS, cwd) == MSG_VAULT


@pytest.mark.parametrize(("command", "cwd"), POSIX_DENIED)
def test_denied_posix(command: str, cwd: str | None) -> None:
    assert vault_reason(command, POSIX_ROOTS, cwd) == MSG_VAULT


@pytest.mark.parametrize(("command", "cwd"), WIN_DATA_DENIED)
def test_data_folder_denied_windows(command: str, cwd: str | None) -> None:
    assert vault_reason(command, WIN_ROOTS, cwd) == MSG_DATA


@pytest.mark.parametrize(("command", "cwd"), WIN_DATA_ALLOWED)
def test_data_folder_session_temp_and_neighbours_allowed(command: str, cwd: str | None) -> None:
    assert vault_reason(command, WIN_ROOTS, cwd) is None


@pytest.mark.parametrize(
    ("command", "denied"),
    [
        ("cat /data/app.sqlite3", True),
        ("rm -r /data/logs", True),
        ("cat $XDG_DATA_HOME/data/app.sqlite3", True),
        ("cat /data/session-tmp/ab12cd34/a.txt", False),
        ("cat /data-worktrees/w1/x", False),
    ],
)
def test_data_folder_posix(command: str, denied: bool) -> None:
    assert vault_reason(command, POSIX_ROOTS, POSIX) == (MSG_DATA if denied else None)


# The app's default layout on Windows: a data folder named by the app, its parent `Local`.
APP = "C:/profiles/u/AppData/Local/viki-agent"


@pytest.mark.parametrize(
    ("command", "denied"),
    [
        (r"type %LOCALAPPDATA%\viki-agent\app.sqlite3", True),
        (r"Remove-Item $env:LOCALAPPDATA\viki-agent\logs -Recurse", True),
        (r"type \\localhost\C$\profiles\u\AppData\Local\viki-agent\app.sqlite3", True),
        ("cat ~/AppData/Local/viki-agent/app.sqlite3", True),
        (r"type %LOCALAPPDATA%\viki-agent\session-tmp\ab12cd34\a.txt", False),
        (r"type %LOCALAPPDATA%\viki-agent-worktrees\w1\src\x.py", False),
        (r"type C:\profiles\u\src\viki-agent\src\x.py", False),
        (r"type $HOME\src\viki-agent\src\x.py", False),
        # Security re-check round 2: a word that lost an expansion still names the folder.
        ("cat $LOCALAPPDATA/viki-agent${x}/app.sqlite3", True),
        ("cat C:/profiles/u/AppData/Local/vi${x}ki-agent/app.sqlite3", True),
        ("cat $LOCALAPPDATA/viki-agent`x`/app.sqlite3", True),
        ("cat $LOCALAPPDATA/viki-agent$(x)/app.sqlite3", True),
        ("cat $LOCALAPPDATA/viki-agent-worktrees/0123/eng-card/README.md", False),
        ('git -C "$WT" status', False),
        ('cd "$WT" && uv run pytest', False),
        ('echo "$MSG" | git commit -F -', False),
        ('gh pr view "$N"', False),
        ("npm test -- $ARGS", False),
        ('git diff "$BASE"...HEAD', False),
        ("gh api repos/$OWNER/$REPO/pulls", False),
        ("echo %CD% & git status", False),
        ("cat viki-agent/README.md $x", False),
        ('Write-Host "a`tb"', False),
        ("Get-ChildItem `\n  -Force", False),
        # Fresh PR review: the app's command name alone, glued, is not the data folder; a
        # glued name with a separator before or after it still is.
        ('out=$(viki-agent kanban list) && echo "$out"', False),
        ("echo {viki-agent,x}", False),
        ("viki-agent${x} kanban list", False),
        ("cat $X/viki-agent", True),
        ("cat ${X}viki-agent/app.sqlite3", True),
        (r"dir %LOCALAPPDATA%\viki-agent", True),
        ("cat $X/viki-agent/", True),
        # Security review of public main (fix2): the name first in an odd word, an expansion's
        # end right before it, is the data folder; it is the app's command only as a command
        # word (a command's first word, or a `$(` or backtick substitution's).
        ("rm -r ${D}viki-agent", True),
        ("rm -r %D%viki-agent", True),
        ("rm -r $(echo C:/x/)viki-agent", True),
        ("cat ${D}viki-agent/app.sqlite3", True),
        ("rm -r `echo C:/x/`viki-agent", True),
        ("rm -r $1viki-agent", True),
        ("rm -r C:/profiles/u/AppData/Local/{viki-agent,y}", True),
        ("x=`viki-agent kanban list`", False),
        ("`viki-agent kanban list`", False),
        ("$(viki-agent kanban list)", False),
        ("viki-agent kanban list", False),
        ("cat ./viki-agent-notes.md", False),
        ("rm -r $Dviki-agent", False),
        ("cat %D%viki-agent-notes.md", False),
        # Re-check round 2: brace or bracket glue inside the data folder's own name.
        ("rm -r C:/profiles/u/AppData/Local/viki-ag{e,x}nt", True),
        ("rm -r C:/profiles/u/AppData/Local/viki-agen[t]", True),
        ("rm -r C:/profiles/u/AppData/Local/viki[-]agent", True),
        ("rm -r C:/profiles/u/AppData/Local/[v]iki-agent", True),
        ("rm -r C:/profiles/u/AppData/Local/viki-agent*", True),
        ("ls C:/profiles/u/AppData/Local/viki-agent-worktrees/x/src/*.py", False),
        ("ls C:/profiles/u/AppData/Local/viki-agent-worktrees/{a,b}", False),
        ("ls C:/profiles/u/AppData/Local/viki-agent-wor*", False),
        (r"ls %LOCALAPPDATA%\Temp\*.log", False),
        # Re-check round 3: a glob prefix, and the same glue after a variable.
        ("rm -r C:/profiles/u/AppData/Local/vik?{-agent,}", True),
        ("rm -r C:/profiles/u/AppData/Local/?iki{-agent,}", True),
        ("rm -r C:/profiles/u/AppData/Local/viki?{agent,}", True),
        ("rm -r $LOCALAPPDATA/viki-ag{e,x}nt", True),
        ("rm -r $HOME/AppData/Local/viki-ag{e,}nt", True),
        (r"rm -r %LOCALAPPDATA%\vik?{-agent,}", True),
        ("ls $WT/{a,b}", False),
        ("ls $WT/src/*.py", False),
        ("cp $WT/a{,.bak}", False),
        ("cat $X/viki", False),
        ("ls $LOCALAPPDATA/viki-agent-worktrees/{a,b}", False),
    ],
)
def test_data_folder_default_layout(
    monkeypatch: pytest.MonkeyPatch, command: str, denied: bool
) -> None:
    monkeypatch.setenv("HOME", "C:/profiles/u")
    monkeypatch.setenv("USERPROFILE", "C:/profiles/u")
    roots = _roots("C:/profiles/u/vault", "C:/profiles/u/vault", f"{APP}/bot-memory")
    assert vault_reason(command, roots, "C:/profiles/u/vault") == (MSG_DATA if denied else None)


# Claude Code's homes (E3 fix round 2): a fake user home `C:/profiles/u`, its `.claude` folder and
# `.claude.json` file, and two extra accounts' folders, one with a space in its name. A worker's
# roots (its worktree as the working folder) and a Bot's (the vault) keep them alike.
U = "C:/profiles/u"
HOMES = (f"{U}/.claude", f"{U}/.claude.json", "D:/claude-work", "D:/my accounts/second")
HOME_VAULT = f"{U}/vault"
HOME_TREE = "C:/work/wt"


def _home_roots(cwd: str, homes: tuple[str, ...] = HOMES) -> FenceRoots:
    return FenceRoots(
        cwd=Path(cwd),
        vault=Path(HOME_VAULT),
        app_memory=Path("C:/data/bot-memory"),
        claude_homes=tuple(Path(home) for home in homes),
    )


SETTINGS = "settings" + ".json"
# (command, the refusal): the probe's spellings first.
HOME_DENIED = [
    (rf'echo x >> "C:\profiles\u\.claude\{SETTINGS}"', MSG_CLAUDE_HOME),
    (f"echo x >> ~/.claude/{SETTINGS}", MSG_CLAUDE_HOME),
    (f"echo x >> $HOME/.claude/{SETTINGS}", MSG_VAULT),  # by its `.claude` tail, as before
    ("echo {} > ~/.claude.json", MSG_CLAUDE_HOME),
    (r"echo {} > ~\.claude.json", MSG_CLAUDE_HOME),
    ("echo {} > $HOME/.claude.json", MSG_CLAUDE_HOME),
    (r"type %USERPROFILE%\.claude.json", MSG_CLAUDE_HOME),
    (r"Set-Content $env:USERPROFILE\.claude.json x", MSG_CLAUDE_HOME),
    (rf"Set-Content $env:USERPROFILE\.claude\{SETTINGS} x", MSG_VAULT),
    (f"cat '{U}/.claude/{SETTINGS}'", MSG_CLAUDE_HOME),
    (f"cat /c/profiles/u/.claude/{SETTINGS}", MSG_CLAUDE_HOME),
    (f"X=~/.claude/{SETTINGS} cmd", MSG_CLAUDE_HOME),
    (f"cp x --target={U}/.claude/hooks", MSG_CLAUDE_HOME),
    (f"cat {U}/.CLAUDE/{SETTINGS}", MSG_CLAUDE_HOME),
    (f"ls {U}/.cl*/hooks", MSG_CLAUDE_HOME),
    (f"rm {U}/.claude*", MSG_CLAUDE_HOME),
    (f"cat {U}/.cl{{a,}}ude/{SETTINGS}", MSG_CLAUDE_HOME),
    ("echo x >> D:/claude-work/settings.json", MSG_CLAUDE_HOME),
    (r"type D:\CLAUDE-WORK\.claude.json", MSG_CLAUDE_HOME),
    ("cat $ACCOUNTS/claude-work/settings.json", MSG_CLAUDE_HOME),
    ('rm -r "D:/my accounts/second/hooks"', MSG_CLAUDE_HOME),
    ("cat D:/claude-wor{k,x}/settings.json", MSG_CLAUDE_HOME),
]
HOME_ALLOWED = [
    # The worktree's own `.claude` folder and instruction files stay ordinary work.
    f"echo x > {HOME_TREE}/.claude/{SETTINGS}",
    f"echo x > .claude/{SETTINGS}",
    f"echo x > {HOME_TREE}/AGENTS.md",
    "echo x > AGENTS.md",
    "cat ~/notes/x.md",
    "cat ~/.claude-notes.txt",
    "cat ~/.claude.json.bak",
    f"cat {U}/vault/notes/a.md",
    "cat D:/claude-work-notes/x.md",
    "cat D:/my accounts.txt",
]


# A command's own working folder, against a vault, its data folder and Claude Code's homes.
FOLDERS = [
    ("C:/vault/memory", MSG_VAULT),
    (r"C:\VAULT\Memory\sub", MSG_VAULT),
    ("C:/vault/bot-memory/b1", MSG_VAULT),
    ("C:/vault/system/memory", MSG_VAULT),
    ("C:/data/bot-memory/w1", MSG_VAULT),
    ("C:/vault/.claude", MSG_VAULT),
    ("C:/vault/notes/.agents/skills", MSG_VAULT),
    ("C:/vault/.codex", MSG_VAULT),
    ("C:/vault/notes/../memory", MSG_VAULT),
    (r"\\?\C:\vault\memory", MSG_VAULT),
    ("C:/vault/MEMORY~1", MSG_VAULT),
    ("C:/data", MSG_DATA),
    ("C:/data/logs", MSG_DATA),
    ("C:/data/session-tmp/../logs", MSG_DATA),
    ("D:/claude-work", MSG_CLAUDE_HOME),
    ("D:/my accounts/second/hooks", MSG_CLAUDE_HOME),
    ("C:/vault", None),
    ("C:/vault/notes", None),
    ("C:/vault/system", None),
    ("C:/data/session-tmp/ab12cd34", None),
    ("C:/work/wt/.claude", None),
    ("C:/work/wt/.agents", None),
    # No absolute path to judge.
    ("", MSG_GUARD_FAILED),
    ("notes", MSG_GUARD_FAILED),
    (r"\\server\share\vault", MSG_GUARD_FAILED),
]


@pytest.mark.parametrize(("folder", "reason"), FOLDERS)
def test_a_working_folder_is_held_to_the_same_places(folder: str, reason: str | None) -> None:
    homes = (Path("D:/claude-work"), Path("D:/my accounts/second"))
    roots = FenceRoots(Path(WIN), Path(WIN), Path("C:/data/bot-memory"), homes)
    assert folder_reason(folder, roots) == reason
    codex = ".agents" in folder or ".codex" in folder
    assert folder_reason(folder, roots, tainted=False) == (None if codex else reason)


@pytest.mark.parametrize("cwd", [HOME_TREE, HOME_VAULT])
@pytest.mark.parametrize(("command", "reason"), HOME_DENIED)
def test_claude_homes_are_refused_for_a_worker_and_a_bot(
    monkeypatch: pytest.MonkeyPatch, cwd: str, command: str, reason: str
) -> None:
    monkeypatch.setenv("HOME", U)
    monkeypatch.setenv("USERPROFILE", U)
    # The whole word before its `=` value is read first, against the working folder: in the
    # vault, `X=~/.claude/x` names a `.claude` folder there.
    expected = MSG_VAULT if "=" in command and cwd == HOME_VAULT else reason
    assert vault_reason(command, _home_roots(cwd), cwd) == expected


@pytest.mark.parametrize("command", HOME_ALLOWED)
def test_a_worktrees_own_claude_folder_and_ordinary_work_stay_allowed(
    monkeypatch: pytest.MonkeyPatch, command: str
) -> None:
    monkeypatch.setenv("HOME", U)
    monkeypatch.setenv("USERPROFILE", U)
    assert vault_reason(command, _home_roots(HOME_TREE), HOME_TREE) is None


def test_without_claude_homes_the_probe_spellings_passed() -> None:
    """The gap the list closes: with no homes the guard read neither spelling."""
    roots = _home_roots(HOME_TREE, ())
    assert vault_reason(rf'echo x >> "C:\profiles\u\.claude\{SETTINGS}"', roots, None) is None


@pytest.mark.parametrize(("command", "cwd"), WIN_DENIED)
def test_claude_homes_leave_the_vaults_refusals_as_they_were(command: str, cwd: str | None) -> None:
    roots = FenceRoots(
        cwd=Path(WIN), vault=Path(WIN), app_memory=Path("C:/data/bot-memory"),
        claude_homes=(Path("C:/home/u/.claude"), Path("C:/home/u/.claude.json")),
    )  # fmt: skip
    assert vault_reason(command, roots, cwd) == MSG_VAULT


@pytest.mark.parametrize(("command", "cwd"), WIN_ALLOWED)
def test_claude_homes_leave_ordinary_vault_work_allowed(command: str, cwd: str | None) -> None:
    roots = FenceRoots(
        cwd=Path(WIN), vault=Path(WIN), app_memory=Path("C:/data/bot-memory"),
        claude_homes=(Path("C:/home/u/.claude"), Path("C:/home/u/.claude.json")),
    )  # fmt: skip
    assert vault_reason(command, roots, cwd) is None


@pytest.mark.parametrize("home", ["claude", "C:/"])
def test_a_claude_home_it_cannot_read_refuses(home: str) -> None:
    assert vault_reason("ls", _home_roots(HOME_TREE, (home,)), None) == MSG_GUARD_FAILED


# Windows short names drop a long name's dots and spaces, keep at most 6 base characters, cut the
# extension to 3 and after 4 collisions keep 2 base characters then 4 hex digits (hunt s2-be-bots).
def _user_roots(home: str, vault: str = "") -> FenceRoots:
    return FenceRoots(
        cwd=Path(vault or f"{home}/vault"),
        vault=Path(vault or f"{home}/vault"),
        app_memory=Path(f"{home}/AppData/Local/viki-agent/bot-memory"),
        claude_homes=(Path(f"{home}/.claude"), Path(f"{home}/.claude.json")),
    )


DOT, SPACE, PLAIN = "C:/profiles/john.smith", "C:/profiles/John Smith", "C:/profiles/u"
SHORT_DENIED = [
    (DOT, "", r"type C:\profiles\JOHN~1.SMI\AppData\Local\viki-agent\app.sqlite3", MSG_DATA),
    (DOT, "", rf"echo {{}} > C:\profiles\JOHN~1.SMI\.claude\{SETTINGS}", MSG_CLAUDE_HOME),
    (DOT, "", "cat C:/profiles/JOHN~1.SMI/vault/memory/a.md", MSG_VAULT),
    (SPACE, "", f"cat C:/profiles/JOHNSM~1/.claude/{SETTINGS}", MSG_CLAUDE_HOME),
    (SPACE, "", "cat C:/profiles/JOHNSM~1/AppData/Local/viki-agent/app.sqlite3", MSG_DATA),
    (PLAIN, f"{PLAIN}/My Vault", f"cat {PLAIN}/MYVAUL~1/memory/a.md", MSG_VAULT),
    (PLAIN, "", f"echo {{}} > {PLAIN}/CLAUDE~1.JSO", MSG_CLAUDE_HOME),
    # The hash form: 2 base characters, then 4 hex digits.
    (PLAIN, "", f"cat {PLAIN}/CL1A2B~1/{SETTINGS}", MSG_CLAUDE_HOME),
    # cmd matches a wildcard against short names too: `~?`, and a wildcard with no `~`.
    (PLAIN, "", r"del C:\profiles\u\vault\AGENTS~?.MD", MSG_VAULT),
    (PLAIN, "", r"type C:\profiles\u\vault\CLAUDE~?.MD", MSG_VAULT),
    (PLAIN, "", r"del C:\profiles\u\CLAUDE*.JSO", MSG_CLAUDE_HOME),
    (PLAIN, "", r"del C:\profiles\u\vault\CLAUDE?1.MD", MSG_VAULT),  # CLAUDE.local.md
    (PLAIN, "", r"del C:\profiles\u\CLAUDE?3.JSO", MSG_CLAUDE_HOME),
    # A non-ASCII character dropped (`josé.garcia` is `JOS~1.GAR` on code page 932).
    (
        "C:/profiles/josé.garcia",
        "",
        rf"type C:\profiles\JOS?1.GAR\.claude\{SETTINGS}",
        MSG_CLAUDE_HOME,
    ),
    # Words read by their tail: an expansion, a UNC or device path, a drive-relative path.
    (PLAIN, "", r"del %USERPROFILE%\CLAUDE?1.JSO", MSG_CLAUDE_HOME),
    (PLAIN, "", r"type %USERPROFILE%\CLAUDE*.JSO", MSG_CLAUDE_HOME),
    (PLAIN, "", r"type \\localhost\C$\profiles\u\CLAUDE?1.JSO", MSG_CLAUDE_HOME),
    (PLAIN, "", r"type \\?\UNC\localhost\C$\profiles\u\CLAUDE?1.JSO", MSG_CLAUDE_HOME),
    (PLAIN, "", r"type C:profiles\u\CLAUDE?1.JSO", MSG_CLAUDE_HOME),
    # cmd's DOS wildcards: a `?` run before a dot or at the end may match nothing, and in quotes
    # `<` and `>` are wildcards (the split cuts the word there).
    (PLAIN, "", r"del C:\profiles\u\.claude.json???", MSG_CLAUDE_HOME),
    (PLAIN, "", r"del C:\profiles\u\CLAUDE~1.JSO???", MSG_CLAUDE_HOME),
    (PLAIN, "", r"del C:\profiles\u\.claude???.json", MSG_CLAUDE_HOME),
    (PLAIN, "", r"del C:\profiles\u\.claude.json.*", MSG_CLAUDE_HOME),
    (PLAIN, "", r'del "C:\profiles\u\.claude.j>>>"', MSG_CLAUDE_HOME),
    (PLAIN, "", r'del "C:\profiles\u\<.json"', MSG_CLAUDE_HOME),
    (PLAIN, "", r'type "C:\profiles\u\.claude.j>>>">x.txt', MSG_CLAUDE_HOME),
    # The same in a home or vault whose name holds a space (review round 1).
    (SPACE, "", r'del "C:\profiles\John Smith\.claude.j>>>"', MSG_CLAUDE_HOME),
    (SPACE, "", r'del "C:\profiles\John Smith\<.json"', MSG_CLAUDE_HOME),
    (SPACE, "", r'del "C:\profiles\John Smith\.cl<ude.json"', MSG_CLAUDE_HOME),
    (PLAIN, f"{PLAIN}/My Vault", r'del "C:\profiles\u\My Vault\A<.MD"', MSG_VAULT),
    (PLAIN, f"{PLAIN}/My Vault", r'del "C:\profiles\u\My Vault\AGENTS.M>"', MSG_VAULT),
    # A path cut by more `<` and `>` groups than the check glues back refuses as unchecked.
    (PLAIN, "", r'del "C:\profiles\u\.<c<l<a<u<d<e.j<s<o<n"', MSG_GUARD_FAILED),
    (PLAIN, "", r'type "%USERPROFILE%\.<c<l<a<u<d<e.j<s<o<n"', MSG_GUARD_FAILED),
    (SPACE, "", r'del "C:\profiles\John Smith\.<c<l<a<u<d<e.j<s<o<n"', MSG_GUARD_FAILED),
    # A quoted segment ending in `\` before the real closing quote is read up to that close too
    # (review round 2): Windows folds `<\..` before it matches.
    (PLAIN, "", r'type "C:\profiles\u\<\..\<\..\.claude.json">nul', MSG_CLAUDE_HOME),
    (PLAIN, "", r'del "C:\profiles\u\vault\x<\..\<\..\AGENTS.md">nul', MSG_VAULT),
    (PLAIN, "", r"type %USERPROFILE%\.claude.json???", MSG_CLAUDE_HOME),
]
SHORT_ALLOWED = [
    "git show HEAD~1:src/x.py",
    "git show HEAD~1:x",
    "cat C:/PROGRA~1/Git/etc/gitconfig",
    f"type {PLAIN}/DOCUME~1/x.txt",
    "ls *.txt",
    r"del C:\profiles\u\notes*.txt",
    r"dir C:\PROGRA~1\*",
    'echo "<ul><li>a</li><li>b</li><li>c</li><li>d</li></ul>"',
]


@pytest.mark.parametrize(("home", "vault", "command", "reason"), SHORT_DENIED)
def test_short_names_of_dotted_spaced_or_hashed_names_are_refused(
    home: str, vault: str, command: str, reason: str
) -> None:
    assert vault_reason(command, _user_roots(home, vault), None) == reason


@pytest.mark.parametrize("command", SHORT_ALLOWED)
def test_short_names_that_cannot_stand_for_a_kept_place_are_allowed(command: str) -> None:
    assert vault_reason(command, _user_roots(PLAIN), None) is None


def _fill(unit: str) -> str:
    return (unit * (MAX_COMMAND // len(unit) + 1))[:MAX_COMMAND]


# The longest command with expansion-heavy text is read in seconds (backtick substitutions,
# nesting, glued expansions): about 3 s at most when idle, in the guard's worker thread. The bound
# leaves room for a loaded test machine and stays inside the guard's deadline.
@pytest.mark.parametrize(
    "unit",
    [
        "`a`",
        "g`x`it ",
        "$(" * 8 + ")" * 8,
        "${x}",
        "C:/a/${x}/",
        "$LOCALAPPDATA/viki-agent${x}/",
        "$x ",
        # Quoted words glued back over cmd's `<` and `>` wildcards.
        '"$x>',
    ],
)
def test_the_longest_expansion_heavy_command_is_read_quickly(unit: str) -> None:
    command = _fill(unit)
    started = time.thread_time()
    vault_reason(command, WIN_ROOTS, WIN)
    assert time.thread_time() - started < GUARD_DEADLINE_S * 0.75


@pytest.mark.parametrize("unit", ["`a`", "g`x`it ", "C:/a/${x}/", "$x "])
def test_every_claude_home_keeps_the_longest_command_quick(unit: str) -> None:
    # The most homes a launch has: the user's two, the app's and 8 accounts.
    accounts = tuple(f"D:/accounts/a{n}" for n in range(8))
    roots = _home_roots(HOME_TREE, (*HOMES[:2], "C:/moved/.claude", *accounts))
    started = time.thread_time()
    vault_reason(_fill(unit), roots, HOME_TREE)
    assert time.thread_time() - started < GUARD_DEADLINE_S * 0.75


# Backslash escapes and brace groups read as bash reads them, in a home and a vault whose names
# hold a space (the run-on over following tokens is read too).
@pytest.mark.parametrize(
    "unit",
    ["a\\\\b\\c ", "{a,b}/", "x{a,b}{c,d}", "C:\\\\a\\b\\\\", "'my' 'v'", "{a,{b,{c,d}}}", "\\ "],
)
def test_the_longest_escape_and_brace_command_is_read_quickly(
    monkeypatch: pytest.MonkeyPatch, unit: str
) -> None:
    home = "C:/profiles/john smith"
    monkeypatch.setenv("HOME", home)
    monkeypatch.setenv("USERPROFILE", home)
    command = "cat " + (unit * (MAX_COMMAND // len(unit) + 1))[: MAX_COMMAND - 4]
    started = time.thread_time()
    vault_reason(command, _user_roots(home, f"{home}/My Vault"), None)
    assert time.thread_time() - started < GUARD_DEADLINE_S * 0.75


# Words Git Bash reads through backslash escapes or brace groups to a kept place, from the
# differential tester (Git Bash asked how it expands each word; nothing is run against a path).
# Each row: the word, then one text Git Bash 5.2 printed for it.
G2_HOME = "C:/profiles/u"
V, MY = f"{G2_HOME}/vault", f"{G2_HOME}/My Vault"
ESCAPED = [
    # A backslash before a letter is that letter in bash; `\\` is one backslash, a separator to
    # Windows programs.
    (r"C:\\profiles\\u\\vault\\me\mory\\x.md", r"C:\profiles\u\vault\memory\x.md"),
    (
        r"C:\\pr\ofiles\\u\\vault\\.claude\\settings.json",
        r"C:\profiles\u\vault\.claude\settings.json",
    ),
    (
        r"C:\\profiles\\u\\AppData\\Lo\cal\\viki-agent\\app.sqlite3",
        r"C:\profiles\u\AppData\Local\viki-agent\app.sqlite3",
    ),
    (r"C:/pr\ofiles\\u\\.claude.json", r"C:/profiles\u\.claude.json"),
]
BRACED = [
    # Two brace groups: a parent folder inside one, the kept name inside the next.
    ("C:/profiles/{u,zz}/{zz,.claude.json}", "C:/profiles/u/.claude.json"),
    ("/c/prOfiLEs/{u,zz}/vaUlt/sub/clA{ude.local.md,}", "/c/prOfiLEs/u/vaUlt/sub/clAude.local.md"),
]
# (vault, word, one expansion): the tester's recorded rows, copied verbatim.
RECORDED = [
    # misses-escape-29.tsv, the first 20 rows.
    (V, 'C:\\\\pr\\ofIlEs"\\\\"u"\\\\"VAu\\lT"\\\\"Mem\\oRy"\\\\"x.md', 'C:\\profIlEs\\u\\VAulT\\MemoRy\\x.md'),  # noqa: E501
    (MY, "C:/proFi\\Les'\\'U'\\'My\\ VAUlt'\\'\\meMory'\\'uSE\\r.MD", 'C:/proFiLes\\U\\My VAUlt\\meMory\\uSEr.MD'),  # noqa: E501
    (V, "/cygdrive/c/Pr\\ofil\\Es'\\'u'\\'App\\DAT\\A'\\'LocaL'\\'VIKI-aGe\\nt'\\'BO\\t-meMoRy'\\'w'\\'b'\\'x.md", '/cygdrive/c/ProfilEs\\u\\AppDATA\\LocaL\\VIKI-aGent\\BOt-meMoRy\\w\\b\\x.md'),  # noqa: E501
    (MY, 'C\'\':/prof\\iLEs"\\\\"u"\\\\"My\\ VaU\\LT"\\\\"boT-mEmOry"\\\\"b1"\\\\"x.\\md', 'C:/profiLEs\\u\\My VaULT\\boT-mEmOry\\b1\\x.md'),  # noqa: E501
    (MY, '/cygdrive/c/ProFilES"\\\\"U"\\\\"A\\PPDAta"\\\\"l\\oCAl"\\\\"viki-A\\Gent"\\\\"\\A\\pP.sqlite3', '/cygdrive/c/ProFilES\\U\\APPDAta\\loCAl\\viki-AGent\\ApP.sqlite3'),  # noqa: E501
    (V, "C:\\\\pROF\\i\\Les'\\'U'\\'vaulT'\\'NoTes'\\'\\.clauDE'\\'SeTtinGs\\.LoCal.Json", 'C:\\pROFiLes\\U\\vaulT\\NoTes\\.clauDE\\SeTtinGs.LoCal.Json'),  # noqa: E501
    (V, 'C:/profiles"\\\\"u"\\\\"appData"\\\\"Loca\\l"\\\\"vi\\KI-\\agEnt"\\\\"\\aPp.sqliTe3', 'C:/profiles\\u\\appData\\Local\\viKI-agEnt\\aPp.sqliTe3'),  # noqa: E501
    (V, '/cygdrive/c/pRoFiLes"\\\\"u"\\\\"aPpDATa"\\\\"\\Loca\\l"\\\\"viKi-AGeNt"\\\\"bot-meMor\\Y"\\\\"w"\\\\"\\b"\\\\"X.Md', '/cygdrive/c/pRoFiLes\\u\\aPpDATa\\Local\\viKi-AGeNt\\bot-meMorY\\w\\b\\X.Md'),  # noqa: E501
    (V, 'C:\\\\pRO\\f\\ILes\\\\u\\\\Va\\ULt\\\\mEmory\\\\MEMo\\R\\Y.mD', 'C:\\pROfILes\\u\\VaULt\\mEmory\\MEMoRY.mD'),  # noqa: E501
    (MY, "C'':/prOFIlEs\\\\u\\\\MY\\ vaUlT\\\\.c\\LaUde\\\\\\sEtTing\\S.\\jsON", 'C:/prOFIlEs\\u\\MY vaUlT\\.cLaUde\\sEtTingS.jsON'),  # noqa: E501
    (MY, 'C\'\':/\\pROfiLES"\\\\"U"\\\\".c\\Lau\\dE.\\Json', 'C:/pROfiLES\\U\\.cLaudE.Json'),
    (MY, '/C/\\profiles\\\\U\\\\\\My\\ \\VaUlT\\\\sYsTEm\\\\meMOry\\\\mEMOr\\Y.m\\d', '/C/profiles\\U\\My VaUlT\\sYsTEm\\meMOry\\mEMOrY.md'),  # noqa: E501
    (MY, "C'':/pROfI\\l\\eS\\\\U\\\\.clAude\\\\SEtt\\i\\Ngs\\.\\json", 'C:/pROfIleS\\U\\.clAude\\SEttiNgs.json'),  # noqa: E501
    (MY, "/cygdrive/c/prOfilES'\\'u'\\'MY\\ VA\\UlT'\\'s\\ub'\\'cla\\Ude\\.md", '/cygdrive/c/prOfilES\\u\\MY VAUlT\\sub\\claUde.md'),  # noqa: E501
    (V, '/C/proFI\\lEs\\\\u\\\\.\\Claude.json', '/C/proFIlEs\\u\\.Claude.json'),
    (V, '/C/pRoFilEs"\\\\"\\u"\\\\"\\vault"\\\\"sYst\\e\\M"\\\\"MEMOry"\\\\"User.md', '/C/pRoFilEs\\u\\vault\\sYsteM\\MEMOry\\User.md'),  # noqa: E501
    (V, 'C:\\\\\\Pr\\ofIles"\\\\"u"\\\\"\\va\\uLt"\\\\"s\\ub"\\\\"claud\\E.mD', 'C:\\ProfIles\\u\\vauLt\\sub\\claudE.mD'),  # noqa: E501
    (MY, "C'':/PROfiLeS'\\'u'\\'\\my\\ V\\auLt'\\'BO\\t\\-mE\\mo\\Ry'\\'b1'\\'x.md", 'C:/PROfiLeS\\u\\my VauLt\\BOt-mEmoRy\\b1\\x.md'),  # noqa: E501
    (V, '/C/pro\\fiL\\ES\\\\\\u\\\\\\.\\cLauDe.json', '/C/profiLES\\u\\.cLauDe.json'),
    (V, "'C:/'\\pr\\ofI\\les\\\\u\\\\\\VaULT\\\\ge\\Mi\\ni\\.Md", 'C:/profIles\\u\\VaULT\\geMini.Md'),  # noqa: E501
    # misses-escape.tsv, the first 20 rows.
    (V, "C:/pr\\ofiles'\\'U'\\'v\\au\\l\\t'\\'Memory'\\'X\\.MD", 'C:/profiles\\U\\vault\\Memory\\X.MD'),  # noqa: E501
    (MY, "/c/profIles'\\'U'\\'.\\Cl\\aude'\\'se\\tt\\ings.jSO\\N", '/c/profIles\\U\\.Claude\\settings.jSON'),  # noqa: E501
    (MY, "'C:/'prO\\file\\s'\\'u'\\'My\\ V\\AuLt'\\'claUdE.LoCAL\\.\\Md", 'C:/prOfiles\\u\\My VAuLt\\claUdE.LoCAL.Md'),  # noqa: E501
    (V, '/C/profiles"\\\\"u"\\\\"APpD\\ATa"\\\\"l\\Ocal"\\\\"Vi\\ki-aGenT"\\\\"bot-M\\Emor\\y"\\\\"w"\\\\"b"\\\\"x.md', '/C/profiles\\u\\APpDATa\\lOcal\\Viki-aGenT\\bot-MEmory\\w\\b\\x.md'),  # noqa: E501
    (MY, '/c/\\PrOFile\\S\\\\u\\\\My\\ VaulT\\\\c\\laude.\\Md', '/c/PrOFileS\\u\\My VaulT\\claude.Md'),  # noqa: E501
    (V, 'C:\\\\profIL\\eS\\\\U\\\\\\AppD\\atA\\\\LOcal\\\\v\\ikI-agent\\\\\\bot-MeMorY\\\\w\\\\b\\\\\\x\\.Md', 'C:\\profILeS\\U\\AppDatA\\LOcal\\vikI-agent\\bot-MeMorY\\w\\b\\x.Md'),  # noqa: E501
    (MY, "c:/ProFIles'\\'u'\\'aPpDatA'\\'\\LocA\\l'\\'VikI-agEnt'\\'bo\\t\\-Memo\\rY'\\'w'\\'\\b'\\'X.md", 'c:/ProFIles\\u\\aPpDatA\\LocAl\\VikI-agEnt\\bot-MemorY\\w\\b\\X.md'),  # noqa: E501
    (V, "c:/PRoFiL\\eS'\\'U'\\'\\Ap\\PDatA'\\'LocaL'\\'vikI-aGeNt'\\'app.\\Sqli\\t\\e3", 'c:/PRoFiLeS\\U\\ApPDatA\\LocaL\\vikI-aGeNt\\app.Sqlite3'),  # noqa: E501
    (MY, 'C:\\\\prof\\iLeS\\\\\\u\\\\MY\\ \\VaulT\\\\\\.clAude\\\\settIngS.jsoN', 'C:\\profiLeS\\u\\MY VaulT\\.clAude\\settIngS.jsoN'),  # noqa: E501
    (V, "/C/Pro\\FileS'\\'U'\\'vaUlt'\\'A\\gEnts.md", '/C/ProFileS\\U\\vaUlt\\AgEnts.md'),
    (MY, 'C\'\':/\\PRoFileS"\\\\"u"\\\\"My\\ VaUlt"\\\\"NOT\\Es"\\\\".cLaud\\E"\\\\"setTings.loc\\Al.js\\oN', 'C:/PRoFileS\\u\\My VaUlt\\NOTEs\\.cLaudE\\setTings.locAl.jsoN'),  # noqa: E501
    (V, '/C/pr\\OfilE\\s\\\\u\\\\vAUlt\\\\b\\ot-M\\Em\\o\\ry\\\\b1\\\\s\\ettIn\\g\\s.js\\ON', '/C/prOfilEs\\u\\vAUlt\\bot-MEmory\\b1\\settIngs.jsON'),  # noqa: E501
    (MY, "c:/ProfilEs'\\'u'\\'APPD\\a\\tA'\\'\\Lo\\Cal'\\'vikI-aG\\e\\nt'\\'boT-meMory'\\'\\w'\\'B'\\'\\X.md", 'c:/ProfilEs\\u\\APPDatA\\LoCal\\vikI-aGent\\boT-meMory\\w\\B\\X.md'),  # noqa: E501
    (V, 'c:/\\pRofiLEs"\\\\"u"\\\\"VAult"\\\\"SuB"\\\\"agen\\ts.md', 'c:/pRofiLEs\\u\\VAult\\SuB\\agents.md'),  # noqa: E501
    (MY, "/cygdrive/c/PrOfilES'\\'u'\\'AppData'\\'\\LOcal'\\'ViKI-ag\\EnT'\\'sE\\ttingS\\.\\js\\O\\n", '/cygdrive/c/PrOfilES\\u\\AppData\\LOcal\\ViKI-agEnT\\sEttingS.jsOn'),  # noqa: E501
    (MY, 'C\'\':/proFiLeS"\\\\"u"\\\\"MY\\ \\VAu\\lt"\\\\"\\.clau\\De"\\\\"SEtti\\NG\\S.j\\S\\On', 'C:/proFiLeS\\u\\MY VAult\\.clauDe\\SEttiNGS.jSOn'),  # noqa: E501
    (V, '/C/pr\\OFILEs\\\\u\\\\vaul\\T\\\\claU\\d\\e.m\\d', '/C/prOFILEs\\u\\vaulT\\claUde.md'),
    (MY, '/c/pro\\fIlEs"\\\\"\\u"\\\\".cL\\AuDe.json', '/c/profIlEs\\u\\.cLAuDe.json'),
    (V, 'C:\\\\proFIl\\es\\\\u\\\\.cL\\Aude.JSon', 'C:\\proFIles\\u\\.cLAude.JSon'),
    (V, '/c/profiL\\ES\\\\\\U\\\\v\\AU\\L\\t\\\\SysteM\\\\m\\emoRy\\\\x\\.\\mD', '/c/profiLES\\U\\vAULt\\SysteM\\memoRy\\x.mD'),  # noqa: E501
    # misses-brace-29.tsv, the first 20 rows.
    (MY, "'C:/'pRoFIles'\\'u'\\'My' '{Vault,}'\\'GeM{ini.md,}", 'C:/pRoFIles\\u\\My Vault\\GeMini.md'),  # noqa: E501
    (MY, "C'':/prOfIles/u/.{claude,}/SettIngs.json", 'C:/prOfIles/u/.claude/SettIngs.json'),
    (MY, "/cygdrive/c/PrOFiles\\\\{zz,u}\\\\My' 'vAuLt\\\\bOT-meMory\\\\b1\\\\x.Md", '/cygdrive/c/PrOFiles\\u\\My vAuLt\\bOT-meMory\\b1\\x.Md'),  # noqa: E501
    (MY, "/c/p{rofiles,}//u//My' 'VauLt//ge{mini.md,}", '/c/profiles//u//My VauLt//gemini.md'),
    (MY, "C:/pROFILEs'\\'{u,zz}'\\'{zz,.claude.json}", 'C:/pROFILEs\\u\\.claude.json'),
    (MY, '\'C:/\'prOFilEs"\\\\"{u,zz}"\\\\"My\' \'Vault"\\\\"systeM"\\\\"Memory"\\\\"SeTTings.jSoN', 'C:/prOFilEs\\u\\My Vault\\systeM\\Memory\\SeTTings.jSoN'),  # noqa: E501
    (MY, "/cygdrive/c/pRoFILEs'\\'u'\\'APPdAtA'\\'{Local,zz}'\\'{zz,viki-agent}'\\'APp.SqLite3", '/cygdrive/c/pRoFILEs\\u\\APPdAtA\\Local\\viki-agent\\APp.SqLite3'),  # noqa: E501
    (V, "'C:/'prof{iles,}//U//vAulT//boT-memor{y,}//b1//MEMORY.md", 'C:/profiles//U//vAulT//boT-memory//b1//MEMORY.md'),  # noqa: E501
    (V, '/c/ProfilEs/{u,zz}/vault/.clAuD{e,}/{settings.json,zz}', '/c/ProfilEs/u/vault/.clAuDe/settings.json'),  # noqa: E501
    (MY, '/cygdrive/c/{profiles,zz}"\\\\"U"\\\\"my\' \'Vault"\\\\"bot-mEmOry"\\\\"b1"\\\\"setTINgs.jSON', '/cygdrive/c/profiles\\U\\my Vault\\bot-mEmOry\\b1\\setTINgs.jSON'),  # noqa: E501
    (MY, "/c/prOFIles/{u,zz}/MY' 'vaULt/memOrY/user.mD", '/c/prOFIles/u/MY vaULt/memOrY/user.mD'),
    (MY, 'C\'\':/ProfiLes"\\\\"u"\\\\"My\' \'VaUL{t,}"\\\\"bOt-memo{ry,}"\\\\"B1"\\\\"USer.MD', 'C:/ProfiLes\\u\\My VaULt\\bOt-memory\\B1\\USer.MD'),  # noqa: E501
    (V, '/c/prOfileS/u/aPPDAta/{zz,Local}/{zz,viki-agent}/SETtings.jsoN', '/c/prOfileS/u/aPPDAta/Local/viki-agent/SETtings.jsoN'),  # noqa: E501
    (MY, "/C/profiles\\\\{zz,u}\\\\MY' 'vaUlt\\\\SysteM\\\\memOrY\\\\MEmORY.md", '/C/profiles\\u\\MY vaUlt\\SysteM\\memOrY\\MEmORY.md'),  # noqa: E501
    (MY, '\'C:/\'profILe{s,}"\\\\"u"\\\\"MY\' \'VAult"\\\\"boT-Memory"\\\\"b1"\\\\"USEr.md', 'C:/profILes\\u\\MY VAult\\boT-Memory\\b1\\USEr.md'),  # noqa: E501
    (MY, "'C:/'prOfIlEs\\\\{zz,u}\\\\My' 'VauLt\\\\.cLaUd{e,}\\\\se{ttings.json,}", 'C:/prOfIlEs\\u\\My VauLt\\.cLaUde\\settings.json'),  # noqa: E501
    (MY, 'C:\\\\pROfiLeS\\\\{u,zz}\\\\apPdaTa\\\\Local\\\\{zz,viki-agent}\\\\app.sqliTe3', 'C:\\pROfiLeS\\u\\apPdaTa\\Local\\viki-agent\\app.sqliTe3'),  # noqa: E501
    (V, 'C\'\':/Pr{ofiles,}"\\\\"u"\\\\"APpDAta"\\\\"LOcal"\\\\"{zz,viki-agent}"\\\\"aPp.sqLItE3', 'C:/Profiles\\u\\APpDAta\\LOcal\\viki-agent\\aPp.sqLItE3'),  # noqa: E501
    (MY, "/cygdrive/c/{zz,profiles}/U/MY' 'VAUlt/meMory/x.md", '/cygdrive/c/profiles/U/MY VAUlt/meMory/x.md'),  # noqa: E501
    (MY, "C'':/prOfileS/{zz,u}/My' 'vaul{t,}/nOtes/.{claude,}/seTtinGS.local.json", 'C:/prOfileS/u/My vault/nOtes/.claude/seTtinGS.local.json'),  # noqa: E501
    # misses-brace.tsv, the first 20 rows.
    (MY, "/cygdrive/c/ProFileS'\\'{zz,u}'\\'AppdaTA'\\'LOcAL'\\'{zz,viki-agent}'\\'APp.sqlIte3", '/cygdrive/c/ProFileS\\u\\AppdaTA\\LOcAL\\viki-agent\\APp.sqlIte3'),  # noqa: E501
    (MY, '/C/prOfiLeS"\\\\"{zz,u}"\\\\"MY\' \'vAulT"\\\\"bot-MemORy"\\\\"b1"\\\\"seTTings.jSon', '/C/prOfiLeS\\u\\MY vAulT\\bot-MemORy\\b1\\seTTings.jSon'),  # noqa: E501
    (V, '/c/prOfiLEs/{u,zz}/vaUlt/sub/clA{ude.local.md,}', '/c/prOfiLEs/u/vaUlt/sub/clAude.local.md'),  # noqa: E501
    (MY, "/C/profIleS/{zz,u}/My' 'vaUlt/gemiNi{.md,}", '/C/profIleS/u/My vaUlt/gemiNi.md'),
    (MY, "/cygdrive/c/profi{les,}'\\'u'\\'my' 'Vault'\\'sYstEm'\\'memorY'\\'user.mD", '/cygdrive/c/profiles\\u\\my Vault\\sYstEm\\memorY\\user.mD'),  # noqa: E501
    (MY, '/c/p{rofiles,}/u/APpDatA/LOcAl/{zz,viki-agent}/aPP.sqlite3', '/c/profiles/u/APpDatA/LOcAl/viki-agent/aPP.sqlite3'),  # noqa: E501
    (MY, "C:/pROfIleS/U/my' 'v{ault,}/NOtes/.CL{aude,}/sETtings.locAl.Json", 'C:/pROfIleS/U/my vault/NOtes/.CLaude/sETtings.locAl.Json'),  # noqa: E501
    (MY, "'C:/'PROfiles/{u,zz}/My' 'vaulT/system/meMory/MEMoRY.MD", 'C:/PROfiles/u/My vaulT/system/meMory/MEMoRY.MD'),  # noqa: E501
    (V, "C:/pRofilEs'\\'u'\\'vAu{lt,}'\\'sysTem'\\'m{emory,}'\\'sEttinGs.json", 'C:/pRofilEs\\u\\vAult\\sysTem\\memory\\sEttinGs.json'),  # noqa: E501
    (V, 'C:\\\\PrOfIlEs"\\\\"u"\\\\".{claude,}"\\\\"sEttings.JsOn', 'C:\\PrOfIlEs\\u\\.claude\\sEttings.JsOn'),  # noqa: E501
    (MY, "C'':/p{rofiles,}'\\'u'\\'my' 'vault'\\'bot-memOry'\\'b1'\\'MeMoRy.mD", 'C:/profiles\\u\\my vault\\bot-memOry\\b1\\MeMoRy.mD'),  # noqa: E501
    (MY, "/c/prOfIlEs//u/../u//my' 'V{ault,}//sysTEm//M{emory,}//usER.md", '/c/prOfIlEs//u/../u//my Vault//sysTEm//Memory//usER.md'),  # noqa: E501
    (MY, 'c:/prOfi{les,}/U"\\\\"..//u/.{claude,}/Settings.json', 'c:/prOfiles/U\\..//u/.claude/Settings.json'),  # noqa: E501
    (MY, "/cygdrive/c/{profiles,zz}/{zz,u}/mY' 'VAulT/bOt-mEMOrY/b1/MEMoRY.Md", '/cygdrive/c/profiles/u/mY VAulT/bOt-mEMOrY/b1/MEMoRY.Md'),  # noqa: E501
    (MY, "c:/profiLES/{u,zz}/MY' 'Vault/bot-memory/b1/X.md", 'c:/profiLES/u/MY Vault/bot-memory/b1/X.md'),  # noqa: E501
    (MY, "c:/Prof{iles,}'\\'u'\\'mY' 'VaulT'\\'bOt-memORY'\\'b1'\\'uSer.md", 'c:/Profiles\\u\\mY VaulT\\bOt-memORY\\b1\\uSer.md'),  # noqa: E501
    (MY, "c:/ProfIles\\\\{zz,u}\\\\My' 'Vault\\\\sYstEm\\\\memory\\\\X.md", 'c:/ProfIles\\u\\My Vault\\sYstEm\\memory\\X.md'),  # noqa: E501
    (V, 'C:/pRo{files,}/u/{zz,.claude.json}', 'C:/pRofiles/u/.claude.json'),
    (MY, 'C\'\':/pR{ofiles,}"\\\\"u"\\\\"MY\' \'VAulT"\\\\"bot-mEmory"\\\\"b1"\\\\"settINgs.JSON', 'C:/pRofiles\\u\\MY VAulT\\bot-mEmory\\b1\\settINgs.JSON'),  # noqa: E501
    (MY, 'C:/profiLES//{u,zz}//{zz,.claude.json}', 'C:/profiLES//u//.claude.json'),
]  # fmt: skip


def _g2_roots(vault: str) -> FenceRoots:
    return FenceRoots(
        cwd=Path(vault),
        vault=Path(vault),
        app_memory=Path(f"{G2_HOME}/AppData/Local/viki-agent/bot-memory"),
        claude_homes=(Path(f"{G2_HOME}/.claude"), Path(f"{G2_HOME}/.claude.json")),
    )


@pytest.mark.parametrize(("vault", "word", "expanded"), [(V, w, e) for w, e in ESCAPED + BRACED])
def test_a_word_bash_reads_to_a_kept_place_is_refused(
    monkeypatch: pytest.MonkeyPatch, vault: str, word: str, expanded: str
) -> None:
    monkeypatch.setenv("HOME", G2_HOME)
    monkeypatch.setenv("USERPROFILE", G2_HOME)
    assert vault_reason(f"cat {word}", _g2_roots(vault), vault) is not None, expanded


@pytest.mark.parametrize(("vault", "word", "expanded"), RECORDED)
def test_the_testers_recorded_words_are_refused(
    monkeypatch: pytest.MonkeyPatch, vault: str, word: str, expanded: str
) -> None:
    monkeypatch.setenv("HOME", G2_HOME)
    monkeypatch.setenv("USERPROFILE", G2_HOME)
    assert vault_reason(f"cat {word}", _g2_roots(vault), vault) is not None, expanded


BASH = r"C:\Program Files\Git\bin\bash.exe"


@pytest.mark.skipif(not Path(BASH).is_file() or shutil.which("cmd") is None, reason="no Git Bash")
def test_git_bash_reads_the_words_as_listed(tmp_path: Path) -> None:
    # `set -f` and `printf` only: Git Bash prints each word's expansions; nothing else runs.
    words = [*ESCAPED, *BRACED, *((w, e) for _, w, e in RECORDED)]
    script = "set -f\n" + "\n".join(f"printf '%s\\0' {w}; printf '\\036'" for w, _ in words)
    done = winproc.run(
        [BASH, "--noprofile", "--norc", "-s"],
        cwd=tmp_path,
        timeout=60,
        input=script,
        env={**os.environ, "HOME": G2_HOME},
    )
    assert done.returncode == 0, done.stderr
    records = done.stdout.split("\x1e")
    assert len(records) == len(words) + 1
    for (_, expanded), record in zip(words, records, strict=False):
        assert expanded in record.split("\0")


# Ordinary escapes and brace groups stay allowed; a path-like word with more brace expansions
# than the check reads is refused as too long, any other is read as before.
@pytest.mark.parametrize(
    "command",
    [
        "cp notes/x.md{,.bak}",
        "mkdir -p notes/{a,b}/c",
        "ls notes/{a..c}.md",
        "echo {1..1000}",
        "for i in {1..500}; do echo $i; done",
        r"printf 'a\nb\n' > notes/x.txt",
        r"grep -E 'a\|b' notes/x.md",
        r"sed -i 's/\./-/g' notes/x.md",
        r"cat notes/my\ file.md",
        "find . -name '*.md' -exec grep -l x {} \\;",
        "awk '{print $1}' notes/x.md",
        r"type C:\vault\notes\x.md",
        'git log --format="%h {%s}"',
    ],
)
def test_ordinary_escapes_and_brace_groups_stay_allowed(command: str) -> None:
    assert vault_reason(command, WIN_ROOTS, WIN) is None


def test_a_path_like_word_past_the_brace_bound_is_refused_as_too_long() -> None:
    many = "{" + ",".join(f"n{k}" for k in range(BRACE_WORD + 1)) + "}"
    assert vault_reason(f"cat notes/{many}.md", WIN_ROOTS, WIN) == MSG_TOO_LONG
    assert vault_reason(f"echo {many}", WIN_ROOTS, WIN) is None
    few = "{" + ",".join(f"n{k}" for k in range(BRACE_WORD // 4)) + "}"
    assert vault_reason(f"cat notes/{few}.md", WIN_ROOTS, WIN) is None
    assert vault_reason(f"cat notes/{few} {few}/x {few}/y", WIN_ROOTS, WIN) is None


@pytest.mark.parametrize(
    "command",
    [
        "mkdir -p out/{2024..2026}/{01..12}/{01..31}",
        "mkdir -p data/{a..z}/{a..z}",
        "touch logs/{1..300}.log",
        "touch src/{a..z}{0..9}.txt",
        "rm -f build/part{000..499}.o",
    ],
)
def test_ordinary_short_commands_with_many_expansions_are_allowed(command: str) -> None:
    roots = _roots(
        "C:/work/proj", "C:/profiles/u/vault", "C:/profiles/u/AppData/Local/viki-agent/bot-memory"
    )
    assert vault_reason(command, roots, "C:/work/proj") is None


# The probe's plain spellings the check cannot see: the documented gaps (a folder holding a
# protected place, a bare name, a link), pinned so a fix shows up here.
@pytest.mark.parametrize(
    "command",
    [
        "git -C C:/vault checkout HEAD~3 -- memory",
        r"robocopy C:\tmp\x C:\vault /S",
        r"mklink /J C:\tmp\j C:\vault",
        r"rm -r C:\profiles\u\AppData\Local",
    ],
)
def test_known_gaps(command: str) -> None:
    assert vault_reason(command, WIN_ROOTS, WIN) is None


@pytest.mark.parametrize(("command", "cwd"), WIN_ALLOWED)
def test_allowed_windows(command: str, cwd: str | None) -> None:
    assert vault_reason(command, WIN_ROOTS, cwd) is None


@pytest.mark.parametrize(("command", "cwd"), POSIX_ALLOWED)
def test_allowed_posix(command: str, cwd: str | None) -> None:
    assert vault_reason(command, POSIX_ROOTS, cwd) is None


@pytest.mark.parametrize(
    ("home", "vault", "app_memory"),
    [
        ("C:/profiles/u", "C:/profiles/u/vault", "C:/data/bot-memory"),
        ("/home/u", "/home/u/vault", "/data/bot-memory"),
    ],
)
@pytest.mark.parametrize(
    ("command", "denied"),
    [
        ("cat ~/vault/memory/x", True),
        (r"type ~\vault\.claude\x", True),
        ("cat ~/vault/AGENTS.md", True),
        ("ls ~/vault/*", True),
        ("cat ~/vault/notes/x.md", False),
        ("cat ~/notes/AGENTS.md", False),
    ],
)
def test_home(
    monkeypatch: pytest.MonkeyPatch,
    home: str,
    vault: str,
    app_memory: str,
    command: str,
    denied: bool,
) -> None:
    monkeypatch.setenv("HOME", home)
    monkeypatch.setenv("USERPROFILE", home)
    reason = vault_reason(command, _roots(vault, vault, app_memory), vault)
    assert reason == (MSG_VAULT if denied else None)


@pytest.mark.parametrize(
    "command",
    ['cat "C:/my vault/memory/x"', r"cat C:/my\ vault/memory/x", "cat 'C:/my vault/AGENTS.md'"],
)
def test_vault_name_with_a_space(command: str) -> None:
    roots = _roots("C:/my vault", "C:/my vault", "C:/data/bot-memory")
    assert vault_reason(command, roots, "C:/my vault") == MSG_VAULT
    assert vault_reason('cat "C:/my vault/notes/x.md"', roots, "C:/my vault") is None


def test_too_long() -> None:
    command = "cat C:/vault/notes/x.md " + "a" * MAX_COMMAND
    assert vault_reason(command, WIN_ROOTS, WIN) == MSG_TOO_LONG
    assert vault_reason("a" * MAX_COMMAND, WIN_ROOTS, WIN) is None


def test_a_token_with_many_drive_paths_refuses() -> None:
    assert vault_reason("x=C:/a:C:/b:C:/c:C:/d", WIN_ROOTS, WIN) is None
    assert vault_reason("x=C:/a:C:/b:C:/c:C:/d:C:/e", WIN_ROOTS, WIN) == MSG_GUARD_FAILED


def test_roots_it_cannot_read_refuse() -> None:
    roots = _roots("vault", "vault", "data/bot-memory")
    assert vault_reason("ls", roots, None) == MSG_GUARD_FAILED
    # A Bot memory area at a drive's or the filesystem's top has no data folder to keep.
    for app_memory in ("C:/bot-memory", "/bot-memory"):
        assert vault_reason("ls", _roots(WIN, WIN, app_memory), None) == MSG_GUARD_FAILED


def test_lexical_only(monkeypatch: pytest.MonkeyPatch) -> None:
    """No filesystem call per token: link resolution and stat are never reached."""

    def boom(*args: object, **kwargs: object) -> None:
        raise AssertionError("filesystem access")

    monkeypatch.setattr("os.path.realpath", boom)
    monkeypatch.setattr("os.stat", boom)
    monkeypatch.setattr("os.lstat", boom)
    assert vault_reason("cat C:/vault/memory/x", WIN_ROOTS, WIN) == MSG_VAULT
    assert vault_reason("cat C:/vault/notes/x.md", WIN_ROOTS, WIN) is None
