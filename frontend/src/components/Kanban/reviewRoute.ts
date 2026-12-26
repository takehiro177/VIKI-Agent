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
  verifierUsable,
} from "./cardChecks";
import type { CardRead } from "./kanbanBody";
import { type KanbanCard, LANDING_WAIT_MS } from "./kanbanCards";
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

export function reviewRoute(
  entry: CardCheckEntry,
  bots: readonly BotRow[],
  workspaceId: string,
  copy?: CardCopyFacts | null,
  holder?: string,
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
  const approve = (closes: OwnerCloses, check: BotCardRun | null, line = words(check)) => ({
    action: "approve" as const,
    closes,
    check,
    line,
  });
  // The server's own record of a landing counts whoever checked it, a removed Verifier included.
  if (landing === "merged") {
    if (checked?.closing === true) return { ...NO_ROUTE, check: checked, line: words(checked) };
    return approve(
      checked?.landing_reason === "base_unproven" ? "unproven_base" : "merged",
      checked,
    );
  }
  // Merged at a commit nobody proved: only the owner can say it is fine.
  if (landing === "merged_other") return approve("merged_other", checked);
  if (landing !== undefined && LANDING_IN_FLIGHT.has(landing))
    return { ...NO_ROUTE, check: checked, line: words(checked) };

  const shown = current?.verdict ? current : null;
  const merged: LandingLine = {
    text: t("kanban.landing.merged"),
    next: t("kanban.landing.next.approve"),
    by: "owner",
  };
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
  // A Bot has the card next, whatever the settings say.
  if (landing === "reverted" || landing === "sent_back") return { ...NO_ROUTE, check: shown, line };
  const switchedOff = copy ? !copy.lands : SWITCHED_OFF.has(landing ?? "");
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
    if (!copy) return { ...NO_ROUTE, check: shown, line };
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
): { owner: ReadonlySet<string>; server: ReadonlySet<string> } {
  const owner = new Set<string>();
  const server = new Set<string>();
  for (const card of cards) {
    if (card.status !== "review") continue;
    const read = bodies.get(card.ref) ?? null;
    const entry = { card, read, modifiedS: modified.get(card.ref), key: read?.reviewKey ?? null };
    const route = reviewRoute(entry, bots, workspaceId, copyOf?.(card.ref));
    const { landing, landing_at: since, closing } = route.check ?? {};
    if (route.action === "approve" || route.action === "send_back") owner.add(card.ref);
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
