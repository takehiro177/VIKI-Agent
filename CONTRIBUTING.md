# Contributing to VIKI Agent

VIKI Agent is licensed under the [GNU Affero General Public License](LICENSE), version 3 or any
later version. External contributions also require the
[Contributor License Agreement](CLA.md) before merge. You keep ownership while granting the
Project Owner copyright and patent rights, including commercial relicensing rights. Using the app
does not require a CLA.

## Before submitting

- Read [AGENTS.md](AGENTS.md) for the repository's rules and narrower test commands.
- Run the full check from the repository root: `uv run python scripts/check.py` runs the lint,
  type checks and test suites, and `uv run python scripts/linux_check.py` runs the Linux suites
  in Docker. For a change only under `frontend/` or `docs/`, or to a Markdown file in the
  repository root, `uv run python scripts/check.py --since origin/main` is enough on Windows. A
  change to documentation alone needs fewer checks and no Linux run: `AGENTS.md`, "Repository
  rules", names them. A test that fails and then passes when rerun alone is reported as flaky and
  does not fail the check, for the stages the check reruns (the top of `scripts/check.py` lists
  them). If three or more tests pass only on a rerun, run each alone three times before merging.
- After editing a page under `docs/`, run `npm --prefix frontend run build:docs` and commit the
  rebuilt pages in `docs/manual/`. The full check runs `check:docs` to catch a stale manual.
- The Linux check uses the merge base of your branch and `public/main` if that ref exists,
  otherwise the merge base with `origin/main`. Use `--base <ref>` to choose another ref.
  If a step such as lint or build fails without listing individual tests,
  the check reports a new failure even if the same step failed on the base. Compare both logs.
- Look for `[NOT RUN]` in the Python check output. It counts tests skipped because of the
  computer's settings and says if the private-word scan was off. For the release check on
  Windows, enable Developer Mode, close VIKI Agent to free port 8765 and add `--require-env`,
  which fails if any `[NOT RUN]` line is printed.
- Describe the change, how you verified it, and any remaining limitations.
- Include only material you are authorized to contribute. Identify third-party files, their
  sources and licenses, and any rights you cannot grant; their licenses must allow distribution
  under the GNU Affero General Public License.
- Keep secrets, personal conversation records, credentials and private vault content out of the
  contribution. Do not post private contact details to sign the CLA.

## Write documentation

Every page answers one reader. The README and the guide's front page (`docs/index.html`) answer
someone deciding whether to try VIKI Agent. The manuals (`docs/*.md`) and Help
(`frontend/src/help/`) answer someone using it. `tests/test_doc_style.py` checks the rules a test
can check, and a review checks the rest.

On every page:

1. Give every sentence a job. Ask what the reader does with it at that point of the page, and cut
   it when there is no answer. A label that repeats its heading, a caption that tells how to read
   the picture and a reassurance under a button have none.
2. State a fact once, on the page that owns it, and link to it from elsewhere.
3. Describe the app as it is today. A pull request that removes a control removes it from the
   pages too, and no page shows a button, face or state the app does not have.
4. Use one name for one thing, and the name the reader knows: "local LLM", not "a local endpoint
   you connect directly". Define a product term in the sentence that first uses it. Keep two kinds
   of choice in separate lists, such as what you connect to and how requests are routed.
5. Write plain sentences: one idea each, active voice, no em dashes, no "not just X but Y", no
   filler such as "in order to", no adverb without a number behind it. A colon introduces a list,
   an example or a label. It does not join two clauses.
6. Avoid words that fit any product: crucial, seamless, powerful, robust, comprehensive, leverage,
   unlock, empower, streamline, supercharge, revolutionize, game-changing, cutting-edge,
   effortless, delve, pivotal, vibrant, testament, and "harness" or "paradigm" as metaphors. Say
   what the feature does.
7. Name a link by where it goes. No "Learn more", and no arrow after link text. The mark "↗"
   belongs only on a link that leaves the site.
8. Headings and labels use sentence case and end without a period. No exclamation marks.

On the README and the guide's front page:

9. Say what VIKI Agent is first: the Decision Engine for an autonomous software factory. Group its
   features under the three capabilities of [the vision](docs/concepts.md#the-vision), in this
   order: collective memory, decision intelligence and proactive execution. Claude Code and Codex
   working together is a main feature with a group of its own, the last one. A feature that serves
   none of the three capabilities comes just before that group or stays in the manuals. Keep the
   vision and what the app does today apart, so no page presents a goal as a feature.
10. Lead with what only VIKI Agent does. A feature earns a place when it is unique to VIKI Agent or
    answers a rival's headline feature. What every chat app or coding agent already has, such as
    attachments, permission prompts, saving and exporting, stays in the manuals.
11. Sell a feature by its outcome ("Verifier tests the result before it reaches you"), not by a
    scheme the reader must learn first ("pick a workflow", "one loop, four moves").
12. Show the product. A current picture of the app replaces a paragraph that lists its controls.
    Retake a picture when the screen it shows changes.
13. No films, videos or audio, embedded or linked (the Project Owner's decision, 2026-12-17). Use
    short silent clips of the app as animated WebP, and still pictures, each with alt text that
    says what it shows.
14. Keep limits, caveats, matrices and recovery steps in the manuals, one link away. On the front
    page say the simple true thing ("Your data stays on your computer") and link to the detail.
15. Keep the page quiet: no small label above a heading, no decorative numbering (real steps keep
    their numbers), no badge or dot without live state, no icon added for decoration, no
    gradients, glows, edge stripes or looping motion.
16. Run the swap test. Put another product's name into the sentence. If it still reads true,
    rewrite it with VIKI Agent's own nouns or cut it.

In the manuals and Help:

17. A page is for lookup. Open each section with what the reader can do or what happens, then give
    the limits and exceptions.
18. Bold only what the app shows, spelled as the app spells it.
19. Removing a sentence never removes a fact. Move the fact to the page that owns it.

These rules come from the Project Owner's review of the README and the guide (2026-12-17), the
Project Owner's product vision (rule 9, 2026-12-24 and 2026-12-28) and two skills applied to this
documentation: unslop by Damir Sokolovsky (CC BY 4.0) and unslop-ui by Felipe Basurto (MIT), whose writing rules
adapt Lauren Tan's unslop (MIT).

## Accept the agreement

Ask a maintainer in your pull request for the approved canonical repository commit containing CLA
version 1.0 and the README's Project Owner identification. Read both at that immutable revision,
then post this statement in your pull request from your own authenticated GitHub account, filling
in the fields:

> I have read and agree to VIKI Agent Contributor License Agreement version 1.0 and intend this
> comment to be my electronic signature. The canonical CLA and README revision is: [full commit
> SHA and links to both files at that revision]. I accept for my contributions in this pull request
> through head commit: [full head SHA]. I act [for myself / as an authorized representative of named
> entity]. I have authority to grant these rights. Third-party material and exceptions: [list or none].

Every external author must accept for the rights they hold, or be covered by a representative's
express authorization. Update the acceptance when the pull request head changes. A commit
`Signed-off-by` trailer or a checked box is not a substitute for this acceptance. If you cannot
make the capacity or authority representations, discuss an authorized arrangement before
contributing; an account or comment does not supply missing authority.

## Proof before merge

Your pull request merges only on the Project Owner's word, and it needs your acceptance first.
GitHub asks the Project Owner to look at it through `.github/CODEOWNERS`. A maintainer checks your
acceptance by hand: the head commit it covers, every contributing rights holder, the CLA and
README revision you accepted, and the third-party restrictions you disclosed. No bot or signing
service confirms it, so keep your acceptance comment, because it is the record. Acceptance does
not guarantee merge.

A pull request from the Project Owner's own sessions needs no person's review, and the Project
Owner does not sign an agreement with themselves for their own work. It merges on proof: a fresh
session that wrote none of the change returns PASS on the exact head commit, the checks
`AGENTS.md` requires for the change run on that commit, and the session that built the change
merges it at that commit. `AGENTS.md`, "Repository rules", has the exact rule.

## Release a version (maintainers)

1. Bump the version in the three version fields, keeping them identical: `pyproject.toml`,
   `desktop/package.json` and `frontend/package.json`.
2. Lock the roots: `uv lock`, then `npm install --package-lock-only` in `frontend/` and in
   `desktop/`.
3. Add the release's entries to `frontend/src/help/whats-new.md`.
4. Open a pull request with these changes. Before it merges, run `npm --prefix desktop run e2e`
   on Windows at its head, by hand and with VIKI Agent closed. Merge it once a maintainer approves
   it.
5. Tag the merge commit and push the tag: `git tag v<V> <merge commit>`, then
   `git push <remote> v<V>`.
6. Pushing the tag starts `.github/workflows/release.yml`, which builds the three installers and
   stages their checksums, update feeds and SBOMs into a draft release (its `release` job's
   `gh release create`). On each system it builds, the workflow starts the compiled app before
   it builds the installer, and stops if that fails. Watch it with `gh run watch`.
7. Once it finishes, check the draft's assets: `gh release view v<V> --json assets`.
8. Write the release notes on the draft release, then publish it: `gh release edit v<V>
   --draft=false`.

To check the workflow without publishing anything, run it by hand instead of pushing a tag:
`gh workflow run release.yml --ref main`. This builds and stages the same assets as a real
release but creates none: only a tag push runs the workflow's `release` job.
