/** Minimal DOM helpers. Text always goes in as text; only the static icon set is parsed as markup. */

export type Kid = Node | string | null | false;

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const k of kids) if (k) e.append(k);
  return e;
}

export function button(label: string, onClick: () => void, cls = ''): HTMLButtonElement {
  const b = el('button', cls, el('span', '', label));
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

const parser = new DOMParser();
/** Parse trusted, compiled-in SVG. */
export function svg(markup: string): SVGElement {
  const doc = parser.parseFromString(`<svg xmlns="http://www.w3.org/2000/svg" ${markup}</svg>`, 'image/svg+xml');
  return document.importNode(doc.documentElement, true) as unknown as SVGElement;
}

/** Turns "Hold [Q] to block" into text with key caps. */
export function keyed(text: string): DocumentFragment {
  const f = document.createDocumentFragment();
  text.split(/(\[[^\]]+\])/).forEach((part) => {
    if (!part) return;
    if (part[0] === '[') f.append(el('kbd', '', part.slice(1, -1)));
    else f.append(part);
  });
  return f;
}

/** Write only when changed: HUD text updates every frame, layout should not. */
export function setText(e: Element, s: string): void {
  if (e.textContent !== s) e.textContent = s;
}

export function restart(e: HTMLElement | SVGElement, cls: string): void {
  e.classList.remove(cls);
  void (e as HTMLElement).getBoundingClientRect();
  e.classList.add(cls);
}
