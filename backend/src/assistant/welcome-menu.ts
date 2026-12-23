import type { WelcomeMenu, WelcomeMenuItem } from '../database/schema';
import type { InteractiveChoice } from '../whatsapp/interactive';

const GREETINGS = new Set([
  'hi', 'hello', 'hey', 'hallo', 'helo', 'hola', 'start', 'menu', 'help', 'options',
  'habari', 'mambo', 'niaje', 'sasa', 'jambo', 'hujambo', 'salama', 'msaada', 'menyu',
  'good morning', 'good afternoon', 'good evening', 'habari yako', 'habari za asubuhi', 'habari za mchana', 'habari za jioni', '0',
]);

/** A message that is only a greeting (or "menu"), e.g. "Hi!", "Habari", "menu". */
export function isGreeting(text: string): boolean {
  const t = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  return t.length > 0 && t.length <= 30 && GREETINGS.has(t);
}

export const menuChoices = (menu: WelcomeMenu): InteractiveChoice[] => menu.items.slice(0, 10).map((it, i) => ({ id: `menu:${i}`, title: it.title }));

/**
 * Which menu item the customer picked: a button/list reply carries the item's title; a typed
 * number counts only right after the menu was sent.
 */
export function pickedItem(menu: WelcomeMenu, text: string, menuWasLast: boolean): WelcomeMenuItem | null {
  const t = text.trim().toLowerCase();
  const byTitle = menu.items.find((it) => it.title.trim().toLowerCase() === t);
  if (byTitle) return byTitle;
  if (menuWasLast && /^\d{1,2}$/.test(t)) return menu.items[Number(t) - 1] ?? null;
  return null;
}

export const menuIsLive = (menu: WelcomeMenu | null | undefined): menu is WelcomeMenu => !!menu?.enabled && menu.items.length > 0;
