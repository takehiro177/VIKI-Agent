"""The push guard's table: which shell commands it refuses as a push or a GitHub write."""

from __future__ import annotations

import time

import pytest

from viki_agent.messaging.bot_fence import GUARD_DEADLINE_S
from viki_agent.messaging.push_guard import (
    EXPANSION_PASSES,
    MAX_COMMAND,
    MSG_DATA,
    MSG_GITHUB,
    MSG_GUARD_FAILED,
    MSG_PUSH,
    MSG_TOO_LONG,
    MSG_VAULT,
    command_of,
    expansion_variants,
    push_reason,
    shell_variants,
)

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


# The review's slow shapes (`probe_time.py`): each git or gh word once read the rest of the
# command, so 100k characters took up to 191 s on the event loop. The check is linear now.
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
    ],
)
def test_the_longest_command_is_checked_quickly(unit: str) -> None:
    # Linear runs take about a second at most when idle; the quadratic check took 35-191 s. The
    # bound leaves room for a loaded test machine and stays inside the guard's deadline.
    command = _fill(unit)
    started = time.perf_counter()
    push_reason(command)
    assert time.perf_counter() - started < GUARD_DEADLINE_S * 0.75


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
    assert MSG_PUSH == (
        "Bots don't push. Commit on the card's branch; VIKI Agent publishes from the card."
    )
    assert MSG_GITHUB == (
        "Bots don't change anything on GitHub. Reading is fine (gh pr view, gh api GET); say in "
        "your reply what should change."
    )
    assert MSG_VAULT == (
        "Shell commands can't name the vault's memory, Bot memory, .claude or instruction files. "
        "Say in your reply what should change. A relative name is read against this chat's "
        "working folder; name a worktree's files by their full path."
    )
    assert MSG_DATA == (
        "Shell commands can't touch VIKI Agent's data folder. Say in your reply what should change."
    )
    assert MSG_GUARD_FAILED == (
        "VIKI Agent couldn't check this command, so it was refused. Try again."
    )
    assert MSG_TOO_LONG == "This command is too long for VIKI Agent to check. Split it."
