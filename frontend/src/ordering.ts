// §16.3: list order shared by the panel (lh-list-view) and the Lovelace card ("Automatic" mode):
// base order (habits, or the manual order of §15.5), then "Near you" groups, favorites, the rest.
import { computeGroups, type CardGroup } from "./groups";
import { sortByHabits } from "./habits";
import type { Card, UserPrefs } from "./types";
import { isArchived } from "./util";

const MAX_MANUAL_ORDER = 2000;

/** §15.5 manual_order: cards sorted by `manual_order` (missing ids at the end by created_at). */
export function sortManual(cards: Card[], order: string[] | undefined): Card[] {
  const pos = new Map((order ?? []).map((id, i) => [id, i]));
  return [...cards].sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9)
    || (a.created_at || "").localeCompare(b.created_at || "") || a.name.localeCompare(b.name));
}

/**
 * §15.5/§17.7: every group in the manual order, split into active (reorderable) and archived.
 * Used by the panel's "Reorder" and by the card's "Reorder cards" (same order, per user).
 */
export function manualGroups(
  cards: Card[], prefs: UserPrefs | null | undefined, userId: string | undefined,
): { active: CardGroup[]; archived: CardGroup[] } {
  const ordered = sortManual(cards.filter((c) => !c.admin_view), prefs?.manual_order);
  const groups = computeGroups(ordered, prefs, userId);
  const isArch = (g: CardGroup) => g.cards.length === 1 && isArchived(g.cards[0]);
  return { active: groups.filter((g) => !isArch(g)), archived: groups.filter(isArch) };
}

/**
 * New `manual_order` from the reordered group keys: a group takes the position of its first card
 * (its cards are written one after the other); groups that appeared meanwhile, then archived cards,
 * keep their order at the end.
 */
export function manualOrderFromKeys(keys: string[], groups: { active: CardGroup[]; archived: CardGroup[] }): string[] {
  const byKey = new Map(groups.active.map((g) => [g.key, g]));
  const ids: string[] = [];
  const used = new Set<string>();
  const add = (g: CardGroup | undefined) => {
    if (!g || used.has(g.key)) return;
    used.add(g.key);
    g.cards.forEach((c) => ids.push(c.id));
  };
  keys.forEach((k) => add(byKey.get(k)));
  groups.active.forEach(add);
  groups.archived.forEach(add);
  return ids.slice(0, MAX_MANUAL_ORDER);
}

/** Base order of the list: manual (chosen by the user) or habits. */
export function baseOrder(cards: Card[], prefs: UserPrefs | null | undefined, manualOn: boolean): Card[] {
  return manualOn ? sortManual(cards, prefs?.manual_order) : sortByHabits(cards);
}

/** Splits entries (already in base order) into Near you / Favorites / the rest, keeping their order. */
export function sections<T extends { group: CardGroup }>(
  entries: T[], isNear: (c: Card) => boolean,
): { near: T[]; favs: T[]; rest: T[] } {
  const near = entries.filter((e) => e.group.cards.some(isNear));
  const others = entries.filter((e) => !near.includes(e));
  const favs = others.filter((e) => e.group.cards.some((c) => c.favorite));
  const rest = others.filter((e) => !favs.includes(e));
  return { near, favs, rest };
}
