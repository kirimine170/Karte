import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { observeTabAvailability } from '../tab-availability';

let tab: HTMLButtonElement;
let card: HTMLButtonElement;
let stop: () => void;

beforeEach(() => {
    document.body.innerHTML = `
        <div class="tabs"><button data-tab="board">ボード</button></div>
        <button data-needs-tab="board">ボード</button>
    `;
    tab = document.querySelector('button[data-tab]')!;
    card = document.querySelector('button[data-needs-tab]')!;
});

afterEach(() => stop?.());

it.each([
    ['hidden', (button: HTMLButtonElement) => { button.hidden = true; }],
    ['inline display', (button: HTMLButtonElement) => { button.style.display = 'none'; }],
    ['class', (button: HTMLButtonElement) => {
        const style = document.createElement('style');
        style.textContent = '.role-hidden { display: none; }';
        document.head.append(style);
        button.classList.add('role-hidden');
    }],
    ['aria-hidden', (button: HTMLButtonElement) => button.setAttribute('aria-hidden', 'true')],
])('mirrors %s set after initialization and restores visibility', async (_, hide) => {
    stop = observeTabAvailability(document.body);
    expect(card.hidden).toBe(false);
    hide(tab);
    await vi.waitFor(() => expect(card.hidden).toBe(true));
    for (const attribute of ['hidden', 'style', 'class', 'aria-hidden']) tab.removeAttribute(attribute);
    await vi.waitFor(() => expect(card.hidden).toBe(false));
});

it('starts hidden and mirrors removal and reinsertion of the tab', async () => {
    tab.hidden = true;
    stop = observeTabAvailability(document.body);
    expect(card.hidden).toBe(true);
    tab.hidden = false;
    await vi.waitFor(() => expect(card.hidden).toBe(false));
    const tabs = tab.parentElement!;
    tab.remove();
    await vi.waitFor(() => expect(card.hidden).toBe(true));
    tabs.append(tab);
    await vi.waitFor(() => expect(card.hidden).toBe(false));
});
