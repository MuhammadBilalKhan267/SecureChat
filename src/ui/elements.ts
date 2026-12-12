import { createElement, type IconNode, LockKeyhole } from "lucide";

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = "",
  value = "",
) {
  const node = document.createElement(tag);
  node.className = cls;
  node.textContent = value;
  return node;
}
export function icon(shape: IconNode) {
  return createElement(shape, {
    width: 20,
    height: 20,
    "aria-hidden": "true",
    "stroke-width": 1.8,
  });
}
export function button(
  label: string,
  click: () => void,
  shape?: IconNode,
  cls = "",
) {
  const node = el("button", cls);
  node.type = "button";
  node.title = label;
  node.setAttribute("aria-label", label);
  if (shape) node.append(icon(shape));
  if (!cls.includes("icon")) node.append(label);
  node.onclick = (event) => {
    if (event.isTrusted) click();
  };
  return node;
}

export function brand() {
  const mark = el("span", "mark");
  mark.append(icon(LockKeyhole));
  return mark;
}
