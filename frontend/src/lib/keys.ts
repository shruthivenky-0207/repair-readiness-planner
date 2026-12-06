/**
 * True when a global hotkey should leave this key event alone: typing in a field, a modifier chord,
 * or Space/Enter on a focused control that already activates on those keys (buttons, links, tabs,
 * checkboxes, summaries). Without this, Space on a focused button both clicked it and toggled playback.
 */
export function ignoreHotkey(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return true;
  const el = e.target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable) return true;
  if (tag === "INPUT") {
    const type = (el as HTMLInputElement).type;
    // a focused checkbox or radio only owns Space and Enter; other keys stay global
    if (type === "checkbox" || type === "radio") return e.key === " " || e.key === "Enter";
    return true;
  }
  if (e.key === " " || e.key === "Enter") {
    if (tag === "BUTTON" || tag === "A" || tag === "SUMMARY") return true;
    const role = el.getAttribute("role");
    if (role && ["button", "tab", "link", "checkbox", "switch", "radio", "option"].includes(role)) return true;
  }
  return false;
}
