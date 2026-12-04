import { useEffect } from 'react';

/** Replaces the browser's own title popups app-wide with one styled tooltip. */
export function TitleTooltip() {
  useEffect(() => {
    const tip = document.createElement('div');
    tip.className = 'app-tip';
    tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);
    let el: HTMLElement | null = null, timer = 0;
    const hide = () => {
      window.clearTimeout(timer);
      if (el?.dataset['tip'] != null) { el.setAttribute('title', el.dataset['tip']); delete el.dataset['tip']; }
      el = null; tip.classList.remove('on');
    };
    const show = (target: HTMLElement) => {
      const text = target.getAttribute('title');
      if (!text) return;
      el = target; target.dataset['tip'] = text; target.removeAttribute('title');
      timer = window.setTimeout(() => {
        tip.textContent = text;
        const r = target.getBoundingClientRect();
        tip.classList.add('on');
        const w = tip.offsetWidth, h = tip.offsetHeight;
        const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
        const top = r.top - h - 8 < 8 ? r.bottom + 8 : r.top - h - 8;
        tip.style.left = `${left}px`; tip.style.top = `${top}px`;
      }, target.matches('.send-wrap') ? 650 : 250);
    };
    const over = (e: Event) => {
      const t = (e.target as Element | null)?.closest?.('[title]') as HTMLElement | null;
      if (t && t !== el) { hide(); show(t); }
    };
    const out = (e: Event) => {
      if (el && !el.contains((e as MouseEvent).relatedTarget as Node | null)) hide();
    };
    document.addEventListener('pointerover', over);
    document.addEventListener('pointerout', out);
    document.addEventListener('focusin', over);
    document.addEventListener('focusout', hide);
    window.addEventListener('scroll', hide, true);
    document.addEventListener('pointerdown', hide);
    return () => {
      hide(); tip.remove();
      document.removeEventListener('pointerover', over); document.removeEventListener('pointerout', out);
      document.removeEventListener('focusin', over); document.removeEventListener('focusout', hide);
      window.removeEventListener('scroll', hide, true); document.removeEventListener('pointerdown', hide);
    };
  }, []);
  return null;
}
