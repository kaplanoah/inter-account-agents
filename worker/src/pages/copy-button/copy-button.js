/*
 * The website's only script, and only pages with text to copy may load it. It puts a copy button in
 * each box of that text, and copies the text when someone clicks it. It sends nothing anywhere.
 */

/** Drawings from Lucide: copy and check. Its license is in ../icons/LICENSE. */
const ICONS = {
  copy: "M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2zM4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2",
  copied: "M20 6 9 17l-5-5",
};
const COPIED_SHOWN_MS = 3000;

/** @param {keyof typeof ICONS} name */
function drawIcon(name) {
  const namespace = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(namespace, "svg");
  icon.setAttribute("class", "icon");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("aria-hidden", "true");
  const line = document.createElementNS(namespace, "path");
  line.setAttribute("d", ICONS[name]);
  icon.append(line);
  return icon;
}

/** @param {Element} text */
function addCopyButton(text) {
  const label = /** @type {Element} */ (text.previousElementSibling);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "copy-button";
  button.setAttribute("aria-label", `Copy: ${label.textContent}`);
  button.append(drawIcon("copy"));

  // Empty until there is something to say, because screen readers announce only what changes in it.
  const status = document.createElement("span");
  status.className = "copy-status";
  status.setAttribute("role", "status");
  label.append(status);

  const box = document.createElement("div");
  box.className = "copy-box";
  text.replaceWith(box);
  box.append(text, button);

  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let reset;
  button.addEventListener("click", async () => {
    clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(text.textContent ?? "");
    } catch {
      button.replaceChildren(drawIcon("copy"));
      status.textContent = "That didn't copy. Select the text and copy it.";
      return;
    }
    button.replaceChildren(drawIcon("copied"));
    status.textContent = "Copied";
    reset = setTimeout(() => {
      button.replaceChildren(drawIcon("copy"));
      status.textContent = "";
    }, COPIED_SHOWN_MS);
  });
}

// Without a clipboard there is no button, and the text can still be selected.
if (navigator.clipboard !== undefined) document.querySelectorAll(".copy").forEach(addCopyButton);
