/** The parts a shared Bot thread draws from its members: a name tag (BotTag), a roster-at-a-
 * glance strip (BotThreadStrip) and the thread recipient. Each one colours itself
 * by its Bot's assigned hue (botHues.ts), read from BotHuesContext. */
import { useContext } from "react";
import type { ThreadMember } from "../../state/botThreads";
import { BotFace } from "./BotFace";
import { type BotHues, BotHuesContext, botHue } from "./botHues";
import "./BotThreadParts.css";

/** What these parts need from a thread member: enough to draw a face and a name, nothing about
 * its live session, seat or bound Bot row. */
export type ThreadBot = Pick<ThreadMember, "key" | "name" | "profileId" | "identity">;

function hueOf(bot: ThreadBot, hues: BotHues) {
  return botHue(bot.profileId, bot.identity?.name ?? bot.name, hues);
}

/** One Bot's name tag: an 18px decorative face beside its name, both tinted by its hue. */
export function BotTag({ bot }: { bot: ThreadBot }) {
  const { hues } = useContext(BotHuesContext);
  return (
    <span className="bot-tag" data-bot-hue={hueOf(bot, hues)}>
      <BotFace
        profileId={bot.profileId}
        identity={bot.identity}
        name={bot.name}
        size={18}
        decorative
      />
      <b className="bot-tag-name">{bot.name}</b>
    </span>
  );
}

/** A thread's Bots at a glance: one 28px decorative face per Bot, the working one (`lit`, its
 * key; null while no Bot works) lit and the rest dimmed, with a needs-you dot for any Bot whose
 * key is in `needsYou`. The strip is purely decorative — the thread's own text already carries
 * this for assistive technology. */
export function BotThreadStrip({
  bots,
  lit,
  needsYou,
}: {
  bots: readonly ThreadBot[];
  lit: string | null;
  needsYou: ReadonlySet<string>;
}) {
  const { hues } = useContext(BotHuesContext);
  return (
    <span className="bot-thread-strip" aria-hidden="true">
      {bots.map((bot) => (
        <span
          key={bot.key}
          className="bot-thread-strip-face"
          data-bot-hue={hueOf(bot, hues)}
          data-lit={bot.key === lit ? "true" : "false"}
        >
          <BotFace
            profileId={bot.profileId}
            identity={bot.identity}
            name={bot.name}
            size={28}
            decorative
            {...(needsYou.has(bot.key) ? { state: "needs_you" as const } : {})}
          />
        </span>
      ))}
    </span>
  );
}

/** The chip identifies the recipient even after a selected mention leaves the message. */
export function BotRecipient({
  bot,
  disabled,
  onPick,
}: {
  bot: ThreadBot;
  disabled: boolean;
  onPick: () => void;
}) {
  const { hues } = useContext(BotHuesContext);
  return (
    <button
      type="button"
      className="bot-recipient"
      data-bot-hue={hueOf(bot, hues)}
      aria-label={`To @${bot.name}`}
      title={disabled ? bot.name : "Type @ to choose a Bot"}
      disabled={disabled}
      onClick={onPick}
    >
      <BotFace
        profileId={bot.profileId}
        identity={bot.identity}
        name={bot.name}
        size={18}
        decorative
      />
      <span>@{bot.name}</span>
    </button>
  );
}

/** What may follow a Bot's name in a typed address. Japanese puts no space after it, so a name in
 * Latin letters also ends at the first character of another script. */
const AFTER_LATIN_NAME = /[\s,:]|[^\p{ASCII}\p{Script=Latin}]/u;
const AFTER_NAME = /[\s,:\u3001\uff0c\uff1a]/u;

function nameEnds(text: string, name: string): boolean {
  const next = text.charAt(name.length);
  return (/[\p{ASCII}\p{Script=Latin}]$/u.test(name) ? AFTER_LATIN_NAME : AFTER_NAME).test(next);
}

/** A typed address is valid only for a unique enabled member. A selection uses the member
 * key directly so members with the same name are still addressable. */
export function botMention<Member extends ThreadBot>(text: string, bots: readonly Member[]) {
  const query = text.trimStart();
  const at = text.search(/(?:^|\s)@[^@\s]*$/u);
  const prefix = query.startsWith("@") ? query.slice(1).toLowerCase() : null;
  const exact =
    prefix === null
      ? []
      : bots.filter(
          (bot) => prefix.startsWith(bot.name.toLowerCase()) && nameEnds(prefix, bot.name),
        );
  const longest = Math.max(0, ...exact.map((bot) => bot.name.length));
  const best = exact.filter((bot) => bot.name.length === longest);
  const target = best.length === 1 ? best[0] : undefined;
  const body = longest
    ? query.slice(longest + 1).replace(/^[,:\u3001\uff0c\uff1a]?\s*/u, "")
    : text;
  // A trailing mention in the message cannot consume an unresolved address at the front.
  const term = prefix ?? (at < 0 ? null : text.slice(text.lastIndexOf("@") + 1).toLowerCase());
  const matches =
    term === null || target ? [] : bots.filter((bot) => bot.name.toLowerCase().startsWith(term));
  // A manual pick replaces an unknown address, keeping the words typed after it. The
  // address is the Latin part right after @, or a first word in another script with a space after it.
  const rest =
    prefix === null
      ? at < 0
        ? text
        : text.slice(0, text.lastIndexOf("@"))
      : matches.length
        ? ""
        : query.replace(/^@(?:[\u0021-\u007e\p{Script=Latin}]+|\S+(?=\s))?\s*/u, "");
  return {
    target,
    matches,
    body,
    incomplete: prefix !== null && !target,
    rest: longest ? body : rest,
  };
}
