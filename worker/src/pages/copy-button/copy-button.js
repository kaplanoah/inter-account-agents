/*
 * The website's only script, and only the setup page may load it. It puts a copy button in each box
 * of text to copy, and copies that text when someone clicks it. It sends nothing anywhere.
 */

const ICONS = {
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  copied: "M5 12.5l4.5 4.5L19 7.5",
};
const COPIED_SHOWN_MS = 3000;

/** @param {keyof typeof ICONS} name */
function drawIcon(name) {
  const namespace = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(namespace, "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("width", "20");
  icon.setAttribute("height", "20");
  icon.setAttribute("aria-hidden", "true");
  const line = document.createElementNS(namespace, "path");
  line.setAttribute("d", ICONS[name]);
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", "currentColor");
  line.setAttribute("stroke-width", "1.75");
  line.setAttribute("stroke-linecap", "round");
  line.setAttribute("stroke-linejoin", "round");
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
      status.textContent = "That didn't copy. Click the text to select it, then copy it.";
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

// Without a clipboard there is no button, and a click on the text still selects all of it.
if (navigator.clipboard !== undefined) document.querySelectorAll(".copy").forEach(addCopyButton);
