import { isGreeting, pickedItem } from './welcome-menu';
import { choicesAsText, interactivePayload } from '../whatsapp/interactive';

const menu = {
  enabled: true,
  greeting: 'Welcome to Safelink. What do you need?',
  items: [
    { title: 'Pay my bill', action: 'answer' as const, answer: 'Paybill 123456, account = your phone number.' },
    { title: 'Internet is down', action: 'ask' as const },
    { title: 'Talk to a person', action: 'agent' as const },
  ],
};

describe('welcome menu', () => {
  it('spots plain greetings only', () => {
    for (const t of ['Hi', 'hello!', 'Habari', 'MENU', 'good morning', 'mambo?']) expect(isGreeting(t)).toBe(true);
    for (const t of ['hi my internet is down', 'pay', '', 'hello there I paid but nothing happened']) expect(isGreeting(t)).toBe(false);
  });
  it('matches a picked item by title, and by number only right after the menu', () => {
    expect(pickedItem(menu, 'pay my bill', false)?.action).toBe('answer');
    expect(pickedItem(menu, '3', true)?.action).toBe('agent');
    expect(pickedItem(menu, '3', false)).toBeNull();
    expect(pickedItem(menu, '9', true)).toBeNull();
  });
  it('builds buttons for up to 3 short choices, a list otherwise, and a text fallback', () => {
    const choices = menu.items.map((it, i) => ({ id: `menu:${i}`, title: it.title }));
    expect(interactivePayload('Hi', choices)?.type).toBe('button');
    const many = [...choices, { id: 'menu:3', title: 'Change my Wi-Fi password please' }];
    const list = interactivePayload('Hi', many) as { type: string; action: { sections: { rows: { title: string }[] }[] } };
    expect(list.type).toBe('list');
    expect(list.action.sections[0].rows[3].title.length).toBeLessThanOrEqual(24);
    expect(choicesAsText('Hi', choices)).toContain('3. Talk to a person');
  });
});
