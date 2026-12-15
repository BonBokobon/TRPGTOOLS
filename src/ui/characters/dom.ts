type Child = Node | string | null | false | undefined;
type Props<K extends keyof HTMLElementTagNameMap> = Partial<Omit<HTMLElementTagNameMap[K], "style">> & {
  role?: string; dataset?: Record<string, string>; ariaLabel?: string; for?: string;
};
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props<K> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const { dataset, role, ariaLabel, for: htmlFor, ...rest } = props;
  const element = Object.assign(document.createElement(tag), rest);
  if (dataset) Object.assign(element.dataset, dataset);
  if (role) element.setAttribute("role", role);
  if (ariaLabel) element.setAttribute("aria-label", ariaLabel);
  if (htmlFor) element.setAttribute("for", htmlFor);
  // append は使わない。workers-types の Element（HTMLRewriter 用）と型が衝突する。
  for (const child of children) if (child) element.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  return element;
}
export const button = (label: string, onclick: () => void, className = "") =>
  h("button", { type: "button", textContent: label, onclick, className });
let counter = 0;
export const uid = (prefix: string) => `${prefix}-${++counter}`;
