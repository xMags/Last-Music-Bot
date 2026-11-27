// Test helpers for reading the Components V2 cards the bot sends. Used by the
// Discord tests only.
import { ComponentType, MessageFlags, type APIContainerComponent } from "discord.js";

import { collectCardText } from "../cardDesign";

type AnyPayload = { components?: unknown[]; flags?: unknown } | undefined;

type JsonComponent = { type: number; components?: JsonComponent[]; accessory?: JsonComponent } & Record<string, unknown>;

function toJson(component: unknown): JsonComponent {
  const withJson = component as { toJSON?: () => unknown };
  return (typeof withJson?.toJSON === "function" ? withJson.toJSON() : component) as JsonComponent;
}

/** The card (container) in a payload. Fails the test when there is not exactly one. */
export function cardOf(payload: AnyPayload): APIContainerComponent {
  const components = (payload?.components ?? []).map(toJson);
  const containers = components.filter((component) => component.type === ComponentType.Container);
  if (containers.length !== 1 || components.length !== 1) {
    throw new Error(`Expected exactly one card in the payload, found ${components.length} top-level components.`);
  }
  return containers[0] as unknown as APIContainerComponent;
}

/** All of a card's text, one text display per line block, joined with newlines. */
export function cardText(payload: AnyPayload): string {
  return collectCardText(cardOf(payload)).join("\n");
}

/** The accent colour of the card. */
export function cardAccent(payload: AnyPayload): number | undefined {
  return cardOf(payload).accent_color ?? undefined;
}

/** True when the payload has the given message flag (flags may be a list or a bit field). */
export function hasFlag(payload: AnyPayload, flag: MessageFlags): boolean {
  const flags = payload?.flags;
  if (Array.isArray(flags)) return flags.includes(flag);
  if (typeof flags === "number" || typeof flags === "bigint") return (BigInt(flags) & BigInt(flag)) !== 0n;
  return false;
}

/** Every component in the card, depth first, as JSON. */
function allComponents(payload: AnyPayload): JsonComponent[] {
  const found: JsonComponent[] = [];
  const visit = (component: JsonComponent): void => {
    found.push(component);
    for (const child of component.components ?? []) visit(child);
    if (component.accessory) visit(component.accessory);
  };
  visit(cardOf(payload) as unknown as JsonComponent);
  return found;
}

export type CardButton = { customId?: string; label?: string; disabled: boolean; style?: number; url?: string };

export function cardButtons(payload: AnyPayload): CardButton[] {
  return allComponents(payload)
    .filter((component) => component.type === ComponentType.Button)
    .map((button) => ({
      customId: button.custom_id as string | undefined,
      label: button.label as string | undefined,
      disabled: Boolean(button.disabled),
      style: button.style as number | undefined,
      url: button.url as string | undefined,
    }));
}

export function cardButton(payload: AnyPayload, label: string): CardButton {
  const button = cardButtons(payload).find((candidate) => candidate.label === label);
  if (!button) {
    throw new Error(`No "${label}" button. Buttons: ${cardButtons(payload).map((b) => b.label).join(", ")}`);
  }
  return button;
}

const SELECT_TYPES = new Set<number>([
  ComponentType.StringSelect,
  ComponentType.UserSelect,
  ComponentType.RoleSelect,
  ComponentType.MentionableSelect,
  ComponentType.ChannelSelect,
]);

export type CardSelect = { customId: string; placeholder?: string; disabled: boolean; options: Array<{ label: string; value: string }> };

export function cardSelects(payload: AnyPayload): CardSelect[] {
  return allComponents(payload)
    .filter((component) => SELECT_TYPES.has(component.type))
    .map((select) => ({
      customId: select.custom_id as string,
      placeholder: select.placeholder as string | undefined,
      disabled: Boolean(select.disabled),
      options: ((select.options as Array<{ label: string; value: string }>) ?? []).map(({ label, value }) => ({ label, value })),
    }));
}

/** The thumbnail URL beside the card's headline, if any. */
export function cardThumbnail(payload: AnyPayload): string | null {
  const thumbnail = allComponents(payload).find((component) => component.type === ComponentType.Thumbnail);
  const media = thumbnail?.media as { url?: string } | undefined;
  return media?.url ?? null;
}
