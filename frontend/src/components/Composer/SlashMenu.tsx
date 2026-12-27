/**
 * The `/` command menu (src/accept/m2c2/slashMenu.accept.test.tsx pins the contract).
 * One list: the vault's skills first under a "Vault skills" label, then the rest under
 * "Commands". A provider lookup instead offers a single group of skills.
 *
 * Rules:
 * - It opens above the composer (`.menu`, absolute, the design's 8px radius and shadow) when the
 *   composer's text starts with `/`, `／` or `・` — the last two because a Japanese keyboard
 *   produces them where a slash was meant. It closes on Escape, on a pick, and as soon as the
 *   text no longer starts with one of those characters. (Composer.tsx owns that last part —
 *   this component just renders while it is mounted.)
 * - Items come from `commands` (the CLI's own list, minus terminal-only ones and /clear, which
 *   App filters). Order: `skill` true first, alphabetically, then the rest alphabetically.
 * - Filtering is on what follows the prefix, case-insensitively, matched anywhere in the name
 *   (the design highlights "re" inside "/deep-research"). The matched run always renders in `.hl`,
 *   one row or five, so the tail of every typed query keeps its orange match — the moment it is
 *   most useful. `.hl` splits the name into three nodes, so a test cannot locate its row with
 *   `getByText`, whose default matcher reads only an element's direct text children: the click
 *   test finds the row by its class instead.
 * - Each row (`.mi`) is 34px: the name in mono, fixed 150px, then its description, dim and
 *   truncated to one line. `argument_hint`, when present, follows the name in dim mono.
 * - The highlighted row is `.mi.on`. ArrowDown and ArrowUp move it and wrap; Enter and a click
 *   pick it; the first row starts highlighted so Enter picks the obvious one.
 * - This component owns those keys from a `window` listener in the CAPTURE phase — ahead of
 *   Composer's own React handler in the event order, so Composer never has to know the menu is
 *   open — but ONLY while the composer has focus (see
 *   focusIsElsewhere in menuKeys.ts). Window capture is the first step of the DOM's dispatch, so a
 *   `stopPropagation()` here ends the event for the entire app: every other keyboard-owning
 *   surface (SearchPalette, SessionLimitToast, SessionList's row menu)
 *   listens for Escape on `window` in the BUBBLE phase, and React delivers the palette's own
 *   arrows through its root container below `document`.
 *   It calls `preventDefault()` + `stopPropagation()` only
 *   for a key it actually consumes: Escape and the arrows always (there is always a highlighted
 *   row, or none, to move between), Enter when loading or a row is highlighted. Left alone,
 *   the key reaches Composer's own handler unchanged — which is how Enter over zero matching
 *   rows still sends the user's own text (`・milk` with no match), Shift+Enter still writes
 *   a newline instead of picking a row, and the IME's own Enter still only closes its candidate
 *   window instead of picking one.
 * - Picking calls onPick(command), and the composer inserts `/<name> `.
 * - Every name and description is a text node: they come from the CLI and from the vault's own
 *   skill files.
 */
import {
  type ReactElement,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Command } from "../../protocol";
import { useMenuKeys } from "./menuKeys";
import "./SlashMenu.css";

export interface SlashMenuProps {
  commands: readonly Command[];
  skillStatus?: "loading" | "unavailable" | "partial" | "ready" | undefined;
  /** What the user typed after the prefix character. */
  query: string;
  onPick: (command: Command) => void;
  onClose: () => void;
  /** The ids of the list and its highlighted row, for the text box to name; none without rows. */
  onActive?: (list: { id: string; activeId: string } | undefined) => void;
}

/** Case-insensitive "matched anywhere in the name" filter, split skills-then-rest, each group
 * alphabetically. Returns both groups, not their concatenation: the
 * component needs the split itself for the "Vault skills" / "Commands" labels as well as the
 * flat row list, and computing it once here (rather than filtering the combined list back apart
 * afterwards) keeps the skills-then-rest ordering written in exactly one place. */
function orderedMatches(
  commands: readonly Command[],
  query: string,
): { skills: Command[]; rest: Command[] } {
  const needle = query.toLowerCase();
  const matches = commands.filter((c) => c.name.toLowerCase().includes(needle));
  const byName = (a: Command, b: Command) => a.name.localeCompare(b.name);
  return {
    skills: matches.filter((c) => c.skill).sort(byName),
    rest: matches.filter((c) => !c.skill).sort(byName),
  };
}

/** The name as shown in the row: `/`, then the matched run wrapped in `.hl`, always — the
 * design highlights it whether one row matches or five, and the tail of any typed query is
 * usually one row, which is exactly when the user most wants to see what they matched.
 *
 * Assumes ASCII: it finds the match on the lowercased strings but slices the *original* name with
 * those same indices, which only lines up because `toLowerCase()` never changes length or offset
 * for CLI command names and vault skill slugs (both ASCII today). A name or query containing a
 * character whose lowercase form has a different length (e.g. İ) would slice the wrong run. */
function renderName(name: string, query: string): ReactNode {
  if (!query) return `/${name}`;
  const idx = name.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return `/${name}`; // can't happen for a filtered row, but never crash on it
  const before = name.slice(0, idx);
  const match = name.slice(idx, idx + query.length);
  const after = name.slice(idx + query.length);
  return (
    <>
      /{before}
      <span className="hl">{match}</span>
      {after}
    </>
  );
}

export function SlashMenu({
  commands,
  skillStatus,
  query,
  onPick,
  onClose,
  onActive,
}: SlashMenuProps): ReactElement {
  const menuRef = useRef<HTMLDivElement>(null);
  const { skills, rest } = useMemo(() => orderedMatches(commands, query), [commands, query]);
  const rows = useMemo(() => [...skills, ...rest], [skills, rest]);
  const vaultSkills = commands.filter((c) => c.skill).length;

  const [wanted, setOnIndex] = useState(0);
  // The list can get shorter while the menu is open; a row stays highlighted for Enter.
  const last = Math.max(0, rows.length - 1);
  const onIndex = Math.min(wanted, last);
  // Scroll only this menu. The chat and the textarea keep their positions.
  const selected = rows[onIndex]?.name;
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const row = menu?.querySelector<HTMLElement>(".mi.on");
    if (!selected || !menu || !row) return;
    const bottom = row.offsetTop + row.offsetHeight;
    if (row.offsetTop < menu.scrollTop) menu.scrollTop = row.offsetTop;
    else if (bottom > menu.scrollTop + menu.clientHeight)
      menu.scrollTop = bottom - menu.clientHeight;
  }, [selected]);
  // Named by command, not by place: after a new query the first row is another command, and a screen
  // reader speaks only when the id changes. An id holds no space, which a skill's name may.
  const listId = useId();
  const rowId = (name: string) => `${listId}-${name.replace(/\s/g, "_")}`;
  const activeId = selected && rowId(selected);
  useLayoutEffect(() => {
    onActive?.(activeId ? { id: listId, activeId } : undefined);
  }, [onActive, listId, activeId]);
  // A new query reshuffles which rows exist at all; the old index would point at the wrong row
  // (or past the end), so land back on the obvious first pick every time it changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the reset is keyed on query changing, not on any value the body reads.
  useEffect(() => setOnIndex(0), [query, skillStatus]);

  const picked = rows[onIndex];
  useMenuKeys({
    menuRef,
    onMove: (step) => {
      if (rows.length > 0)
        setOnIndex((i) => (Math.min(i, last) + step + rows.length) % rows.length);
    },
    onPick: picked ? () => onPick(picked) : undefined,
    onClose,
    holdEnter: skillStatus === "loading",
  });

  function row(command: Command, index: number): ReactElement {
    // A real <button>, not a div with an onClick, so a mouse and a keyboard both reach it — the
    // window-level Enter/arrow handling above is this menu's actual keyboard model, so the
    // button itself opts out of the normal tab order rather than adding a second, competing one.
    return (
      <button
        type="button"
        key={command.name}
        id={rowId(command.name)}
        role="option"
        aria-selected={index === onIndex}
        tabIndex={-1}
        className={`mi${index === onIndex ? " on" : ""}`}
        onClick={() => onPick(command)}
      >
        <span className="mono mi-name" title={`/${command.name}`}>
          {renderName(command.name, query)}
        </span>
        {command.argument_hint && (
          <span className="mono mi-hint" title={command.argument_hint}>
            {command.argument_hint}
          </span>
        )}
        <span className="d">{command.description}</span>
      </button>
    );
  }

  function emptyMessage(): string {
    if (!skillStatus) return "No matching commands";
    if (skillStatus === "loading") return "Reading skills…";
    if (skillStatus === "unavailable") return "Could not read skills.";
    const message = commands.length ? "No matching skills" : "No skills returned";
    return skillStatus === "partial" ? `${message}. The list is incomplete.` : message;
  }

  return (
    <div ref={menuRef} className="menu menu-panel">
      {rows.length === 0 ? (
        <div className="menu-note" role="status">
          {emptyMessage()}
        </div>
      ) : (
        <>
          <div role="listbox" id={listId} aria-label={skillStatus ? "Skills" : "Commands"}>
            {skills.length > 0 && (
              <div className="lbl">{skillStatus ? "Skills" : "Vault skills"}</div>
            )}
            {skills.map((c, i) => row(c, i))}
            {rest.length > 0 && (
              <div className={`lbl${skills.length > 0 ? " lbl-rule" : ""}`}>Commands</div>
            )}
            {rest.map((c, i) => row(c, skills.length + i))}
          </div>
          <div className="menu-hints jp">
            <span>
              <span className="kbd">↑↓</span> Choose
            </span>
            <span>
              <span className="kbd">Enter</span> Select
            </span>
            <span>
              <span className="kbd">Esc</span> Close
            </span>
            <span className="menu-hints-count">
              {skillStatus
                ? `${commands.length} ${commands.length === 1 ? "skill" : "skills"}${skillStatus === "partial" ? " · partial list" : ""}`
                : `${commands.length} ${commands.length === 1 ? "command" : "commands"} · ${vaultSkills} vault ${vaultSkills === 1 ? "skill" : "skills"}`}
            </span>
          </div>
        </>
      )}
    </div>
  );
}
