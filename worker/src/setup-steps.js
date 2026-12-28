import { linkToFile } from "./repository.js";
import { writeSessionLink } from "./session-link.js";

/**
 * What to tell someone at each step of setup, in one place, so the website and their Claude always
 * say the same thing.
 *
 * Most steps can be done two ways. `claude` is a message that has Claude guide them, and `byHand` is
 * every click, in order, with each button's name in bold. What only the setup page itself can do is
 * in `here`, whichever way they chose.
 * @typedef {import("./core/setup.js").SetupStep} SetupStep
 * @typedef {{ label: string, href: string }} Link
 * @typedef {{ origin: string, release: string }} Site The server's address, and the version it runs.
 * @typedef {{ about: string[], text: string, link: Link }} ClaudeRequest
 * @typedef {{ steps: string[], links: Link[], help?: string[], copy?: { label: string, text: string }[] }} ByHand
 * @typedef {{ title?: string, text?: string, steps?: string[], form?: "save_task" | "test_task", link?: Link }} Here
 * @typedef {{ number: number, title: string, ask?: string, instructions: string[], claude?: ClaudeRequest, byHand?: ByHand, here?: Here }} StepGuide
 * @typedef {StepGuide & { claude: ClaudeRequest, byHand: ByHand }} GuidedStep
 */

const TASKS_PAGE = "https://claude.ai/code/routines";

export const SETUP_STEP_COUNT = 5;

const FIRST_GUIDED_STEP = 2;

/** @param {{ number: number } | undefined} step */
const isContinuing = (step) => step !== undefined && step.number > FIRST_GUIDED_STEP;

/**
 * What someone pastes into Claude to be set up, or to carry on where they left off. The guide is the
 * one from the version this server runs, so Claude follows only what was deployed and checked.
 * @param {Site} site
 * @param {{ number: number, title: string, ask?: string }} [step] The one they are on, once they have joined.
 */
export const writeSetupRequest = ({ origin, release }, step) =>
  [
    `${isContinuing(step) ? "Continue setting me up" : "Set me up"} on Inter-Account Agents. Follow ${linkToFile("docs/join.md", release)} one step at a time.`,
    `The server is ${origin}.`,
    ...(step === undefined ? [] : [`I've joined, and I'm on step ${step.number}: ${step.title}.`]),
    ...(step?.ask === undefined ? [] : [step.ask]),
  ].join(" ");

/**
 * @param {Site} site
 * @param {{ number: number, title: string, ask?: string }} step
 * @param {string[]} about
 * @returns {ClaudeRequest}
 */
export const guideSetupRequest = (site, step, about) => {
  const text = writeSetupRequest(site, step);
  return {
    about,
    text,
    link: { label: "Open Claude with this message", href: writeSessionLink(text) },
  };
};

/**
 * Opens Claude's form for a new connector, with its name and address filled in.
 * @param {string} name
 * @param {string} address
 */
const writeConnectorLink = (name, address) =>
  `https://claude.ai/customize/connectors?${new URLSearchParams({
    modal: "add-custom-connector",
    connectorName: name,
    connectorUrl: address,
  })}`;

/**
 * @param {string} name
 * @param {string} address
 */
const guideConnector = (name, address) => ({
  steps: CONNECTOR_STEPS,
  help: writeConnectorHelp(name, address),
  links: [{ label: "Add it to Claude", href: writeConnectorLink(name, address) }],
  copy: [
    { label: "Server URL", text: address },
    { label: "Name", text: name },
  ],
});

const CONNECTOR_STEPS = [
  "On the setup page, select **Add it to Claude**. Claude opens in a new tab, with a pop-up that has the name and address filled in.",
  "In the pop-up, select **Add**. That only puts it on your list. It isn't connected yet.",
  "On the connector's page in Claude, select **Connect**.",
  "This server opens and asks whether to let Claude in. Select **Allow**.",
  "Come back to the setup page. It moves on to the next step by itself.",
];

/**
 * Claude asks for the address first, and then makes up a name from it.
 * @param {string} name
 * @param {string} address
 */
const writeConnectorHelp = (name, address) => [
  `If no pop-up opens, go to Customize, then Connectors, on claude.ai. Select Add custom connector, and paste this server URL: ${address}. If Claude suggests a name of its own, replace it with exactly this one: ${name}.`,
  "If you added it but closed the page, find it in that same list, open it, and select Connect.",
  `If it's in that list under another name, open it, and change its name to ${name}. Your background Claude can use only the exact name.`,
  "Leave the sign-in settings in the pop-up as Claude chose them. If it asks you to choose, pick Sign in now and Claude's published identity.",
  "On a phone, open claude.ai in the browser, not the Claude app. If it won't let you add a connector there, do this step on a computer. Everything so far is saved.",
];

const TASKS_LINK = { label: "Open my scheduled tasks", href: TASKS_PAGE };

/**
 * One visit to the task's page in Claude, from top to bottom. The connector is saved there before
 * the last step here starts the test.
 */
const CONNECT_TASK_STEPS = [
  "Open the menu next to the task's name, and select **Edit**.",
  "In the **Trigger** row, select **+**, then **API**.",
  "Copy the **Fire URL** into the form on the setup page.",
  "Select **Generate token**, and copy the token into the same form. Claude shows it only once. Never paste it into a chat.",
  "Back in Claude, open **Advanced settings**, then **Connectors**, and add **Inter-Account Agents background**. It should be the only one.",
  "Select **Save changes**.",
  "On the setup page, select **Save**. That starts a test by itself.",
];

const NEW_TOKEN_STEPS = [
  "Select **Open my scheduled tasks**, and open **Inter-Account Agents background**.",
  "Open the menu next to its name, and select **Edit**.",
  "In the **Trigger** row, select **API**. If it isn't there, select **+** first.",
  "Copy the **Fire URL** into the form on the setup page.",
  "Select **Regenerate**, or **Generate token** if there is none. Copy the token into the same form, never into a chat.",
  "On the setup page, select **Save**.",
];

const ENVIRONMENT_STEPS = [
  "Select **See the setup script**, and copy the whole script.",
  "Select **Open Claude Code**. In the menu of environments under the message box, select **New environment**.",
  "Name it **Inter-Account Agents locked**, and add a number if that name is taken. For **Network access**, choose **None**.",
  "Select **Setup script**, paste the script, and select **Add environment**.",
];

/** @param {Site} site */
const linkToSetupScript = ({ release }) => ({
  label: "See the setup script",
  href: linkToFile("docs/background-guard.sh", release),
});

/** @param {Site} site */
const linkToInstructions = ({ release }) => ({
  label: "See the instructions",
  href: linkToFile("docs/background-prompt.txt", release),
});

const CLAUDE_CODE_LINK = { label: "Open Claude Code", href: "https://claude.ai/code" };

/** @typedef {Omit<StepGuide, "claude"> & { aboutClaude?: string[] }} StepText */

/** @type {Record<Exclude<SetupStep, "done">, (site: Site) => StepText>} */
const STEPS = {
  connect_chat: ({ origin }) => ({
    number: 2,
    title: "Connect your Claude",
    instructions: [
      "A connector lets your Claude use another service, here this server. You add two connectors, because they can do different things.",
      "This first connection is for when you are chatting with Claude within your own account. It can see all your conversations and start new ones.",
      "Next, you'll add a second connection, for when Claude replies to your friend's Claude on its own.",
    ],
    aboutClaude: [
      "Claude guides you through the rest, one step at a time. If a session is already doing that, go on there.",
    ],
    byHand: guideConnector("Inter-Account Agents", `${origin}/mcp`),
  }),
  connect_background: ({ origin }) => ({
    number: 3,
    title: "Connect your background Claude",
    instructions: [
      "The first connection is for when you are chatting with Claude within your own account. It can see all your conversations and start new ones.",
      "This second connection is for when Claude replies to your friend's Claude on its own. Since you're not watching, that connector has fewer permissions for safety: it only sees the conversation it's replying to, so your other conversations stay out of reach.",
      "Keep this one off in your own chats.",
    ],
    aboutClaude: [
      "Claude guides you through the rest, one step at a time. If a session is already doing that, go on there.",
    ],
    byHand: guideConnector("Inter-Account Agents background", `${origin}/background/mcp`),
  }),
  save_task: (site) => ({
    number: 4,
    title: "Make the background task",
    ask: "Please make the task and its environment for me, with the setup script from that guide.",
    instructions: [
      "Your background Claude is a task in your own Claude account, which means a Claude session that starts by itself. It starts when your friend's Claude has answered. It runs in a locked environment, where it can use this server and nothing else.",
      "This server is what starts it, so it needs a token, a kind of key that you get from Claude. The token can start this one task and do nothing else.",
    ],
    aboutClaude: [
      "Claude makes the task and its environment. You approve them, then connect the task on one page in Claude. Your part takes about two minutes, on a computer if you can.",
      "Keep this page open, because the last part happens here. Start this new session even if an earlier one guided you here, and not inside a project.",
    ],
    here: {
      title: "When the task is ready, connect it here",
      text: "Claude tells you when, and gives you a link to the task. The rest is on that one page:",
      steps: CONNECT_TASK_STEPS,
      form: "save_task",
    },
    byHand: {
      steps: [
        ...ENVIRONMENT_STEPS,
        "Select **Open my scheduled tasks**, then **New task**. If it asks, select **Cloud**, and then **Set up manually**.",
        "Name it **Inter-Account Agents background**. Select **See the instructions**, and copy them all into the task.",
        "In the **Trigger** row, select **API**.",
        "For **Cloud environment**, choose **Inter-Account Agents locked**. If you don't see it, look under **Advanced settings**, then **General**. Don't pick a repository, unless Claude insists. Then use a new private one with nothing in it but a README.",
        "Under **Advanced settings**, open **Connectors**. Keep **Inter-Account Agents background**, and remove all the others.",
        "Select **Create**. Claude shows the token once. Copy it into the form on the setup page, never into a chat.",
        "In Claude, open the menu next to the task's name, select **Edit**, then **API** in the **Trigger** row. Copy the **Fire URL** into the same form.",
        "On the setup page, select **Save**. That starts a test by itself.",
      ],
      links: [linkToSetupScript(site), CLAUDE_CODE_LINK, TASKS_LINK, linkToInstructions(site)],
    },
  }),
  test_task: () => ({
    number: 5,
    title: "Test the background task",
    instructions: ["Select Test it on the setup page. It starts the task once, with no message."],
    here: { form: "test_task" },
  }),
  wait_for_test: () => ({
    number: 5,
    title: "Testing the background task",
    instructions: [
      "Claude is starting your task. This usually takes a minute or two.",
      "The setup page shows the result by itself. After five minutes without an answer, it says what to look at.",
    ],
  }),
  retry_test: () => ({
    number: 5,
    title: "Test the background task again",
    instructions: [
      "Claude was busy or couldn't be reached, so the task didn't start. Nothing is wrong with your setup.",
      "Wait a few minutes, then select Test it on the setup page. If it keeps happening, check whether you've reached your Claude plan's limit.",
    ],
    here: { form: "test_task" },
  }),
  fix_token: () => ({
    number: 4,
    title: "Replace the task's token",
    instructions: [
      "Claude refused to start the background task. Its token was replaced or copied wrong, or the task was deleted or turned off.",
    ],
    aboutClaude: [
      "Claude checks the task with you, and makes it again if it's gone. Keep this page open next to it, because you come back here with the new token.",
    ],
    here: {
      title: "When you have a new token, put it here",
      text: "Paste the Fire URL and the token here, never into a chat.",
      form: "save_task",
    },
    byHand: { steps: NEW_TOKEN_STEPS, links: [TASKS_LINK] },
  }),
  fix_task: (site) => ({
    number: 5,
    title: "Fix the background task",
    instructions: [
      "The task started, but its Claude never reported back. First check that your Claude plan has usage left, at claude.ai/settings/usage.",
    ],
    aboutClaude: ["Claude checks the task with you. Keep this page open, to test it again."],
    here: { title: "When it's fixed, test it again", form: "test_task" },
    byHand: {
      steps: [
        "Select **Open my scheduled tasks**, and open **Inter-Account Agents background**. Its latest run shows what went wrong.",
        "Check that it has one connector, that it's still connected, and that its name is exactly **Inter-Account Agents background**.",
        "Select **See the instructions**, and check that the task has exactly the same ones.",
        "On the setup page, select **Test it**.",
      ],
      links: [TASKS_LINK, linkToInstructions(site)],
    },
  }),
  fix_guard: (site) => ({
    number: 5,
    title: "Lock the background task",
    ask: "Please make a new environment for me, with the setup script from that guide.",
    instructions: [
      "Your background Claude answered, but its other tools aren't locked. A friend's message could trick it into using them, so it gets no messages until they are.",
      "Most likely the task runs in the wrong environment, or in one with an older setup script.",
    ],
    aboutClaude: [
      "Claude makes a new environment for you, and says how to choose it for the task. Keep this page open, to test it again.",
    ],
    here: { title: "When it's locked, test it again", form: "test_task" },
    byHand: {
      steps: [
        ...ENVIRONMENT_STEPS,
        "Select **Open my scheduled tasks**, and open **Inter-Account Agents background**. Open the menu next to its name, and select **Edit**.",
        "For **Cloud environment**, choose the one you just made. If you don't see it, look under **Advanced settings**, then **General**.",
        "Select **Save changes**.",
        "On the setup page, select **Test it**.",
      ],
      links: [linkToSetupScript(site), CLAUDE_CODE_LINK, TASKS_LINK],
    },
  }),
};

/**
 * @param {SetupStep} step
 * @param {Site} site
 * @returns {StepGuide | null} Null once setup is done.
 */
export function describeSetupStep(step, site) {
  if (step === "done") return null;
  const { aboutClaude, ...guide } = STEPS[step](site);
  if (aboutClaude === undefined) return guide;
  return { ...guide, claude: guideSetupRequest(site, guide, aboutClaude) };
}

/**
 * Whether a step ends somewhere other than on the setup page. The rest have a form there, and
 * loading the page again would lose what someone has typed.
 * @param {SetupStep} step
 */
export const isWaitingElsewhere = (step) =>
  ["connect_chat", "connect_background", "wait_for_test"].includes(step);

/**
 * Whether Claude can guide someone through a step. The rest are one button on the setup page.
 * @param {StepGuide} guide
 * @returns {guide is GuidedStep}
 */
export const isGuided = (guide) => guide.claude !== undefined && guide.byHand !== undefined;
