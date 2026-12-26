/** Who finishes a card in review, and how: the one rule behind the tile's landing words, Needs you,
 * Bot home and the badge. The server settles what it is landing. What it will not land has exactly
 * one owner action, so a card never offers two ways on or none. Pure. */
import type { BotCardRun, BotRow } from "../../clients/messaging/botsApi";
import { t } from "../../i18n/t";
import {
  type CardCheckEntry,
  currentCheck,
  isProven,
  LANDING_IN_FLIGHT,
  newestRun,
  runsForRef,
  seatUsable,
  verifierUsable,
  workerRun,
} from "./cardChecks";
import { type CardRead, newestHandoff } from "./kanbanBody";
import { type KanbanCard, LANDING_WAIT_MS, wakeTarget } from "./kanbanCards";
import { type LandingLine, landingLine } from "./landingLines";

/** What Projects knows of the card's worktree copy. */
export interface CardCopyFacts {
  openPr: boolean;
  merged?: boolean;
  /** The merged pull request's head commit, once known. */
  mergedHead?: string;
  /** Its pull request is not read, so `openPr` and `merged` say nothing. */
  unread?: boolean;
  /** The server publishes and merges this project's proven cards itself. */
  lands?: boolean;
}

/** Why Approve closes a card that needs proof. It is the owner's judgement, never proof. */
export type OwnerCloses =
  | "published"
  | "merged"
  | "unproven_base"
  | "merged_other"
  | "nothing_to_publish"
  | "open_pull"
  | "no_verifier";

export interface ReviewRoute {
  action: "approve" | "publish" | "release" | "send_back" | null;
  /** Set exactly when `action` is `approve`. */
  closes: OwnerCloses | null;
  /** The check whose landing the card shows. */
  check: BotCardRun | null;
  line: LandingLine | null;
}

export const NO_ROUTE: ReviewRoute = { action: null, closes: null, check: null, line: null };

/** Holds the owner releases for one commit. */
const RELEASABLE: ReadonlySet<string> = new Set([
  "github",
  "dependency",
  "private_text",
  "merge_refused",
  "no_checks",
]);
/** Holds that last until the owner changes a setting. */
const SWITCHED_OFF: ReadonlySet<string> = new Set(["auto_off", "no_proof_command"]);
const SETTING_HOLDS: ReadonlySet<string> = new Set(["workflows", "unguarded"]);

/** The server took the proof away and wants the work repaired. */
const RETURNED: ReadonlySet<string> = new Set([
  "reverted",
  "sent_back",
  "head_changed",
  "predicate_changed",
  "base_changed",
  "check_failed",
]);
/** `card_runs.MAX_FIXES`: after these only Chief can replan the card. */
const MAX_FIXES = 2;

/** The slugs of the projects whose Bots work on their own; undefined while the setting is unknown. */
export function autoSlugs(
  projects: Iterable<readonly [slug: string, workspaceId: string]>,
  autoIds: ReadonlySet<string> | undefined,
): ReadonlySet<string> | undefined {
  return autoIds && new Set([...projects].flatMap(([slug, id]) => (autoIds.has(id) ? [slug] : [])));
}

/** Whether a Bot takes a returned card by itself, as `card_dispatch.choose` and the runner decide
 * it. With the project's switch off only the author of a card the owner started goes on. */
function botTakes(
  { card, read }: CardCheckEntry,
  check: BotCardRun,
  bots: readonly BotRow[],
  workspaceId: string,
  alone: boolean,
): boolean {
  const handoff = read && newestHandoff(read.source);
  if (handoff?.seat === "owner" && handoff.status === "review") return false;
  const helps = (seat: "ops" | "chief") => alone && seatUsable(bots, workspaceId, seat);
  if (read?.proofKey && check.proof_key && read.proofKey !== check.proof_key) return helps("ops");
  if (check.fixes >= MAX_FIXES)
    return helps("chief") && !read?.source.toLowerCase().includes("replanned:");
  // Each Bot's own newest run of the card: `kanban_runs` lists only the check.
  const work = bots
    .filter((bot) => bot.workspace_id === workspaceId)
    .flatMap((bot) => (bot.card_runs ?? []).map((run) => ({ bot, run })))
    .filter(({ run }) => run.ref === card.ref && run.kind !== "check");
  const last = workerRun(card, work, null);
  const owner = wakeTarget(card.owners, bots, workspaceId);
  const author = last?.bot ?? (owner && "bot" in owner ? owner.bot : null);
  if (!author || !seatUsable(bots, workspaceId, author)) return helps("ops");
  const ownStart = last?.run.kind === "task" && !last.run.auto && Boolean(last.run.proof_key);
  // The repair after an undone merge waits for the project's switch, whoever started the card.
  return alone || (ownStart && check.landing !== "reverted");
}

/** The merge can't be read until the owner fetches the project's whole history. */
const needsHistory = (run: BotCardRun): boolean => run.landing_reason === "shallow_clone";

export function reviewRoute(
  entry: CardCheckEntry,
  bots: readonly BotRow[],
  workspaceId: string,
  copy?: CardCopyFacts | null,
  holder?: string,
  /** `autoSlugs`. Unknown reads as on. */
  auto?: ReadonlySet<string>,
): ReviewRoute {
  const { card } = entry;
  if (card.status !== "review" && card.status !== "done") return NO_ROUTE;
  const current = currentCheck(entry, bots, workspaceId);
  const words = (run: BotCardRun | null) => (run ? landingLine(run, holder) : null);
  if (card.status === "done")
    return { ...NO_ROUTE, check: current?.verdict ? current : null, line: words(current) };
  if (runsForRef(bots, workspaceId, card.ref).some(({ run }) => run.state === "live"))
    return NO_ROUTE;

  const newest = newestRun(bots, workspaceId, card.ref);
  const checked = newest?.kind === "check" ? newest : null;
  const landing = checked?.landing;
  const alone = auto === undefined || (card.project !== undefined && auto.has(card.project));
  const approve = (closes: OwnerCloses, check: BotCardRun | null, line = words(check)) => ({
    action: "approve" as const,
    closes,
    check,
    line,
  });
  const merged: LandingLine = {
    text: t("kanban.landing.merged"),
    next: t("kanban.landing.next.approve"),
    by: "owner",
  };
  // The server's own record of a landing counts whoever checked it, a removed Verifier included.
  if (landing === "merged") {
    // The server closes a card only while its project's switch is on.
    if (checked?.closing === true)
      return alone
        ? { ...NO_ROUTE, check: checked, line: words(checked) }
        : approve("merged", checked, merged);
    return approve(
      checked?.landing_reason === "base_unproven" ? "unproven_base" : "merged",
      checked,
    );
  }
  // Merged at a commit nobody proved: only the owner can say it is fine.
  if (landing === "merged_other") return approve("merged_other", checked);
  // Nobody can tell yet whether the merge holds the proven commit.
  if (checked && needsHistory(checked))
    return { ...NO_ROUTE, check: checked, line: words(checked) };
  if (landing !== undefined && LANDING_IN_FLIGHT.has(landing)) {
    const line = words(checked);
    // Switched off, the server runs no check again; it still settles what GitHub merged.
    return {
      ...NO_ROUTE,
      check: checked,
      line:
        landing === "trunk_red" && !alone && line?.by === "app"
          ? { ...line, next: t("kanban.landing.next.app") }
          : line,
    };
  }
  if (checked?.verdict && landing !== undefined && RETURNED.has(landing)) {
    const line = words(checked);
    if (!line || botTakes(entry, checked, bots, workspaceId, alone))
      return { ...NO_ROUTE, check: checked, line };
    const next =
      checked.landing_reason === "branch_merged"
        ? t("kanban.landing.next.send_back")
        : t("kanban.landing.next.repair");
    return {
      action: "send_back",
      closes: null,
      check: checked,
      line: { text: line.text, next, by: "owner" },
    };
  }

  const shown = current?.verdict ? current : null;
  // The branch can have merged before this work: only a merge of the proven commit holds it. The
  // server publishes no commit but the proven one, so the owner's way on is a new branch.
  const afterMerge = (check: BotCardRun): ReviewRoute => {
    if (copy?.mergedHead === undefined)
      return {
        ...NO_ROUTE,
        check,
        line: {
          text: t("kanban.landing.reading_pull"),
          next: t("kanban.landing.next.app"),
          by: "app",
        },
      };
    if (copy.mergedHead === check.head_oid) return approve("merged", check, merged);
    return {
      action: "send_back",
      closes: null,
      check,
      line: {
        text: t("kanban.landing.branch_merged"),
        next: t("kanban.landing.next.send_back"),
        by: "owner",
      },
    };
  };
  if (!shown || !isProven(entry, bots, workspaceId)) {
    if (verifierUsable(bots, workspaceId)) return { ...NO_ROUTE, check: shown, line: words(shown) };
    return copy?.merged && checked?.verdict === "PROVEN" && checked.head_oid
      ? afterMerge(checked)
      : approve("no_verifier", null, null);
  }
  if (!shown.head_oid) return { ...NO_ROUTE, check: shown, line: words(shown) };

  const line = words(shown);
  const holdsProof = copy?.merged === true && copy.mergedHead === shown.head_oid;
  // The server found nothing in the proven commit that the main branch lacks.
  if (landing === "nothing_to_publish")
    return holdsProof ? afterMerge(shown) : approve(landing, shown);
  if (landing === "published") return copy?.merged ? afterMerge(shown) : approve(landing, shown);
  const switchedOff = copy ? !copy.lands : !alone || SWITCHED_OFF.has(landing ?? "");
  const settingLine = SWITCHED_OFF.has(landing ?? "") || SETTING_HOLDS.has(landing ?? "");
  if (switchedOff || SETTING_HOLDS.has(landing ?? "")) {
    if (copy?.merged) return afterMerge(shown);
    // The server records the pull request it opened, also while Projects has not read it.
    const open =
      copy?.openPr === true || (shown.landing_pr !== undefined && (!copy || copy.unread === true));
    if (open)
      return approve("open_pull", shown, {
        text: settingLine && line ? line.text : t("kanban.landing.open_pull"),
        next: switchedOff
          ? `${t("kanban.landing.next.published")} ${t("kanban.landing.next.or_turn_on")}`
          : t("kanban.landing.next.published"),
        by: "owner",
      });
    if (!copy)
      return {
        ...NO_ROUTE,
        check: shown,
        line: settingLine
          ? line
          : {
              text: t("kanban.landing.auto_off"),
              next: t("kanban.landing.next.auto_off"),
              by: "owner",
            },
      };
    return {
      action: "publish",
      closes: null,
      check: shown,
      // Any other state is from before automatic merging was switched off, so its step is void.
      line:
        settingLine && line
          ? { ...line, next: `${line.next} ${t("kanban.landing.next.or_publish")}` }
          : {
              text: t("kanban.landing.retrying"),
              next: t("kanban.landing.next.publish"),
              by: "owner",
            },
    };
  }

  // The server lands this project's cards and comes back to this one by itself.
  const soon: LandingLine = {
    text: t(holdsProof ? "kanban.landing.merged" : "kanban.landing.retrying"),
    next: t("kanban.landing.next.app"),
    by: "app",
  };
  if (
    landing === undefined ||
    SWITCHED_OFF.has(landing) ||
    (copy?.merged && (RELEASABLE.has(landing) || landing === "forge"))
  )
    return { ...NO_ROUTE, check: shown, line: soon };
  return { action: RELEASABLE.has(landing) ? "release" : null, closes: null, check: shown, line };
}

/** Which review cards `needsYouSet` places by their route: the owner's to close are never held. What
 * a removed Verifier's check is still landing is held as any landing is, for a day. */
export function reviewPlaces(
  cards: readonly KanbanCard[],
  bodies: ReadonlyMap<string, CardRead>,
  modified: ReadonlyMap<string, number>,
  bots: readonly BotRow[],
  workspaceId: string,
  nowMs: number,
  copyOf?: (ref: string) => CardCopyFacts | null,
  auto?: ReadonlySet<string>,
): { owner: ReadonlySet<string>; server: ReadonlySet<string> } {
  const owner = new Set<string>();
  const server = new Set<string>();
  for (const card of cards) {
    if (card.status !== "review") continue;
    const read = bodies.get(card.ref) ?? null;
    const entry = { card, read, modifiedS: modified.get(card.ref), key: read?.reviewKey ?? null };
    const route = reviewRoute(entry, bots, workspaceId, copyOf?.(card.ref), undefined, auto);
    const { landing, landing_at: since, closing } = route.check ?? {};
    if (
      route.action === "approve" ||
      route.action === "send_back" ||
      (route.check && needsHistory(route.check))
    )
      owner.add(card.ref);
    else if (
      closing === true ||
      (landing !== undefined &&
        LANDING_IN_FLIGHT.has(landing) &&
        (since === undefined || Date.parse(since) + LANDING_WAIT_MS > nowMs))
    )
      server.add(card.ref);
  }
  return { owner, server };
}
