import {
  ActionRowBuilder,
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  ThumbnailBuilder,
  escapeMarkdown,
  type APIComponentInContainer,
  type APIContainerComponent,
  type InteractionEditReplyOptions,
  type InteractionReplyOptions,
  type MessageActionRowComponentBuilder,
  type MessageCreateOptions,
} from "discord.js";

/**
 * Number of U+2800 BRAILLE PATTERN BLANK characters in the line that ends every card.
 *
 * Discord sizes a Components V2 container to its widest child and offers no width
 * setting, so a card with a row of five buttons renders wider than a text-only card.
 * Every card therefore ends with a small-text line of this many braille blanks. The
 * character renders as empty space, and unlike ordinary spaces markdown does not
 * collapse it, so the line gives every card the same minimum width.
 *
 * Tuning: if one card still renders wider than the rest, some line in it is wider
 * than the spacer, so raise this number (or shorten that line). If the cards look
 * too wide, or the spacer line wraps onto a second line on a narrow desktop window,
 * lower it. Keep card copy shorter than the spacer so no line sets the width.
 */
export const CARD_WIDTH_SPACER_LENGTH = 62;

const BRAILLE_PATTERN_BLANK = "⠀";
const CARD_WIDTH_SPACER_LINE = `-# ${BRAILLE_PATTERN_BLANK.repeat(CARD_WIDTH_SPACER_LENGTH)}`;

/** Discord rejects a message with more components than this, counting nested ones. */
export const DISCORD_MESSAGE_COMPONENT_LIMIT = 40;
/** Discord rejects a message whose text displays hold more characters than this in total. */
export const DISCORD_MESSAGE_TEXT_LIMIT = 4_000;

/** Longest track title in a numbered list line; keeps the line inside the spacer width. */
export const CARD_LIST_TITLE_MAX = 30;
/** Longest artist name in a numbered list line. */
export const CARD_LIST_AUTHOR_MAX = 16;
/** Longest track title used as a `###` heading next to artwork. */
export const CARD_HEADING_TITLE_MAX = 34;
/** Longest artist name in the line under a `###` track heading. */
export const CARD_HEADING_AUTHOR_MAX = 24;
/** Longest feedback or error line under a card. */
const CARD_STATUS_MAX = 160;

/** Accent colours, matching the web dashboard. */
export const CARD_ACCENT_COLORS = {
  playing: 0x3fe0f0,
  paused: 0xf5b971,
  idle: 0x8b7be8,
  danger: 0xff4f9e,
} as const;

export type CardTone = keyof typeof CARD_ACCENT_COLORS;

/** Who sees a reply. Public replies are seen by the whole channel. */
export type CardVisibility = "ephemeral" | "public";

/** The part of a Discord message the edit helper needs; matches `Message#flags`. */
type ExistingMessage = { flags: { has(flag: MessageFlags): boolean } };

export type CardHero = {
  /** Plain text; escaped and truncated here. */
  title: string;
  /** Lines under the title. Callers escape any outside text in them. */
  lines: string[];
  artworkUrl: string | null | undefined;
};

export type CardListLine = {
  position: number;
  /** Plain text; escaped and truncated here. */
  title: string;
  /** Short details after the title, such as the artist and duration. Already escaped. */
  details: string[];
  selected: boolean;
};

/** Cuts text to `maxLength` characters, ending with "..." when it was longer. */
export function truncateCardText(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, Math.max(0, maxLength - 3))}...`;
}

/**
 * Makes outside text (track titles, artists, playlist names, error text) safe to place
 * inside card markdown: truncates first so an escape is never cut in half.
 */
export function cardSafeText(value: string, maxLength: number): string {
  return escapeMarkdown(truncateCardText(value.replace(/\s+/g, " ").trim(), maxLength));
}

/** A small uppercase line at the top of every card, naming the part of the bot it came from. */
export function formatCardEyebrow(section: string): string {
  return `-# LAST MUSIC · ${section.toUpperCase()}`;
}

/** One numbered list line: `` `01` **Title** · Artist · 3:12 ``, block-quoted when selected. */
export function formatCardListLine(line: CardListLine): string {
  const number = `\`${String(line.position).padStart(2, "0")}\``;
  const title = `**${cardSafeText(line.title, CARD_LIST_TITLE_MAX)}**`;
  const body = [`${number} ${title}`, ...line.details].join(" · ");
  return line.selected ? `> ${body}` : body;
}

/** Artwork can only be shown when Discord can fetch it over http(s). */
export function isCardArtworkUrl(value: string | null | undefined): value is string {
  if (!value) {
    return false;
  }

  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Builds one card: a Components V2 container in the shared design. Add parts in
 * reading order; `build()` closes the card with the optional footnote and the
 * width spacer, and checks Discord's size limits.
 */
export class CardBuilder {
  private readonly container = new ContainerBuilder();
  private footnoteText: string | null = null;

  constructor(tone: CardTone) {
    this.container.setAccentColor(CARD_ACCENT_COLORS[tone]);
  }

  /** The eyebrow, plus a `###` heading when one is given. */
  header(section: string, heading?: string): this {
    const lines = [formatCardEyebrow(section)];
    if (heading) {
      lines.push(`### ${heading}`);
    }
    return this.text(...lines);
  }

  /** A track (or other item) headline, with its artwork beside it when the artwork is usable. */
  hero(hero: CardHero): this {
    const content = [`### ${cardSafeText(hero.title, CARD_HEADING_TITLE_MAX)}`, ...hero.lines].join("\n");
    if (!isCardArtworkUrl(hero.artworkUrl)) {
      return this.text(content);
    }

    this.container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(content))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(hero.artworkUrl)),
    );
    return this;
  }

  /** One text display holding the given lines; empty lines are kept, an empty call adds nothing. */
  text(...lines: string[]): this {
    const content = lines.join("\n");
    if (!content.trim()) {
      return this;
    }

    this.container.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
    return this;
  }

  divider(): this {
    this.container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
    );
    return this;
  }

  /** Feedback from the last action and the player's last error, as short small-text lines. */
  status(feedback: string | null, error: string | null): this {
    const lines: string[] = [];
    if (feedback) {
      lines.push(`-# ${cardSafeText(feedback, CARD_STATUS_MAX)}`);
    }
    if (error) {
      lines.push(`-# **Error:** ${cardSafeText(error, CARD_STATUS_MAX)}`);
    }
    return this.text(...lines);
  }

  actions(...rows: Array<ActionRowBuilder<MessageActionRowComponentBuilder>>): this {
    if (rows.length) {
      this.container.addActionRowComponents(...rows);
    }
    return this;
  }

  /** Footer-style copy, shown in small text just above the width spacer. */
  footnote(text: string): this {
    this.footnoteText = text;
    return this;
  }

  build(): ContainerBuilder {
    const closing = this.footnoteText
      ? [`-# ${this.footnoteText}`, CARD_WIDTH_SPACER_LINE]
      : [CARD_WIDTH_SPACER_LINE];
    this.container.addTextDisplayComponents(new TextDisplayBuilder().setContent(closing.join("\n")));
    assertWithinDiscordLimits(this.container.toJSON());
    return this.container;
  }
}

export type NoticeCardOptions = {
  section: string;
  title: string;
  message: string;
  tone: CardTone;
};

/** A short card for one-line replies: confirmations, refusals and errors. */
export function buildNoticeCard(options: NoticeCardOptions): ContainerBuilder {
  return new CardBuilder(options.tone).header(options.section, options.title).text(options.message).build();
}

/** Payload for `reply` and `followUp`. */
export function cardReply(card: ContainerBuilder, visibility: CardVisibility): InteractionReplyOptions {
  return {
    components: [card],
    flags:
      visibility === "ephemeral"
        ? [MessageFlags.IsComponentsV2, MessageFlags.Ephemeral]
        : [MessageFlags.IsComponentsV2],
  };
}

/** Payload for `channel.send`. */
export function cardMessage(card: ContainerBuilder): MessageCreateOptions {
  return {
    components: [card],
    flags: [MessageFlags.IsComponentsV2],
  };
}

/**
 * Payload for `editReply`. Pass the message being replaced when it may predate cards
 * (for example an embed panel opened before an update): Discord does not allow a
 * Components V2 message to keep embeds, so those are cleared on that one edit. Panels
 * never had text content, so content is left alone.
 */
export function cardEdit(card: ContainerBuilder, replacing: ExistingMessage | null = null): InteractionEditReplyOptions {
  const payload: InteractionEditReplyOptions = {
    components: [card],
    flags: [MessageFlags.IsComponentsV2],
  };

  if (replacing && !replacing.flags.has(MessageFlags.IsComponentsV2)) {
    payload.embeds = [];
  }

  return payload;
}

/** Every text display's content in a card, in order. */
export function collectCardText(card: APIContainerComponent): string[] {
  const texts: string[] = [];
  const visit = (component: APIComponentInContainer | { type: number }): void => {
    if ("content" in component && typeof component.content === "string") {
      texts.push(component.content);
    }
    if ("components" in component && Array.isArray(component.components)) {
      for (const child of component.components) {
        visit(child);
      }
    }
  };

  for (const component of card.components) {
    visit(component);
  }
  return texts;
}

/** Components in a card as Discord counts them: the container and everything nested in it. */
export function countCardComponents(card: APIContainerComponent): number {
  const count = (component: { components?: unknown; accessory?: unknown }): number => {
    const children = Array.isArray(component.components) ? (component.components as Array<typeof component>) : [];
    const accessory = component.accessory ? 1 : 0;
    return 1 + accessory + children.reduce((total, child) => total + count(child), 0);
  };

  return count(card);
}

function assertWithinDiscordLimits(card: APIContainerComponent): void {
  const components = countCardComponents(card);
  if (components > DISCORD_MESSAGE_COMPONENT_LIMIT) {
    throw new Error(`Card has ${components} components; Discord allows ${DISCORD_MESSAGE_COMPONENT_LIMIT}.`);
  }

  const textLength = collectCardText(card).reduce((total, text) => total + text.length, 0);
  if (textLength > DISCORD_MESSAGE_TEXT_LIMIT) {
    throw new Error(`Card has ${textLength} characters of text; Discord allows ${DISCORD_MESSAGE_TEXT_LIMIT}.`);
  }
}
