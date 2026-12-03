// 表示先はメインタブの表示に合わせる．
export function observeTabAvailability(root: HTMLElement): () => void {
    const tabs = root.querySelector('.tabs');
    if (!tabs) return () => {};

    const sync = () => {
        for (const item of root.querySelectorAll<HTMLElement>('[data-needs-tab]')) {
            const tab = tabs.querySelector(`[data-tab="${item.dataset.needsTab}"]`);
            item.hidden = !tab;
            for (let node = tab; node; node = node === tabs ? null : node.parentElement) {
                if (node.matches('[hidden], [aria-hidden="true"]') || getComputedStyle(node).display === 'none') {
                    item.hidden = true;
                    break;
                }
            }
        }
    };

    const observer = new MutationObserver(sync);
    observer.observe(tabs, {
        attributes: true,
        attributeFilter: ['hidden', 'style', 'class', 'aria-hidden'],
        childList: true,
        subtree: true,
    });
    sync();
    return () => observer.disconnect();
}
