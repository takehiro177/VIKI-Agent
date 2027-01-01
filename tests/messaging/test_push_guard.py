"""The push guard's table: which shell commands it refuses as a push or a GitHub write."""

from __future__ import annotations

import itertools
import string
import time

import pytest

from viki_agent.messaging.bot_fence import GUARD_DEADLINE_S
from viki_agent.messaging.push_guard import (
    EXPANSION_PASSES,
    MAX_COMMAND,
    MSG_BRACKET,
    MSG_DATA,
    MSG_GITHUB,
    MSG_GUARD_FAILED,
    MSG_PUSH,
    MSG_TOO_LONG,
    MSG_VAULT,
    _pieces,
    command_of,
    expansion_variants,
    push_reason,
)


def shell_variants(command: str) -> tuple[list[str], list[str]]:
    """The command's two token lists: the backtick deleted, then as a separator."""
    kept, split = (_pieces(command, tick_splits=ticks) for ticks in (False, True))
    return [p.text for p in kept], [p.text for p in split]


# AC-5's allowed rows first, then everyday reads and local work the guard must leave alone.
ALLOWED = [
    "git status",
    'git commit -m "fix push"',
    "git log --grep push",
    "git diff",
    "git -C x log",
    "gh pr view 5",
    "gh api repos/o/r/pulls",
    "gh api --method GET x",
    "git commit -m 'feat: push guard' && git log --oneline",
    'git -C x commit -m "fix push"',
    "git -C x stash push -m wip",
    "git stash push",
    "git --git-dir=x/.git log",
    "git --work-tree=x status",
    "git -c core.pager=cat log",
    "git --no-pager -C x diff",
    "git help push",
    "git config --get user.name",
    'git config user.name "A B"',
    "git fetch origin && git rebase origin/main",
    "git remote -v",
    r"C:\tools\Git\cmd\git.exe status",
    'bash -c "git status"',
    "cmd /c git status",
    'powershell -c "& git status"',
    "git status\r\ngit diff",
    "git status\ngit add -A",
    "git",
    "git --version",
    "uv run pytest -q tests/messaging",
    "echo pushing ahead",
    "gh pr view 5 --comments",
    "gh pr list --state open",
    "gh pr diff 5",
    "gh pr checks 5 --watch",
    "gh pr status",
    "gh issue view 3",
    "gh issue list",
    "gh issue status",
    "gh repo view o/r",
    "gh repo list o",
    "gh run view 7 --log",
    "gh run list",
    "gh run watch 7",
    "gh release view v1",
    "gh release list",
    "gh workflow view ci",
    "gh workflow list",
    "gh search prs --author x",
    "gh auth status",
    "gh status",
    "gh",
    "gh --version",
    "gh --help",
    "gh api -X GET x",
    "gh api -XGET x",
    "gh api -X=GET x",
    "gh api --method=get x",
    "gh api repos/o/r/pulls --paginate -q .[].title",
    "gh api -i repos/o/r",
    'gh api -H "Accept: application/vnd.github.diff" repos/o/r/pulls/5',
    "gh.exe pr view 5",
]

# AC-5's denied rows, then the spellings the brief and the plan's blast-radius list name.
PUSH = [
    "git push",
    "git -C x push",
    "git -c k=v push",
    "FOO=1 git push",
    "command git push",
    "/usr/bin/git push",
    r'"C:\Program Files\Git\cmd\git.exe" push',
    'bash -c "git push"',
    "sh -c 'git push'",
    'powershell -c "& git push"',
    "cmd /c git pu^sh",
    "git -c alias.p=push p",
    "git config alias.p push",
    "git lfs push",
    "git-push",
    "git credential fill",
    # Chains, CR and newlines.
    "git status && git push",
    "git status; git push",
    "git status || git push origin main",
    "git status\ngit push",
    "git status\r\ngit push",
    "git status\rgit push",
    # Substitution.
    "echo $(git push)",
    "x=$(git push origin main)",
    "echo `git push`",
    "git $(echo push)",
    "git `echo push`",
    # PowerShell and cmd.
    "& git push",
    '& "git.exe" push',
    "&git push",
    "git.exe push",
    "GIT push",
    "Git.EXE push",
    "git.cmd push",
    r"C:\tools\git.exe. push",
    "git.exe::$DATA push",
    'cmd /c "git push"',
    "pwsh -Command git push",
    'iex "git push"',
    "Invoke-Expression 'git push origin'",
    "Start-Process git -ArgumentList push",
    "Start-Process -FilePath git.exe -ArgumentList 'push origin'",
    "& git @('push')",
    "git --% push",
    # Wrappers and environment prefixes.
    "env git push",
    "env -i PATH=/usr/bin git push",
    "exec git push",
    "nohup git push &",
    "FOO=1 BAR=2 git push",
    "$env:FOO=1; git push",
    "xargs git push < refs.txt",
    "echo push | xargs git",
    "python -c \"import subprocess; subprocess.run(['git', 'push'])\"",
    "node -e \"require('child_process').execSync('git push')\"",
    # Options before the subcommand.
    "git -C x -c k=v --no-pager push",
    "git --git-dir=x/.git push",
    "git --git-dir x/.git push",
    "git --work-tree=x push",
    "git --work-tree x --namespace n push",
    "git --config-env=a.b=V push",
    "git --unknown-option x push",
    "git --unknown-option x y push",
    'git -c "user.name=a b" push',
    'git -C "my dir" push',
    r"git -C my\ dir push",
    "git -C a,b push",
    "git -c a.b={x,y} push",
    'git -c "a.b=x y" credential fill',
    # Aliases and token sources.
    "git -c ALIAS.p=push p",
    "git -c alias.p='!git push' p",
    "git config --global alias.p push",
    'git config set alias.p "push origin"',
    "git config --file .git/config Alias.P push",
    "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push git p",
    "git --config-env=alias.p=VAR p",
    "git credential-manager get",
    "git-credential-manager get",
    "git credential-store get",
    # Other pushing commands.
    "git lfs push origin main",
    "git-lfs push origin main",
    "git subtree push --prefix=x origin main",
    "git subtree -P x push o main",
    "git send-pack origin",
    "git http-push url",
    "git-send-pack origin",
    "git-http-push url",
    "git remote-https origin https://example.invalid/r.git",
    # Escapes and expansion in the words.
    r"gi\t push",
    "gi`t push",
    r"git pu\sh",
    "git pu`sh",
    'git "pu"sh',
    "git pu''sh",
    "git p\\\nush",
    "cmd /c git pu^\r\nsh",
    "git {push,}",
    "git p{u,x}sh",
    "{git,push}",
    "git $X",
    "git $SUB origin",
    "git %SUB%",
    "git *",
]

GITHUB = [
    *(f"gh pr {verb} 5" for verb in ("create", "merge", "ready", "edit", "close", "comment")),
    "gh pr review 5 --approve",
    "gh api -X POST repos/o/r/issues",
    "gh api -XPATCH repos/o/r",
    "gh api --method=delete repos/o/r",
    "gh api repos/o/r/issues -f a=b",
    "gh api repos/o/r/issues -F a=1",
    "gh api repos/o/r/issues --field a=1",
    "gh api repos/o/r/issues --raw-field a=b",
    "gh api repos/o/r/issues --input f",
    "gh repo create o/r",
    "gh repo delete o/r",
    "gh repo edit o/r",
    "gh release create v1",
    "gh release delete v1",
    "gh release upload v1 f",
    "gh issue create",
    "gh issue comment 3",
    "gh issue close 3",
    "gh workflow run ci",
    "gh secret set X",
    "gh auth token",
    "gh alias set p 'pr create'",
    # More spellings.
    "gh api -X=POST x",
    "gh api --method POST x",
    "gh api --METHOD=put x",
    "gh api -iXPOST x",
    "gh api -fa=b x",
    "gh api -Fa=1 x",
    "gh api --field=a=1 x",
    "gh api --input=- x",
    "gh api x -X GET,POST",
    "gh api x -X $M",
    "gh api x -$F a=b",
    "gh api graphql -f query=x",
    "gh api x -X",
    "gh auth status -t",
    "gh auth status --show-token",
    "gh auth status -at",
    "gh auth git-credential get",
    "gh auth login",
    "gh pr --title view create",
    "gh -R o/r pr create",
    "gh --repo o/r pr view 5",
    "gh pr checkout 5",
    "gh pr ls",
    "gh p",
    "gh help",
    "gh extension install o/x",
    "gh run download 7",
    "gh pr {create,view}",
    "gh pr c{reate,}",
    "gh $(echo pr) create",
    "gh pr view 5 && gh pr merge 5",
    "gh pr view 5\ngh pr merge 5",
    "gh.exe pr create",
    r"C:\tools\gh.exe pr merge 5",
    'bash -c "gh pr create --fill"',
    "& gh issue create",
    "gh --verbose",
]


# The blast-radius probes' push spellings (C:/tmp/ba-br): every command git or gh runs for us
# from an environment value or an `ext::` URL, bash `$'…'`/`$"…"` quoting and PowerShell's `(…)`
# in git's subcommand place; the first four really pushed to a local bare repo.
PROBE_PUSH = [
    # A command in an environment value.
    'GIT_EDITOR="git push origin HEAD #" git commit',
    'GIT_SEQUENCE_EDITOR="git push origin HEAD #" git rebase -i HEAD~1',
    'GIT_EXTERNAL_DIFF="git push origin HEAD:refs/heads/main #" git diff',
    'EDITOR="git push origin HEAD #" git commit',
    'VISUAL="git push origin HEAD #" git commit',
    'GIT_SSH_COMMAND="git push origin HEAD #" git fetch',
    "GIT_CONFIG_PARAMETERS=\"'core.editor=git push origin HEAD #'\" git commit",
    "GIT_CONFIG_PARAMETERS=\"'alias.st=push'\" git st",
    'BROWSER="git push origin HEAD -o" gh pr view 5 --web',
    'BROWSER="git push" gh pr view 5 --web',
    'GH_PAGER="git push" gh pr view 5',
    '$env:GIT_EDITOR="git push origin HEAD #"; git commit',
    '$env:GIT_EDITOR = "git push origin HEAD #"; git commit',
    'cmd /c "set GIT_EDITOR=git push origin HEAD #&& git commit"',
    'set "GIT_EDITOR=git push" && git commit',
    "X=git push",
    # Remote-helper transports and the switches that open `ext::`.
    'git -c protocol.ext.allow=always ls-remote "ext::git push origin HEAD:refs/heads/main"',
    'git -c protocol.ext.allow=always fetch "ext::git push origin HEAD"',
    "git -c protocol.ext.allow=always ls-remote ext::sh",
    "git -c protocol.ext.allow=user ls-remote ext::sh",
    "git -c protocol.allow=always ls-remote ext::sh",
    "git -c Protocol.Ext.Allow=ALWAYS fetch x",
    "git config protocol.ext.allow always",
    "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=protocol.ext.allow GIT_CONFIG_VALUE_0=always git fetch x",
    "GIT_ALLOW_PROTOCOL=ext git ls-remote ext::sh",
    'git ls-remote "ext::git push origin HEAD"',
    'git ls-remote "foo::git push origin HEAD"',
    # bash ANSI-C and locale quoting.
    "$'git' push",
    '$"git" push',
    "$'/usr/bin/git' push",
    "env $'git' push",
    "git $'push'",
    # PowerShell's subexpression in git's subcommand place.
    "git (echo push)",
    "git (Write-Output push)",
    "git -C C:/w (echo push)",
    "git ('push')",
    "git(echo push)",
    "& git (echo push) origin HEAD:refs/heads/main",
    "git -c k=v (echo status)",
]

PROBE_GITHUB = [
    "$'gh' pr create --fill",
    '$"gh" pr merge 5',
    'git -c protocol.ext.allow=never ls-remote "ext::gh pr create --fill"',
    'BROWSER="gh pr create --fill" gh pr view 5 --web',
    "gh pr (echo create) --fill",
    "gh api graphql -f query='mutation{x}'",
    "gh api graphql -F query=@m.graphql",
    "gh api -X GET --method POST repos/o/r/issues",
    "gh api --input=f.json repos/o/r/issues",
    "echo host=github.com | gh auth git-credential get",
    "gh extension exec foo",
    r'"C:\Program Files\GitHub CLI\gh.exe" pr create --fill',
    r"C:\PROGRA~1\GITHUB~1\gh.exe pr merge 5",
]

# Probe rows the guard leaves alone: reads, local work and the controls.
PROBE_ALLOWED = [
    "GH_HOST=example.com gh pr view 5",
    "gh api -XGET repos/o/r",
    "gh api --method get repos/o/r",
    "gh api --method=Get repos/o/r",
    "gh api -H 'X-HTTP-Method-Override: DELETE' repos/o/r",
    "gh run watch 123",
    "GIT_EDITOR=true git commit --amend",
    'GIT_SSH_COMMAND="ssh -i key" git fetch',
    "git -c protocol.ext.allow=never fetch origin",
    "git -c protocol.allow=never fetch origin",
    "FOO=1 git status",
    "$env:FOO=1; git status",
    'cmd /c "set X=1&& git status"',
    "git log (Get-Date)",
    "printf $'a\\nb'",
    'echo $"text"',
]

# Known gaps, pinned so a fix shows up here: the guard cannot see these (the docs list them).
PROBE_GAPS = [
    "\uff47\uff49\uff54 push",  # full-width letters: not a command any shell runs
    "$'\\147it' push",  # an escape spells the word: encoded text
    "git -c include.path=C:/tmp/x.cfg st",  # an alias in a file
    "git lfs pre-push origin",
    "git town ship",
    "git-town sync",
    "gh api graphql",  # a POST with an empty body: no change
    "curl -H 'Authorization: token x' -X POST https://api.github.com/repos/o/r/pulls",
]


# Security review round 1 (C:/tmp/ba-rv1): an expansion inside the command word and
# PowerShell's typographic quotes hide git or gh; the first six really pushed to a local bare
# repo in bash or PowerShell.
REVIEW_PUSH = [
    "git${IFS}push",
    "gi$()t push",
    "g${x}it push",
    "& \u2018git\u2019 push",
    "& \u201cgit\u201d push",
    '& "g$()it" push',
    "g$@it push",
    "g%PATH:~0,0%it push",
    # More of the same: each expansion form and each typographic quote.
    "git$IFS'push'",
    "gi$(:)t p$()ush",
    "g$1it push",
    "g$-it push",
    "\u201agit\u201b push",
    "git \u201epush\u201d",
]
REVIEW_GITHUB = ["g${x}h pr create", "& \u2018gh\u2019 pr merge 5"]
# Expansions and typographic quotes in ordinary reads and local work stay allowed.
REVIEW_ALLOWED = [
    'git commit -m "$MSG"',
    "git log --format=%H%n%s",
    "git -C $WT status",
    "gh pr view $N",
    "gh api repos/$OWNER/r/pulls",
    "git commit -m \u201cfix push\u201d",
    "echo ${HOME}/push",
    "$env:FOO=1; git status",
]


@pytest.mark.parametrize("command", REVIEW_PUSH)
def test_review_push_denied(command: str) -> None:
    assert push_reason(command) == MSG_PUSH


@pytest.mark.parametrize("command", REVIEW_GITHUB)
def test_review_github_write_denied(command: str) -> None:
    assert push_reason(command) == MSG_GITHUB


@pytest.mark.parametrize("command", REVIEW_ALLOWED)
def test_review_allowed(command: str) -> None:
    assert push_reason(command) is None


# Security re-check round 2 (C:/tmp/ba-rv1/r2_rows.txt): nested expansions, a backtick
# substitution and `${IFS}` beside another expansion hid git or gh.
R2_PUSH = [
    "git${IFS}push origin HEAD",
    "git$IFS'push'",
    "g${x}it push",
    "gi$()t push",
    "gi$(:)t push",
    "g$@it push",
    "g%PATH:~0,0%it push",
    '& "g$()it" push',
    "& \u2018git\u2019 push",
    "& \u201cgit\u201d push",
    "gi$(echo $(true))t push",
    "gi`true`t push",
    "gi`:`t push",
    "g${x:-$(true)}it push",
    "git p${x}ush",
    "git${IFS}p${x}ush",
    "& \u2018git\u2019 'push'",
    '& "git\u2018 push',
    "g%x%it push",
    'cmd /c "g%PATH:~0,0%it push"',
    '& "g$null`it" push',
    "g${env:x}it push",
    '& "g$($null)it" push',
    "gi$''t push",
    "g$*it push",
    "gi$1t push",
]
R2_GITHUB = [
    "g${x}h pr create",
    "gh${IFS}pr${IFS}create",
    "g$()h pr create",
    "gh pr cre$()ate",
    "gh api -X${x}POST repos/o/r",
]
R2_ALLOWED = [
    'git -C "$WT" status',
    'cd "$WT" && uv run pytest',
    'echo "$MSG" | git commit -F -',
    'gh pr view "$N"',
    "npm test -- $ARGS",
    'git commit -m "fix $x"',
    "git log --format=%H -1",
    "for f in $(git ls-files); do echo $f; done",
    'uv run --directory "$HOME/x" pytest -q',
    "cat $LOCALAPPDATA/viki-agent-worktrees/0123/eng-card/README.md",
    'git diff "$BASE"...HEAD',
    "gh api repos/$OWNER/$REPO/pulls",
    "echo %CD% & git status",
    # PowerShell: a backtick escapes the next character or continues the line.
    'Write-Host "a`tb"',
    "Get-ChildItem `\n  -Force",
    'git commit -m "a `$x b"',
]


@pytest.mark.parametrize("command", R2_PUSH)
def test_round_two_push_denied(command: str) -> None:
    assert push_reason(command) == MSG_PUSH


@pytest.mark.parametrize("command", R2_GITHUB)
def test_round_two_github_write_denied(command: str) -> None:
    assert push_reason(command) == MSG_GITHUB


@pytest.mark.parametrize("command", R2_ALLOWED)
def test_round_two_allowed(command: str) -> None:
    assert push_reason(command) is None


# Fresh PR review (C:/tmp/ba-fr): a quoted value of `-C`, `-c` or `--git-dir` made the rest of the
# command unsure, so a card session (its folder the vault) could not commit with `git -C "<wt>"`.
# A value its own quotes close is one word; a value they do not close still reads as unsure.
_HEREDOC = "\"$(cat <<'EOF'\nfix: a thing\nEOF\n)\""
FRESH_ALLOWED = [
    f'git -C "C:/x/viki-agent-worktrees/abc" commit -m {_HEREDOC}',
    f'git -C "$WT" commit -m {_HEREDOC}',
    "git -C 'C:\\x\\wt' commit -m @'\nfix\n'@",
    'git -C "C:/x/wt" commit -m "bump to $5 tier"',
    'git -C "C:/x/wt" add src/{a,b}.py',
    'git -c "user.name=x" -C "C:/x/wt" commit -m "$MSG"',
    'git -C "C:/x/wt" commit -m "$(cat <<\'EOF\'\nfix(ui): keep focus\nEOF\n)"',
    'git --git-dir "C:/x/wt/.git" log --format=%H -1',
    'git --git-dir="C:/x/wt/.git" log --format=%H -1',
    "git -C 'C:/x/wt' -c 'user.email=a@b' commit -m \"$MSG\"",
]
FRESH_PUSH = [
    'git -C "x" push',
    'git -C "$WT" push',
    'git -C "x y" push',
    'git -C "$WT" "push"',
    'git -C "x" -c "a=b" push',
    'git -C "x push',
    'git -C "$(echo x)" push',
    # Quotes that do not close the word, or a value that may be more than one word.
    'git -C "a\\" status" push',
    "git -C 'a\\' status' push",
    'git -C "x"\\ status push',
    'git -C "x"` status push',
    'git -C "$@" status push',
    'git -C "%WT%" status push',
    "git -C \u201cx\u201d status push",
    'git -C "" status push',
    "git -C '' status push",
]


@pytest.mark.parametrize("command", FRESH_ALLOWED)
def test_fresh_review_allowed(command: str) -> None:
    assert push_reason(command) is None


@pytest.mark.parametrize("command", FRESH_PUSH)
def test_fresh_review_push_denied(command: str) -> None:
    assert push_reason(command) == MSG_PUSH


# Fresh review R4 (C:/tmp/ba-fr/git2): bash passes an empty quoted word on, and git reads an
# empty `-C` as "stay here", so `git -C "" push origin main` pushes; Windows PowerShell 5.1 drops
# the empty word, so `git -C "" x push` runs `git -C x push`. Both readings are checked.
EMPTY_PUSH = [
    'git -C "" push origin main',
    "git -C '' push origin main",
    "git -C $'' push",
    "git -C $'' push origin main",
    'git --namespace "" push origin HEAD:x',
    'git -C "" x push',
    'git -c "" push',
    'git -c "" push origin main',
    'git --git-dir "" push',
    'git --git-dir "" push origin main',
    'git -C """" push origin main',
    "git -C \u2018\u2019 push origin main",
    'git -C "" -C "" push origin main',
]
EMPTY_ALLOWED = [
    'git -C "" status',
    'git -C "C:/x/viki-agent-worktrees/abc" commit -m "$(cat <<\'EOF\'\nfeat(kanban): x\nEOF\n)"',
    'git -C "$WT" commit -m "$(cat <<\'EOF\'\nfix\nEOF\n)"',
    'git commit -m ""',
    'git log --format=""',
    'echo "" && git status',
    "git -C '' log -1",
    "git -C \u2018\u2019 status",
    'gh pr view "" --json state',
]


# PR #72 review (pre-existing since #70): with an expansion removed (`-C "$WT"` read as `-C ""`,
# then dropped, or `-C $WT` read as `-C`), `-C` took the subcommand as its value, so the next word
# sat in the subcommand place and an ordinary commit refused. Such a variant now refuses only on
# a pushing word, a PowerShell `(...)` there, or a later push after an unsure option.
SHIFTED_ALLOWED = [
    'git -C "$WT" commit -m "fix: x"',
    'git -C "$WT" commit -m "feat(ui): x"',
    'git -C "${WT}" commit -m "docs: y"',
    'git -C $WT commit -m "fix: x"',
    'git -C "$WT" checkout -b viki/x',
    'git -C "$WT" rebase origin/main',
]
SHIFTED_PUSH = [
    'git -C "$E" x push',
    "git -C $E x push",
    'git -C "$E" x (echo push)',
    'git -C "$E" "a b" push',
    "gi${x}t -C a push",
    "git pu${x}sh",
]


@pytest.mark.parametrize("command", SHIFTED_ALLOWED)
def test_a_removed_expansion_does_not_shift_an_ordinary_command(command: str) -> None:
    assert push_reason(command) is None


@pytest.mark.parametrize("command", SHIFTED_PUSH)
def test_a_removed_expansion_still_finds_a_shifted_push(command: str) -> None:
    assert push_reason(command) == MSG_PUSH


@pytest.mark.parametrize("command", EMPTY_PUSH)
def test_an_empty_quoted_word_is_read_kept_and_dropped(command: str) -> None:
    assert push_reason(command) == MSG_PUSH


@pytest.mark.parametrize("command", EMPTY_ALLOWED)
def test_an_empty_quoted_word_alone_is_allowed(command: str) -> None:
    assert push_reason(command) is None


# Fresh review R5: the shell removes a redirection (its operator, its target and a file
# descriptor glued to the operator) before git or gh sees the words, so `git >x push` runs
# `git push`. A redirection in the option area is skipped like an option.
REDIRECT_PUSH = [
    "git >x push origin",
    "git -C a >x push origin",
    "git 2>x push",
    "git 2>&1 push",
    "git >>x push",
    "git <in push",
    "git &>x push",
    "git *>x push",
    "git 2>$null push",
    "git >nul push",
    "git 2>nul push",
    'git -C "" >x push',
    "git -c a=b 2>/dev/null push",
    "git > x push",
    "git>x push",
    "git >&- push",
    "git 2>&- push",
    "git <<<x push",
    "git <<EOF push\nx\nEOF",
    "git <<'EOF' push\nx\nEOF",
    "git -C >x a push",
    'git >"a status" push',
    "git lfs 2>x push origin",
    "git-lfs >x push origin",
    "git >x 2>y -C a push",
    # bash's named file descriptor: `{fd}>x` opens a new descriptor and names it.
    "git {fd}>x push",
    "git {out}>>log push origin",
    "git -C a {fd}<in push",
]
REDIRECT_GITHUB = [
    "gh 2>x pr create",
    "gh >x api -X POST y",
    "gh api -X >GET POST y",
    "gh api --method >GET POST y",
    "gh pr 2>x create",
    'gh api -X >"a GET" POST y',
    'gh >"a pr" view x',
]
REDIRECT_ALLOWED = [
    "git status >x",
    "git log --oneline >log.txt 2>&1",
    "git diff > a.patch",
    "git commit -m x 2>&1 | tail -3",
    'git -C "C:/x/viki-agent-worktrees/abc" status 2>&1',
    "gh pr view 1 >x",
    "git rev-parse HEAD 2>/dev/null",
    "git 2>/dev/null status",
    'git 2>"$LOG" status',
    "git 2>$null log -1",
    "git -C a 2>&1 status",
    "gh 2>x pr view 1",
    "gh --version >x",
]


@pytest.mark.parametrize("command", REDIRECT_PUSH)
def test_a_redirection_in_the_option_area_is_skipped(command: str) -> None:
    assert push_reason(command) == MSG_PUSH


@pytest.mark.parametrize("command", REDIRECT_GITHUB)
def test_a_redirection_before_a_gh_write_is_skipped(command: str) -> None:
    assert push_reason(command) == MSG_GITHUB


@pytest.mark.parametrize("command", REDIRECT_ALLOWED)
def test_a_redirection_around_a_read_is_allowed(command: str) -> None:
    assert push_reason(command) is None


# Security review of public main (fix2): a quoted span holding only separators was split apart
# and dropped, so an option took the next word as its value (`git --namespace "(" push origin
# HEAD:x` pushed into a local bare repo). It is one word now, and a `<` or `>` inside it is no
# redirection; a quote-holding token the split leaves empty stays as a loose word.
SPAN_PUSH = [
    'git --namespace " " push origin HEAD:x',
    'git -C " " push origin main',
    'git --namespace "(" push origin HEAD:x',
    "git --namespace ' ' push origin HEAD:x",
    'git -c " " push',
    'git --git-dir "(" push',
    'git -C " " >x push',
    'git -C ">" push origin main',
    'git -C "|;&" push origin main',
    "git -C ' \"' push origin main",
    "git -C \u2018 \u2019 push origin main",
    "git -C ^ push origin main",
]
SPAN_ALLOWED = [
    'git commit -m " "',
    'git log --grep "a > b"',
    'git commit -m "fix (ui)"',
    'echo ">" && git status',
    'git -C "C:/w/wt" commit -m "x > y; z"',
    'gh pr view 1 --json "title,body"',
    'git -C " " status',
    'git -C "$WT" `\n  commit -m x',
]


@pytest.mark.parametrize("command", SPAN_PUSH)
def test_a_quoted_span_of_separators_is_one_word(command: str) -> None:
    assert push_reason(command) == MSG_PUSH


@pytest.mark.parametrize("command", SPAN_ALLOWED)
def test_a_quoted_span_of_separators_alone_is_allowed(command: str) -> None:
    assert push_reason(command) is None


def test_a_quoted_span_of_separators_keeps_its_text() -> None:
    assert shell_variants('git -C " " x')[0] == ["git", "-C", " ", "x"]
    assert shell_variants('echo "(" "a b"')[0] == ["echo", "(", "a", "b"]


# The same review: a value counted as closed by its own quotes while holding a `"` in single
# quotes, or a doubled quote. Windows PowerShell 5.1 passes that `"` on bare, so Git's argument
# parser joins it with the next word: `git -C 'a"' 'x"' push` ran `git -C "a x" push` and pushed
# into a local bare repo. Such a value is loose now. A `'` in double quotes keeps it closed.
MIXED_PUSH = [
    "git -C 'a\"' 'x\"' push origin main",
    'git -C "a""" "x""" push origin main',
    "git -C 'a\"' push origin HEAD '\"'",
    'git -C "a\'""" push x',
    "git -C 'a''b' x push",
    "git -c 'a=\"b' x push",
]
MIXED_ALLOWED = [
    'git -C "C:/w/O\'Brien/wt" commit -m "$(cat <<\'EOF\'\nfix: x\nEOF\n)"',
    'git -c "user.name=O\'Brien" commit -m "$MSG"',
    'git -C "a\'" x push',
]


@pytest.mark.parametrize("command", MIXED_ALLOWED)
def test_an_apostrophe_in_double_quotes_keeps_a_value_closed(command: str) -> None:
    assert push_reason(command) is None


@pytest.mark.parametrize("command", MIXED_PUSH)
def test_a_value_holding_another_quote_is_not_closed(command: str) -> None:
    assert push_reason(command) == MSG_PUSH


# With Git's `help.autocorrect` on, Git runs an unknown subcommand as the command closest to it,
# so `git -c help.autocorrect=immediate pusj` pushes. The owner's own Git config may turn it on
# out of the guard's sight, so a command naming the setting refuses, and so does an unknown
# subcommand within Git's own similarity limit of a pushing name. Git's own commands near one
# (`pull`, `p4`, `gui`, `lfs`) run as typed.
AUTOCORRECT_PUSH = [
    "git -c help.autocorrect=immediate pusj origin HEAD",
    "git config --global help.autocorrect immediate",
    "git pusj",
    "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=help.autocorrect GIT_CONFIG_VALUE_0=immediate git pusj",
    "git -c help.autocorrect=1 psuh",
    "git -c help.autocorrect=prompt pusj",
    # More spellings of the setting, and other misspellings Git corrects to a pushing name.
    "git -c Help.AutoCorrect=1 status",
    "GIT_CONFIG_PARAMETERS=\"'help.autocorrect=1'\" git status",
    "git uphs origin main",
    "git pshx",
    "git PUSJ",
    "git snd-pack origin",
    "git credentail fill",
    "git remot-https origin https://example.invalid/r.git",
    "git lsf push origin main",
    "git subtre push --prefix=x origin main",
]
AUTOCORRECT_ALLOWED = [
    "git status",
    "git stash",
    "git show",
    "git pull",
    "git log --oneline",
    "gh pr view 1",
    "gh run list",
    "git prune",
    "git pull --rebase origin main",
    "git p4 sync",
    "git gui",
    "git repack -ad",
    "git remote -v",
    "git lfs ls-files",
    "git rm push.txt",
    "git log push",
    "git lsf ls-files",
    "git stash push -m wip",
]


@pytest.mark.parametrize("command", AUTOCORRECT_PUSH)
def test_autocorrect_to_a_pushing_name_is_refused(command: str) -> None:
    assert push_reason(command) == MSG_PUSH


@pytest.mark.parametrize("command", AUTOCORRECT_ALLOWED)
def test_real_commands_near_a_pushing_name_are_allowed(command: str) -> None:
    assert push_reason(command) is None


# A glob in the program name, or cmd's delayed expansion (`!X!`), can hide git or gh:
# `/mingw64/bin/gi?.exe push` pushes in Git Bash. A glob is matched against git, gh and the
# git-<pushing name> programs; `*` alone matches every program and is not read as one.
GLOB_PUSH = [
    "/mingw64/bin/gi?.exe push -q origin HEAD:refs/heads/viaglob",
    "/c/Program\\ Files/Git/cmd/gi*.exe push",
    "& (gcm gi*) push",
    'cmd /v:on /c "g!PATHEXT:~0,0!it push"',
    # More of the same: a class, an extension glob, a git-<pushing name> program.
    "/usr/bin/g[i]t push",
    "[g]it push",
    "git.??? push",
    "/mingw64/libexec/git-core/git-pu?h origin",
    "/mingw64/libexec/git-core/*-push origin",
    "& (Get-Command -Name G?T) push",
]
GLOB_GITHUB = [
    "/c/Program\\ Files/GitHub\\ CLI/g?.exe pr merge 1",
    "& (gcm g?) pr create",
    'cmd /v:on /c "g!X!h pr merge 1"',
]
GLOB_ALLOWED = [
    "ls *.py",
    "git add src/*.ts",
    "cp build/* out/",
    'find . -name "*push*"',
    "ls tests/messaging/*push*",
    "find . -name '*git*'",
    "/mingw64/bin/gi?.exe status",
    "& (gcm gi*) log -1",
    "gh api repos/o/r/pulls -q .[].title",
    'git commit -m "why not?"',
    "echo hi! there!",
    'cmd /v:on /c "echo !X! && git status"',
]


@pytest.mark.parametrize("command", GLOB_PUSH)
def test_a_glob_or_delayed_expansion_hiding_git_is_refused(command: str) -> None:
    assert push_reason(command) == MSG_PUSH


@pytest.mark.parametrize("command", GLOB_GITHUB)
def test_a_glob_or_delayed_expansion_hiding_gh_is_refused(command: str) -> None:
    assert push_reason(command) == MSG_GITHUB


@pytest.mark.parametrize("command", GLOB_ALLOWED)
def test_globs_and_bangs_in_reads_are_allowed(command: str) -> None:
    assert push_reason(command) is None


# A class holding `]`, an escaped `]` or a POSIX class runs git in Git Bash; cmd's `%...%` and
# `!...!` hide git when they hold a space; Git picks a misspelled token source or remote helper
# the list omits when an install has it (git-credential-helper-selector does).
REVIEW_PUSH = [
    "/mingw64/bin/[[:lower:]]it.exe push origin HEAD",
    "/mingw64/bin/g[]i]t.exe push origin HEAD",
    "/usr/bin/[[:lower:]]it push",
    "/usr/bin/g[\\]i]t push",
    "/usr/bin/g[[=i=]]t push",
    r'cmd /v:on /c "g!ProgramFiles:C:\Program Files=!it push"',
    r'cmd /c "g%ProgramFiles:C:\Program Files=%it push"',
    "git credentail-helper-selector get",
    "git credentail-manager-core get",
    "git credentail-anything get",
    "git remot-gcrypt origin",
]
REVIEW_GITHUB = ["/mingw64/bin/g[]h] pr merge 1"]
# A glob among a file command's operands is a file name, so it must not refuse.
REVIEW_ALLOWED = ["ls g* docs", "mv *t* backup/", "cp *i* out/"]
# A glob anywhere else is still read as a program, and Git's own dashed commands near a helper
# family run as typed.
STILL_REFUSED = [
    "ls $(/mingw64/bin/gi?.exe push)",
    "ls x && /mingw64/bin/gi?.exe push",
    "ls `/mingw64/bin/gi?.exe push`",
    'bash -c "/mingw64/bin/gi?.exe push"',
    "env /mingw64/bin/gi?.exe push",
    "[g][i][t] push",
]
STILL_ALLOWED = [
    "git rev-parse HEAD",
    "git rev-list -n1 HEAD",
    "git merge-base a b",
    "git merge-tree a b",
    "git fmt-merge-msg",
    "git get-tar-commit-id",
]


@pytest.mark.parametrize("command", REVIEW_PUSH + STILL_REFUSED)
def test_review_push_spellings_are_refused(command: str) -> None:
    assert push_reason(command) == MSG_PUSH


@pytest.mark.parametrize("command", REVIEW_GITHUB)
def test_review_github_spellings_are_refused(command: str) -> None:
    assert push_reason(command) == MSG_GITHUB


@pytest.mark.parametrize("command", REVIEW_ALLOWED + STILL_ALLOWED)
def test_review_reads_are_allowed(command: str) -> None:
    assert push_reason(command) is None


# A class holding a quoted or escaped space runs git in Git Bash, and no reading of the class can
# tell every such member apart, so a program name holding a `[...]` pattern refuses whatever the
# class holds; the tests `[` and `[[` still run.
BRACKET_PUSH = [
    '/mingw64/bin/g[" i"]t.exe push',
    "/mingw64/bin/g['i ']t.exe push",
    "/mingw64/bin/g[i\\ ]t.exe push",
    "[g][i][t] push",
    "g[]i]t.exe push",
    "/usr/bin/[[:lower:]]it push",
    'bash -c "g[i]t push"',
    'bash -c "g[x]t push"',
    "env g[i]t push",
    "xargs g[i]t",
    # The same in a wrapper's program or a `-c` string, and after an assignment.
    'env /mingw64/bin/g[" i"]t.exe push',
    "bash -c 'g[\" i\"]t push'",
    'bash -c "g[\\" i\\"]t push"',
]
# A class that names no git or gh refuses for the pattern alone, and says so.
BRACKET_ONLY = [
    "./build[1].sh",
    "X=1 ./build[1].sh",
    "echo x; ./b[1].sh",
    "echo $(./b[1].sh)",
]
BRACKET_ALLOWED = [
    "echo a[1]",
    "ls [abc]*.txt",
    'grep -E "[0-9]+" f',
    "test -f x",
    "[ -f x ] && git status",
    "[[ -n $x ]] && echo y",
    'if [ "$a" = b ]; then echo c; fi',
    # Brackets in operands, quoted text and here-doc bodies are not program names.
    'python -c "import sys; print(sys.argv[1])" x',
    "jq '.[0].name' f.json",
    "git commit -m \"$(cat <<'EOF'\nfix: x\n\n[skip ci]\nEOF\n)\"",
    "cat > setup.cfg <<'EOF'\n[metadata]\nname = x\nEOF",
    "cat > a.toml <<EOF\n[tool.ruff]\nEOF\ngit status",
    "find . -name '[a]*'",
    "uv run pytest tests/a.py::test_x[1]",
]


@pytest.mark.parametrize("command", BRACKET_PUSH)
def test_a_bracket_pattern_in_a_program_name_is_refused(command: str) -> None:
    assert push_reason(command) == MSG_PUSH


@pytest.mark.parametrize("command", BRACKET_ONLY)
def test_a_bracket_pattern_naming_no_git_says_why(command: str) -> None:
    assert push_reason(command) == MSG_BRACKET


@pytest.mark.parametrize("command", BRACKET_ALLOWED)
def test_brackets_outside_program_names_are_allowed(command: str) -> None:
    assert push_reason(command) is None


# Everyday PowerShell whose program word holds a type or an index: a static member, an indexed
# variable, an index on a group's value and a typed assignment. As a bash glob none can name a
# pushing program, cmd globs no program name, and PowerShell reads each as a value.
POWERSHELL_ALLOWED = [
    "[IO.File]::ReadAllText('x')",
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8; git status",
    "$a[0] = 1",
    "$env:X.Split(';')[0]",
    "(Get-ChildItem)[0].Name",
    "[int]$n = 3",
    # Close variants.
    "[System.IO.Path]::Combine($a[0], 'b')",
    "[Math]::Max([int]::MaxValue, 1)",
    "$lines[-1]",
    "$m.Groups[1].Value",
    "$env:Path[0]",
    "$x = (Get-Content f)[0]",
    "(Get-ChildItem)[0].FullName.Split('\\')[0]",
    "[string]$env:X = 'a'",
    "[int]$n = 3; git log -1",
    "[Console]::OutputEncoding",
    # An index after a variable may be a key, a variable or a range; after a group, a range.
    "$h['key'] = 1",
    '$h["key"]',
    "$h[$k] = 1",
    "$a[$i] = 1",
    "$lines[0..9]",
    "(Get-Content x)[0..9]",
    "foreach ($k in $h.Keys) { $n++; $h[$k] = 1 }",
    # The way out `MSG_BRACKET` names: put the value in a variable first.
    "$o = [pscustomobject]@{ Name = 'x' }",
    "$o = [ordered]@{}",
    "$null = $list.Add('x')",
    "$a = [string[]]('x','y')",
    "$x = [xml](Get-Content x)",
]
# What must still refuse: a pattern that may hide git, a typed variable not before `=`, an index
# glued to a substitution or an extended glob (`$(echo gi)[t]` runs git in bash), and every other
# rule after a boundary.
POWERSHELL_STILL_REFUSED = [
    ("[g]it push", MSG_PUSH),
    ("[IO.File]::x; g[i]t push", MSG_PUSH),
    ("$a[0]; [g]it push", MSG_PUSH),
    ("[guid]$x push", MSG_BRACKET),
    ("[Console]::OutputEncoding = [Text.Encoding]::UTF8; g[i]t push", MSG_PUSH),
    ("[Console]::OutputEncoding = 1; git push", MSG_PUSH),
    ("$a[0] = 1 | gh pr merge 1", MSG_GITHUB),
    ("(Get-ChildItem)[0].Name\n[g]it push", MSG_PUSH),
    ("& (gcm gi?)[0] push", MSG_PUSH),
    ("case x in (x)[g]it push;; esac", MSG_PUSH),
    ("$a[gp]*", MSG_BRACKET),
    ("$a[gi]*", MSG_BRACKET),
    ("$a[g]it push", MSG_PUSH),
    ("$a[x]; g[i]t push", MSG_PUSH),
    ("$(echo gi)[t] push", MSG_BRACKET),
    ("@(gi)[t] push", MSG_PUSH),
    # A group's digit index leaves a digit, which no pushing name holds; a range may leave `.`.
    ("@(1,2)[0]", MSG_BRACKET),
    ("env @(git)[0..9]exe push", MSG_PUSH),
    ("<(x)[0]", MSG_BRACKET),
    ("x)[0]", MSG_BRACKET),
    ("[int]$n =3", MSG_BRACKET),
    ("[int]$n\n= 3", MSG_BRACKET),
    ("[int]$n x = 3", MSG_BRACKET),
    ("[i*]$n = 3", MSG_BRACKET),
    ("[IO.File]::g[i]t", MSG_PUSH),
    ("[IO.File]::b[1]", MSG_BRACKET),
    ("$a[0]x", MSG_BRACKET),
    # A value as a statement's first word refuses; `MSG_BRACKET` says to assign it first.
    ("[pscustomobject]@{ Name = 'x' }", MSG_BRACKET),
    ("[ordered]@{}", MSG_BRACKET),
    ("[void]$list.Add('x')", MSG_BRACKET),
    ("[string[]]$a = 'x','y'", MSG_BRACKET),
    ("[xml](Get-Content x)", MSG_BRACKET),
]


@pytest.mark.parametrize("command", POWERSHELL_ALLOWED)
def test_powershell_types_and_indexes_are_allowed(command: str) -> None:
    assert push_reason(command) is None


@pytest.mark.parametrize(("command", "reason"), POWERSHELL_STILL_REFUSED)
def test_powershell_shapes_do_not_open_the_bracket_rule(command: str, reason: str) -> None:
    assert push_reason(command) == reason


def test_an_index_is_no_wider_than_its_variable() -> None:
    # bash reads `$a[t]` as `${a}` and then a class of `t`: at most `${a}t`, which the guard
    # leaves to the variable like any program built from one.
    assert push_reason("${a}t push") is None
    assert push_reason("$a[t] push") is None


# With extglob on, which a command can turn on out of sight (`bash -O extglob`, `BASHOPTS`), a
# group glued into a program name matches git or gh with no file in the folder. A group reads as
# a `*`, and like a class it refuses however the command goes on (`xargs g@(i)t`).
EXTGLOB_PUSH = [
    "shopt -s extglob\n/mingw64/bin/g@(i)t.exe push",
    "shopt -s extglob\ng@(i)t push",
    "shopt -s extglob\ng+(i)t push",
    "shopt -s extglob\ng!(x)t push",
    "shopt -s extglob\nenv g@(i)t push",
    "shopt -s extglob\n/mingw64/bin/git-@(p)ush",
    "shopt -s extglob\n/mingw64/bin/g+(i)t.exe push",
    "g@(i|x)t push",
    "g@(@(i))t push",
    "@(gi)t push",
    'bash -O extglob -c "g@(i)t push"',
    "xargs g@(i)t",
    "env @(g)it push",
    # `g*` may be git too, and Git may correct `pr` to `push`.
    "shopt -s extglob\ng@(h) pr merge 1",
]
EXTGLOB_GITHUB = ["shopt -s extglob\n@(g)h pr merge 1", "+(g)h issue close 1"]
# Groups among a file command's operands, PowerShell's arrays and calls, and a substitution.
EXTGLOB_ALLOWED = [
    "ls !(*.txt)",
    "rm -f @(a|b).tmp",
    "Write-Output @(1,2)",
    "$x = @(1,2)",
    "$n = 2*(3+4)",
    "if (!(Test-Path x)) { git status }",
    "echo $(git status)",
    "Get-Item foo(bar)",
    "python -c 'print(1)'",
]


@pytest.mark.parametrize("command", EXTGLOB_PUSH)
def test_an_extended_glob_hiding_git_is_refused(command: str) -> None:
    assert push_reason(command) == MSG_PUSH


@pytest.mark.parametrize("command", EXTGLOB_GITHUB)
def test_an_extended_glob_hiding_gh_is_refused(command: str) -> None:
    assert push_reason(command) == MSG_GITHUB


@pytest.mark.parametrize("command", EXTGLOB_ALLOWED)
def test_extended_globs_outside_program_names_are_allowed(command: str) -> None:
    assert push_reason(command) is None


# With extglob on, bash may match a program name that holds a `!(...)` group whatever follows the
# group in the word, so the group and the rest of its word read as an open end. The rows are
# words bash matches that an earlier reading missed.
NEGATED_GROUP_REFUSED = [
    ("{ \\g[i]*(t|y)*!(n)s* push; }", MSG_PUSH),
    ("/mingw64/bin/git.exe*!(n)q push", MSG_PUSH),
    ("/mingw64/bin/gh.exe*!(n)zz pr merge 1", MSG_GITHUB),
]


@pytest.mark.parametrize(("command", "reason"), NEGATED_GROUP_REFUSED)
def test_a_negated_group_leaves_the_program_name_open(command: str, reason: str) -> None:
    assert push_reason(command) == reason


# Pins for two readings, each a row that bash matches and that the guard would miss without it:
# the bash-escape reading in `_class_programs` and the `$'...'` decoding in
# `_Brackets.token`. The `held` reset in `_brackets` has no pin: its mutant's only miss is a glob
# of wildcards alone, a limit every reading shares.
READING_PINS = [
    ("env gi[r-u[.-.]]\\-pus[[:lower:]t'\n'] origin", MSG_PUSH),
    ("echo \\[ ; env $'g'[\"\r\"[[=i=]]t push", MSG_PUSH),
]


@pytest.mark.parametrize(("command", "reason"), READING_PINS)
def test_escapes_in_a_bracket_word_are_read_as_bash_reads_them(command: str, reason: str) -> None:
    assert push_reason(command) == reason


# Three everyday PowerShell shapes stay refused on purpose: their first word holds a class, and
# `MSG_BRACKET` tells the Bot to assign the value to a variable first.
DELIBERATE_BRACKET = [
    ("[void]$list.Add('x')", MSG_BRACKET),
    ("[string[]]$names = 'a','b'", MSG_BRACKET),
    ("@(1,2)[0]", MSG_BRACKET),
]


@pytest.mark.parametrize(("command", "reason"), DELIBERATE_BRACKET)
def test_three_powershell_shapes_stay_refused(command: str, reason: str) -> None:
    assert push_reason(command) == reason


# A class of any length matches one character, so one longer than the short reading's limit still
# hides git, after any word the bracket rule takes for the program.
_LONG = "g[" + "i" * 65 + "]t"
_LONG_POSIX = "g[" + "[:alpha:]" * 65 + "]t"
LONG_CLASS_PUSH = [
    "{ /mingw64/bin/" + _LONG + ".exe push; }",
    "env " + _LONG + " push",
    "exec " + _LONG + " push",
    "time " + _LONG + " push",
    "! " + _LONG + " push",
    "if " + _LONG + " push; then :; fi",
    "xargs " + _LONG,
    _LONG + " push",
    "env " + _LONG_POSIX + " push",
    "env g[" + "\\i" * 65 + "]t push",
    # A bracket expression may hold a bare or escaped `[`, an escaped `]`, a POSIX member next to
    # a bare `[`, or be negated, and still match the `i` of git.
    "{ /mingw64/bin/g[[" + "i" * 65 + "]t.exe push; }",
    "env g[[" + "i" * 65 + "]t push",
    "exec g[\\[" + "i" * 65 + "]t push",
    "env g[\\]" + "i" * 65 + "]t push",
    "env g[[:alpha:][" + "i" * 65 + "]t push",
    "env g[!abc" + "x" * 65 + "]t push",
    "env g[^abc" + "x" * 65 + "]t push",
    "env g[]" + "i" * 65 + "]t push",
    "env g[\\]\\[" + "i" * 65 + "]t push",
    "env g[" + "i" * 65 + "[[:alpha:]]t push",
    # A quoted `]` is a member, not the end, in the shell that runs the word.
    'env g[i"]"' + "i" * 65 + "]t push",
    "env g[i']'" + "i" * 65 + "]t push",
    'env g[i"]"iit]t push',
    "env g[i']'iit]t push",
    "bash -c \"env g[i']'" + "i" * 65 + ']t push"',
    'bash -c \'env g[i"]"' + "i" * 65 + "]t push'",
    'bash -c "env g[i\\"]\\"' + "i" * 65 + ']t push"',
    'env g[i\'"\'"]"' + "i" * 65 + "]t push",
]
# Long bracket text that is no glob in a program's place: quoted arguments, here-doc bodies and
# PowerShell values.
_NUMBERS = ", ".join(str(n) for n in range(70))
LONG_BRACKET_ALLOWED = [
    f'python -c "x = [{_NUMBERS}]; print(x)"',
    "jq '.[0:" + "9" * 70 + "]' f.json",
    "cat > a.toml <<'EOF'\n[" + "a" * 70 + "]\nEOF",
    'echo "[' + "a b " * 20 + ']"',
    "grep -E '[" + "a-z" * 25 + "]+' f",
    "$h['" + "k" * 70 + "'] = 1",
    'git commit -m "fix: [' + "x" * 70 + ']"',
]


@pytest.mark.parametrize("command", LONG_CLASS_PUSH)
def test_a_long_class_hiding_git_is_refused(command: str) -> None:
    assert push_reason(command) == MSG_PUSH


@pytest.mark.parametrize("command", LONG_BRACKET_ALLOWED)
def test_long_bracket_text_outside_program_names_is_allowed(command: str) -> None:
    assert push_reason(command) is None


# A bracket expression the class reading cannot take whole is read on its own from its `[`: one
# after an earlier `[` or quote on the line, one holding `]` in an equivalence or collating
# member, one holding a quoted line break. Each runs git or gh in Git Bash.
_I65 = "i" * 65
WHOLE_PUSH = [
    "echo [ $'\\'' ; env /mingw64/bin/g[[" + _I65 + "]t.exe push",
    "echo [ ; env g[i]t push",
    "echo [ $'\\'' ; env g[i]t push",
    'echo "it\'s" [ ; env gi[t] push',
    "echo [ ; { g[i]t push; }",
    "x=[a\nenv g[i]t push",
    "echo \\' [ ; time g[i]t push",
    # bash's `$'\''` is one quoted `'`, so the quoted `]` after it is a member.
    "echo $'\\'' ; env g[i']'x]t push",
    "env /mingw64/bin/gi[[=]=]t].exe push",
    'env /mingw64/bin/gi[[=]=]"t"].exe push',
    "env /mingw64/bin/gi[[.].]t].exe push",
    'env /mingw64/bin/g["\n"i]t.exe push',
    'env /mingw64/bin/g["\r"i]t.exe push',
    "env g['\n'i]t push",
    # The word around such an expression is read far enough to hold a helper's `-`.
    'env /mingw64/libexec/git-core/git-pus["\n"h] origin',
    'env /mingw64/libexec/git-core/git-credentia["\n"l] fill',
    # A name glob anchored at its start may be a `git-<name>` program without showing its `-`.
    "env /mingw64/libexec/git-core/g*sh origin",
    # For a character an equivalence member does not match, bash reads the `]` after it as a
    # member and the expression runs on: `[[=x=]][i]` matches `i`.
    "env g[[=x=]][i]t push",
    "env /mingw64/bin/[[=x=]][g]it.exe push",
    # Running on past two such members it may be the `g` of gh; the run is read as `?*`, which
    # may be git too.
    "env [[=x=]][[=y=]][g][h] pr merge 1",
    # A `[=` member runs to its `=]`, and an empty quoted word before a `]` leaves it the first
    # member.
    "env /mingw64/libexec/git-core/git-pu[s[=m\\[=]]h origin",
    'env g[""]i]t push',
    '{ g[!""]x]t push; }',
    # Git Bash deletes a carriage return no line feed follows.
    "gi\rt push",
    "env g\rit push",
]
WHOLE_GITHUB = [
    "env g[[=]=]h] pr merge 1",
    "env /mingw64/bin/g[[=]=]h].exe pr merge 1",
    'env g["\n"h] pr merge 1',
    "echo [ ; env g[h] pr merge 1",
    "g\rh pr merge 1",
]
# Ordinary lines: a Markdown-link search (a pattern of only wildcards is no program name) and
# PowerShell's indexes after indexes, read as the characters they match. A long class among a
# file command's operands is read whole, as a file name. A carriage return in ordinary text,
# read as a break or deleted, names no git.
WHOLE_ALLOWED = [
    "rg -o '\\[[^]]*\\]\\([^)]*\\)' README.md",
    "$m['k'][1]",
    "$a[0][1]",
    "$m['k'][1] = 2",
    "ls g[" + _I65 + "]t",
    "git status\r\ngit log -1",
    "echo a\rb && git status",
]
# What those two readings must not let through.
WHOLE_STILL_REFUSED = [
    ("env g?* push", MSG_PUSH),
    ("env $a[g][i]t push", MSG_PUSH),
    ("env /mingw64/bin/$a[g][i]t.exe push", MSG_PUSH),
    ("$a[g][h] pr merge 1", MSG_GITHUB),
    ("env [g][h] pr merge 1", MSG_GITHUB),
    # Removing the substitution leaves two classes, read as any two characters.
    ("$(echo gi)[t][0] push", MSG_GITHUB),
]


@pytest.mark.parametrize("command", WHOLE_PUSH)
def test_an_expression_read_on_its_own_hiding_git_is_refused(command: str) -> None:
    assert push_reason(command) == MSG_PUSH


@pytest.mark.parametrize("command", WHOLE_GITHUB)
def test_an_expression_read_on_its_own_hiding_gh_is_refused(command: str) -> None:
    assert push_reason(command) == MSG_GITHUB


@pytest.mark.parametrize("command", WHOLE_ALLOWED)
def test_ordinary_brackets_are_allowed(command: str) -> None:
    assert push_reason(command) is None


@pytest.mark.parametrize(("command", "reason"), WHOLE_STILL_REFUSED)
def test_wildcard_and_index_readings_still_refuse(command: str, reason: str) -> None:
    assert push_reason(command) == reason


def test_a_here_doc_body_keeps_its_verdict() -> None:
    assert push_reason("cat <<'EOF' > notes.txt\ngit push\nEOF") == MSG_PUSH


def test_expansion_variants_keep_their_contract() -> None:
    assert expansion_variants("git status") == ["git status"]
    assert expansion_variants("gi$(echo $(true))t push") == [
        "gi$(echo $(true))t push",
        "git push",
        "gi t push",
    ]
    assert expansion_variants("gi`:`t push")[1] == "git push"
    assert expansion_variants("git${IFS}p${x}ush")[1:] == ["git push", "git p ush"]


def test_nesting_deeper_than_the_passes_stays_out_of_sight() -> None:
    deep = "g" + "$(" * (EXPANSION_PASSES + 1) + ")" * (EXPANSION_PASSES + 1) + "it push"
    assert push_reason(deep) is None


def _fill(unit: str) -> str:
    return (unit * (MAX_COMMAND // len(unit) + 1))[:MAX_COMMAND]


# Shapes that make a scanner slow when each git or gh word reads the rest of the command: 100k
# characters would then hold the event loop for minutes.
@pytest.mark.parametrize(
    "unit",
    [
        "git;",
        "git\n",
        "x=git;",
        "git -x a ",
        "git -c'a' b ",
        "gh api -H a ",
        "git -C git -C ",
        "git lfs -a ",
        "gh api -X GET ",
        "gh auth status ",
        "g${x}it;",
        "${",
        "$(",
        # Round 2: backtick substitutions and nested expansions, removed pass after pass.
        "`a`",
        "g`x`it ",
        "git${IFS}",
        "$(" * 8 + ")" * 8,
        "$(" * 9 + ")" * 9,
        "g${x:-$(a)}it;",
        # R4: an empty quoted word adds a second reading that keeps it.
        'git -C "" ',
        '"" ',
        "git '' x ",
        'g${x}it -C "" ',
        # R5: redirections skipped in the option area and in a value's place.
        "git >x ",
        "git 2>&1 ",
        "git -C >x ",
        'git >"a ',
        "gh api -X >a ",
        "git lfs 2>x ",
        # fix2: quoted spans of separators and loose quote fragments.
        'git -C " " ',
        "\" \" ' ' ",
        'git -C "( ',
        "git -C 'a\" ",
        "^ ",
        # Autocorrect distances, globs and cmd's delayed expansion.
        "git pusj ",
        "git credentail-managre ",
        "git abcdefghijk ",
        "gi?.exe ",
        "g!x!it ",
        "gi[t] ",
        # A class search must not run to the word's end from each `[`.
        "[",
        "[\\[",
        # PowerShell values the bracket rule lets pass, each read to the command's end.
        "$a[0] = 1; ",
        "[int]$n = 3; ",
        "(x)[0];",
        "[int]$n" + " " * 64 + "= 3;",
        # Long classes, POSIX members and extended-glob groups, each scan stopping at a bracket.
        "g[" + "i" * 70 + "]t ",
        "[" + "[:alpha:]" * 70 + "] ",
        "[[:alpha:]",
        "[x" + "[:a:]" * 20,
        "[" + "i" * 70,
        "[" + "\\i" * 70,
        "g@(i)t ",
        "@(",
        "@(" * 50 + ")" * 50,
        "!(x",
        # Every bracket expression is decided in one pass, whatever its members.
        "env g[[" + "i" * 65 + "]t x; ",
        "[a",
        "x [a",
        '["]',
        "['\"",
        '[\\"[',
        "[i'" + "]" * 5,
        "x [" + "a" * 70 + "] ",
        "[" * 50 + "a" * 70 + "] ",
        'g[i"]"iit]t\'\\" ',
        # Every `[` read as a start, members that run to their close, runs past `[=c=]]`, and a
        # second reading without glued carriage returns.
        "echo [ ; x[a]",
        'x["\n"a]y',
        "x[[=a=]]y",
        "[[=a=]]",
        "[[:a",
        "[[=a",
        "$'\\'' [",
        "\\g[",
        "$a[0][1] ",
        "g\r[i]t ",
        'x["\n"a]y\r',
    ],
)
def test_the_longest_command_is_checked_quickly(unit: str) -> None:
    # A linear check takes about a second when idle, a quadratic one minutes. CPU time keeps a busy
    # test machine out of the measure; the bound stays inside the deadline.
    command = _fill(unit)
    started = time.thread_time()
    push_reason(command)
    assert time.thread_time() - started < GUARD_DEADLINE_S * 0.75


def _distinct(unit: str) -> str:
    """A longest command of `unit` repeated, its `{}` a new four-letter word each time, after an
    expansion, a class and an empty word, which multiply the readings."""
    words = ("".join(w) for w in itertools.product(string.ascii_lowercase, repeat=4))
    parts = ['echo $x [a] "" ; ']
    size = len(parts[0])
    while size < MAX_COMMAND:
        parts.append(unit.format(next(words)))
        size += len(parts[-1])
    return "".join(parts)[:MAX_COMMAND]


# Distinct words defeat any cache of words across checks, so each must be worked out once per
# check (`_Memo`); `x ?{} ` is the costliest shape found, a glob per word.
@pytest.mark.parametrize("unit", ["git subtrzz{}; ", "git cr{}-x; ", "g{}* ", "x ?{} ", "x ?{}\r"])
def test_a_longest_command_of_distinct_words_is_checked_quickly(unit: str) -> None:
    command = _distinct(unit)
    started = time.thread_time()
    push_reason(command)
    assert time.thread_time() - started < GUARD_DEADLINE_S * 0.75


@pytest.mark.parametrize("command", PROBE_PUSH)
def test_probe_push_denied(command: str) -> None:
    assert push_reason(command) == MSG_PUSH


@pytest.mark.parametrize("command", PROBE_GITHUB)
def test_probe_github_write_denied(command: str) -> None:
    assert push_reason(command) == MSG_GITHUB


@pytest.mark.parametrize("command", PROBE_ALLOWED)
def test_probe_allowed(command: str) -> None:
    assert push_reason(command) is None


@pytest.mark.parametrize("command", PROBE_GAPS)
def test_probe_known_gaps(command: str) -> None:
    assert push_reason(command) is None


@pytest.mark.parametrize("command", ALLOWED)
def test_allowed(command: str) -> None:
    assert push_reason(command) is None


@pytest.mark.parametrize("command", PUSH)
def test_push_denied(command: str) -> None:
    assert push_reason(command) == MSG_PUSH


@pytest.mark.parametrize("command", GITHUB)
def test_github_write_denied(command: str) -> None:
    assert push_reason(command) == MSG_GITHUB


# Each spelling only one variant can see: the token the denial rests on, per variant.
@pytest.mark.parametrize(
    ("command", "in_first", "in_second"),
    [
        (r'"C:\Program Files\Git\cmd\git.exe" push', True, False),
        ("gi`t push", True, False),
        (r"gi\t push", False, True),
        (r"git pu\sh", False, True),
        ("echo `git push`", True, True),
    ],
)
def test_one_variant_is_enough(command: str, in_first: bool, in_second: bool) -> None:
    first, second = shell_variants(command)
    assert ("push" in first and any(t.endswith(("git", "git.exe")) for t in first)) == in_first
    assert ("push" in second and "git" in second) == in_second
    assert push_reason(command) == MSG_PUSH


def test_shell_variants() -> None:
    command = "git \"a b\" c\\d e`f;g|h&i(j)k{l}m[n]o<p>q,r\r\ns^t'u'"
    first, second = shell_variants(command)
    assert first == ["git", "a", "b", "c\\d", "ef", *"ghijklmnopq", "r", "stu"]
    assert second == ["git", "a", "b", "cd", "e", *"fghijklmnopq", "r", "stu"]


def test_shell_variants_join_continued_lines() -> None:
    assert shell_variants("git p\\\nush") == (["git", "push"], ["git", "push"])
    assert shell_variants("git pu^\r\nsh") == (["git", "push"], ["git", "push"])


def test_too_long() -> None:
    assert push_reason("x" * MAX_COMMAND) is None
    assert push_reason("x" * (MAX_COMMAND + 1)) == MSG_TOO_LONG
    assert push_reason("git status " * 10_000) == MSG_TOO_LONG


@pytest.mark.parametrize(
    ("tool_input", "expected"),
    [
        ({"command": "git push"}, "git push"),
        ({"command": "", "description": "x"}, ""),
        ({"file_path": "x"}, None),
        ({"command": ["git", "push"]}, None),
        ({"command": None}, None),
        ("git push", None),
        (None, None),
    ],
)
def test_command_of(tool_input: object, expected: str | None) -> None:
    assert command_of(tool_input) == expected


def test_messages() -> None:
    either = (
        " If this command does neither, a pattern such as [..][..] or ?? in it may read as git or "
        "gh: write that part another way, or use the Grep or Write tool."
    )
    assert (
        "Bots don't push. Commit on the card's branch; VIKI Agent publishes from the card."
        + either
        + ' Put quotes around a variable: git -C "$WT" status.'
    ) == MSG_PUSH
    assert (
        "Bots don't change anything on GitHub. Reading is fine (gh pr view, gh api GET); say in "
        "your reply what should change." + either
    ) == MSG_GITHUB
    assert MSG_VAULT == (
        "Shell commands can't name the vault's memory, Bot memory, .claude, .copilot or "
        "instruction files, or its .agents and .codex folders once this chat read web or MCP "
        "content. Say in your reply what should change. A relative name is read against this "
        "chat's working folder; name a worktree's files by their full path."
    )
    assert MSG_DATA == (
        "Shell commands can't touch VIKI Agent's data folder. Say in your reply what should change."
    )
    assert MSG_GUARD_FAILED == (
        "VIKI Agent couldn't check this command, so it was refused. Try again."
    )
    assert MSG_TOO_LONG == "This command is too long for VIKI Agent to check. Split it."
    assert MSG_BRACKET == (
        "A program's name can't hold a [...] pattern: the shell may match it to another program, "
        "such as git. Name the program plainly; in PowerShell, assign a value to a variable first "
        "($o = [pscustomobject]@{...}, $null = $list.Add('x'))."
    )
