"""Vault places in shell commands: which commands name the vault's memory, Bot memory, `.claude`
folders or instruction files. Fixture roots are fake paths, never a real folder: a Windows-style
set (`C:/vault`) and a POSIX-style set (`/vault`), both read as text on every platform."""

from __future__ import annotations

import time
from pathlib import Path

import pytest

from viki_agent.messaging.bot_fence import GUARD_DEADLINE_S, FenceRoots
from viki_agent.messaging.push_guard import (
    MAX_COMMAND,
    MSG_CLAUDE_HOME,
    MSG_DATA,
    MSG_GUARD_FAILED,
    MSG_TOO_LONG,
    MSG_VAULT,
)
from viki_agent.messaging.shell_paths import vault_reason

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
    started = time.perf_counter()
    vault_reason(command, WIN_ROOTS, WIN)
    assert time.perf_counter() - started < GUARD_DEADLINE_S * 0.75


@pytest.mark.parametrize("unit", ["`a`", "g`x`it ", "C:/a/${x}/", "$x "])
def test_every_claude_home_keeps_the_longest_command_quick(unit: str) -> None:
    # The most homes a launch has: the user's two, the app's and 8 accounts.
    accounts = tuple(f"D:/accounts/a{n}" for n in range(8))
    roots = _home_roots(HOME_TREE, (*HOMES[:2], "C:/moved/.claude", *accounts))
    started = time.perf_counter()
    vault_reason(_fill(unit), roots, HOME_TREE)
    assert time.perf_counter() - started < GUARD_DEADLINE_S * 0.75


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
