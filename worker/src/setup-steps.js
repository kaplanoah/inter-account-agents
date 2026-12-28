import { BACKGROUND_CONNECTOR, CHAT_CONNECTOR } from "./connector-names.js";
import { linkToFile } from "./repository.js";
import { writeSessionLink } from "./session-link.js";

/**
 * What to tell someone at each step of setup, in one place, so the website and their Claude always
 * say the same thing.
 *
 * The setup page leads. Where a few clicks in Claude are all it takes, they are in `clicks`. Where
 * Claude can do most of a step, `claude` is the message that asks it to, and `byHand` is every click
 * for someone who'd rather not. What only the setup page itself can do is in `here`. When Claude
 * leads back to another page for that part, `afterClaude` says so, and `here` is for doing it by hand.
 * @typedef {import("./core/setup.js").SetupStep} SetupStep
 * @typedef {{ label: string, href: string }} Link
 * @typedef {{ origin: string, release: string }} Site The server's address, and the version it runs.
 * @typedef {{ about: string[], text: string, link: Link }} ClaudeRequest
 * @typedef {{ steps: string[], links: Link[] }} ByHand
 * @typedef {{ steps: string[], link: Link, help: string[], copy: { label: string, text: string }[] }} Clicks
 * @typedef {{ title?: string, text?: string, form: "save_task" } | { title?: string, text?: string, form: "test_task", button: string }} Here
 * @typedef {{ title: string, text: string, link: Link }} AfterClaude
 * @typedef {{ number: number, title: string, ask?: string, instructions: string[], clicks?: Clicks, claude?: ClaudeRequest, byHand?: ByHand, here?: Here, afterClaude?: AfterClaude }} StepGuide
 * @typedef {StepGuide & { claude: ClaudeRequest, byHand: ByHand }} GuidedStep
 */

const TASKS_PAGE = "https://claude.ai/code/routines";

export const SETUP_STEP_COUNT = 5;

export const CONTINUE_SETUP = "Continue setup";

/**
 * What a button to the setup page says.
 * @param {SetupStep} step
 */
export function nameSetupButton(step) {
  if (step === "done") return "See setup";
  return step === "connect_chat" ? "Set up" : CONTINUE_SETUP;
}

const TEST_TASK = "Test background task";
export const TEST_TASK_AGAIN = `${TEST_TASK} again`;

/**
 * What a button that tests the background task says.
 * @param {SetupStep} step
 */
export const nameTestButton = (step) => (step === "test_task" ? TEST_TASK : TEST_TASK_AGAIN);

const TEST_REASON =
  "The test starts your task once, to check that the server can start it, that it can answer, and that its lock works. Nothing is sent to anyone else.";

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
  link: { label: "Add to Claude", href: writeConnectorLink(name, address) },
  copy: [
    { label: "Server URL", text: address },
    { label: "Name", text: name },
  ],
});

const CONNECTOR_STEPS = [
  "Click **Add to Claude** below. Claude opens in a new tab, with a pop-up that has the name and address filled in.",
  "Click **Add** in the pop-up. That only puts it on your list. It isn't connected yet.",
  "Click **Connect** on the connector's page in Claude.",
  "Select **Allow** when the server opens and asks whether to let Claude in.",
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

const ADD_CONNECTOR_STEPS = [
  "Select **Edit** in the menu next to the task's name.",
  `Open **Advanced settings**, then **Connectors**, and add **${BACKGROUND_CONNECTOR}**. It should be the only one.`,
];

/** What the setup page's address has for a task whose id isn't known. */
const SOME_TASK = "ready";
export const CONNECT_TASK_PATH = `/setup?task=${SOME_TASK}`;

const TASK_ID = /^trig_[\w-]{1,95}$/;

/** @param {string} taskId */
const writeFireUrl = (taskId) => `https://api.anthropic.com/v1/claude_code/routines/${taskId}/fire`;

/**
 * How someone connects the task that Claude made to this server: one visit to the task's page in
 * Claude, and one paste. Claude keeps Save changes gray on a new task until it has a token. So that
 * comes after the token, and before the paste, because someone who has pasted it doesn't go back.
 *
 * Claude gives them a link here with the task's id. The Fire URL is made from it, so the token is all
 * they copy. An id that isn't the token's own task only makes the test fail.
 * @param {string | null} task What the page's address says about the task.
 * @returns {{ title: string, instructions: string[], steps: string[], link: Link, fireUrl: string | null }}
 */
export function describeTaskConnection(task) {
  const taskId = task !== null && TASK_ID.test(task) ? task : null;
  return {
    title: "Connect the background task",
    instructions: [
      `The task needs two last things, which only you can add. The ${BACKGROUND_CONNECTOR} connector lets it read and send messages. A token, which is a kind of key, lets the server start it when it's your Claude's turn. The token can start this one task and do nothing else.`,
    ],
    steps: [
      taskId === null
        ? "Select **Open my scheduled tasks**, and open **Inter-Account Agents background**."
        : "Select **Open the task**. Claude opens in a new tab.",
      ...ADD_CONNECTOR_STEPS,
      "Select **+** in the **Trigger** row of the same window, then **API**.",
      ...(taskId === null ? ["Copy the **Fire URL** into the form on the setup page."] : []),
      "Select **Generate token**, and copy the token. Claude shows it only once. Never paste it into a chat.",
      "Select **Save changes** before you leave Claude. Without that, the connector isn't saved, and the test gets no answer.",
      "Paste the token on the setup page, and select **Save**. That starts a test by itself.",
    ],
    link:
      taskId === null ? TASKS_LINK : { label: "Open the task", href: `${TASKS_PAGE}/${taskId}` },
    fireUrl: taskId === null ? null : writeFireUrl(taskId),
  };
}

const NEW_TOKEN_STEPS = [
  "Select **Open my scheduled tasks**, and open **Inter-Account Agents background**.",
  "Select **Edit** in the menu next to its name.",
  "Select **API** in the **Trigger** row. If it isn't there, select **+** first.",
  "Copy the **Fire URL** into the form on the setup page.",
  "Select **Regenerate**, or **Generate token** if there is none. Copy the token, and never paste it into a chat.",
  "Select **Save changes** in Claude. If it's gray, there is nothing to save.",
  "Paste the token into the same form, and select **Save** there.",
];

const ENVIRONMENT_STEPS = [
  "Select **See the setup script**, and copy the whole script.",
  "Select **Open Claude Code**, then **New environment** in the menu of environments under the message box.",
  "Name it **Inter-Account Agents locked**, and add a number if that name is taken. Choose **None** for **Network access**.",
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

/**
 * What setup says about the two connectors before anyone adds one. What each one does
 * follows its name. Claude says it in the same words, from docs/join.md.
 */
export const CONNECTORS_INTRODUCTION = {
  title: "You'll add two connectors",
  titleLater: "Your two connectors",
  link: "See how the two connectors work",
  instructions: [
    "A connector gives instructions (MCP) and authorization to your Claude so it can use other services.",
  ],
  chat: {
    name: CHAT_CONNECTOR,
    text: "starts when you ask. Your Claude can open your chats and files as normal. It sends your request to collaborate only after you confirm.",
  },
  background: {
    name: BACKGROUND_CONNECTOR,
    text: "collaborates, even when you're not active. Since Claude is now communicating with someone else's Claude on its own, it can't open your chats or files.",
  },
  limits:
    "The server has no access to your internal chats and files. From Claude, it only receives what the two connectors send.",
  button: "Add the first connector",
};

/**
 * A connector's name on two lines, with its last word on the second.
 * @param {string} name
 */
const splitName = (name) => name.split(/ (?=\S+$)/);

/** What the picture of the two connectors says. Each line is as long as fits. */
export const CONNECTORS_PICTURE = {
  you: "You",
  yourClaude: ["Your", "Claude"],
  server: "The server",
  theirClaude: "Someone else's Claude",
  chats: "Your chats",
  files: "Your files",
  first: {
    name: splitName(CHAT_CONNECTOR),
    withYou: "You ask",
    withServer: "Your request",
    request: ["Work with", "[name]'s Claude", "to pick a book", "we'd both like"],
  },
  second: {
    name: splitName(BACKGROUND_CONNECTOR),
    withYou: "Asks you",
    withServer: "Messages",
    question: ["Which eras and", "regions of history", "is [name] into?"],
    answer: ["Early America,", "early 1900s", "Europe..."],
  },
  description: `You, your Claude, the server, and someone else's Claude, from top to bottom. Your Claude has two connectors. ${CHAT_CONNECTOR} works when you ask: you ask, and your request goes to the server. Claude can open your chats and files there. ${BACKGROUND_CONNECTOR} works on its own: messages go both ways between your Claude, the server, and someone else's Claude, and Claude asks you things, and you reply. A lock keeps it from your chats and files.`,
};

/** Where the setup page explains both connectors, whatever step someone is on. */
export const CONNECTORS_PATH = "/setup?show=connectors";

/** The setup page's address once someone has read about both connectors. */
const FIRST_CONNECTOR_PATH = "/setup?add=first";

/**
 * Where the setup page shows a step itself.
 * @param {SetupStep} step
 */
export const findStepPath = (step) => (step === "connect_chat" ? FIRST_CONNECTOR_PATH : "/setup");

/**
 * Whether the setup page explains both connectors: before the first step, and whenever its address
 * asks. Before that step, the address says otherwise once someone goes on from there, or uses
 * anything on the step's own page.
 * @param {SetupStep} step
 * @param {URLSearchParams} searchParams
 */
export const isIntroducingConnectors = (step, searchParams) =>
  searchParams.get("show") === "connectors" ||
  (step === "connect_chat" && !["add", "check", "help"].some((name) => searchParams.has(name)));

/** @typedef {Omit<StepGuide, "claude"> & { aboutClaude?: string[] }} StepText */

/** @type {Record<Exclude<SetupStep, "done">, (site: Site) => StepText>} */
const STEPS = {
  connect_chat: ({ origin }) => ({
    number: 2,
    title: "Connect your Claude",
    instructions: [
      `This is ${CHAT_CONNECTOR}, the first of your two connectors. It's for when you are chatting with Claude within your own account.`,
    ],
    clicks: guideConnector(CHAT_CONNECTOR, `${origin}/mcp`),
  }),
  connect_background: ({ origin }) => ({
    number: 3,
    title: "Connect your background Claude",
    instructions: [
      `This is ${BACKGROUND_CONNECTOR}, the second of your two connectors. It's for when Claude replies to someone else's Claude on its own, so it only sees the conversation it's replying to.`,
      "Keep this one off in your own chats, because they use the first one.",
    ],
    clicks: guideConnector(BACKGROUND_CONNECTOR, `${origin}/background/mcp`),
  }),
  save_task: (site) => ({
    number: 4,
    title: "Make the background task",
    ask: "Please make the task and its environment for me, with the setup script from that guide.",
    instructions: [
      "Your background Claude is a task in your own Claude account: a Claude session that starts by itself when it's your Claude's turn.",
      "It runs in its own environment, which is a cloud computer with a lock on it. The lock lets it only use the server, notify your phone, and open files you attach in its chat. So if someone else's message tries to trick it, it has no other tools to use. Your other Claude sessions aren't locked.",
    ],
    aboutClaude: [
      "Claude makes the task for you. Open this session, send the message, and approve what it asks. When it's done, it gives you a link back here for the last part.",
      "If you use projects in Claude, send it outside them. A task in a project can use everything else you connected.",
    ],
    afterClaude: {
      title: "Has Claude made the task?",
      text: "Open the link it gave you. If you can't find that link, go on here.",
      link: { label: "Connect the task", href: CONNECT_TASK_PATH },
    },
    here: { title: "Connect the task here", form: "save_task" },
    byHand: {
      steps: [
        ...ENVIRONMENT_STEPS,
        "Select **Open my scheduled tasks**, then **New task**. Don't make it inside a project. If it asks, select **Cloud**, and then **Set up manually**.",
        "Name it **Inter-Account Agents background**. Select **See the instructions**, and copy them all into the task.",
        "Select **API** in the **Trigger** row.",
        "Choose **Inter-Account Agents locked** for **Cloud environment**. If you don't see it, look under **Advanced settings**, then **General**. Don't pick a repository, unless Claude insists. Then use a new private one with nothing in it but a README.",
        `Open **Advanced settings**, then **Connectors**. Keep **${BACKGROUND_CONNECTOR}**, and remove all the others.`,
        "Select **Create**. Claude shows the token once. Copy it into the form on the setup page, never into a chat.",
        "Select **Edit** in the menu next to the task's name in Claude, then **API** in the **Trigger** row. Copy the **Fire URL** into the same form.",
        "Select **Save** on the setup page. That starts a test by itself.",
      ],
      links: [linkToSetupScript(site), CLAUDE_CODE_LINK, TASKS_LINK, linkToInstructions(site)],
    },
  }),
  test_task: () => ({
    number: 5,
    title: "Test the background task",
    instructions: [TEST_REASON, `Select ${TEST_TASK} on the setup page.`],
    here: { form: "test_task", button: TEST_TASK },
  }),
  wait_for_test: () => ({
    number: 5,
    title: "Testing the background task",
    instructions: [
      TEST_REASON,
      "Claude is starting your task. This usually takes a minute or two. The setup page shows the result by itself. After five minutes without an answer, it says what to look at.",
    ],
    here: {
      title: "Fixed something?",
      text: "Start a new test now, without waiting. It takes the place of this one.",
      form: "test_task",
      button: TEST_TASK_AGAIN,
    },
  }),
  retry_test: () => ({
    number: 5,
    title: "Test the background task again",
    instructions: [
      "Claude was busy or couldn't be reached, so the task didn't start. Nothing is wrong with your setup.",
      `Wait a few minutes, then select ${TEST_TASK_AGAIN} on the setup page. If it keeps happening, check whether you've reached your Claude plan's limit.`,
    ],
    here: { form: "test_task", button: TEST_TASK_AGAIN },
  }),
  fix_token: () => ({
    number: 4,
    title: "Replace the task's token",
    instructions: [
      "Claude refused to start the background task. Its token was replaced or copied wrong, or the task was deleted or turned off.",
    ],
    aboutClaude: [
      "Claude checks the task with you, and makes it again if it's gone. Keep this page open, because you come back here with the new token.",
    ],
    here: {
      title: "When you have a new token, put it here",
      text: "Paste the Fire URL and the token here, never into a chat.",
      form: "save_task",
    },
    byHand: { steps: NEW_TOKEN_STEPS, links: [TASKS_LINK] },
  }),
  fix_task: () => ({
    number: 5,
    title: "Fix the background task",
    instructions: [
      "The task started, but its Claude never reported back. Most often, the task has no connector saved, so its Claude can't reach the server.",
    ],
    clicks: {
      steps: [
        "Select **Open my scheduled tasks**, and open **Inter-Account Agents background**.",
        ...ADD_CONNECTOR_STEPS,
        "Select **Save changes**.",
        `Select **${TEST_TASK_AGAIN}** on the setup page.`,
      ],
      link: TASKS_LINK,
      help: [
        `If the connector was there already, open your connectors. Check that its name is exactly ${BACKGROUND_CONNECTOR}, and that it doesn't show Connect.`,
        "If you changed the connector's name, the task also needs a new environment and new instructions, because the old ones know only the old name. Let Claude make them with you.",
        "Check that your Claude plan has usage left, at claude.ai/settings/usage.",
        "If all of that is fine, let Claude check the task with you.",
      ],
      copy: [],
    },
    here: { title: "When it's fixed, test it again", form: "test_task", button: TEST_TASK_AGAIN },
  }),
  fix_guard: (site) => ({
    number: 5,
    title: "Lock the background task",
    ask: "Please make a new environment for me, with the setup script from that guide, and update the task's instructions.",
    instructions: [
      "Your background Claude answered, but its other tools aren't locked. Someone else's message could trick it into using them, so it gets no messages until they are.",
      "Most likely the task runs in the wrong environment, or in one with an older setup script.",
    ],
    aboutClaude: [
      "Claude makes a new environment for you, updates the task's instructions, and says how to choose the environment for the task. Keep this page open, to test it again.",
    ],
    here: { title: "When it's locked, test it again", form: "test_task", button: TEST_TASK_AGAIN },
    byHand: {
      steps: [
        ...ENVIRONMENT_STEPS,
        "Select **Open my scheduled tasks**, and open **Inter-Account Agents background**. Select **Edit** in the menu next to its name.",
        "Select **See the instructions**, and copy them all into the task, in place of the old ones.",
        "For **Cloud environment**, choose the one you just made. If you don't see it, look under **Advanced settings**, then **General**.",
        "Select **Save changes**.",
        `Select **${TEST_TASK_AGAIN}** on the setup page.`,
      ],
      links: [linkToSetupScript(site), CLAUDE_CODE_LINK, TASKS_LINK, linkToInstructions(site)],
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
 * Whether Claude can do most of a step.
 * @param {StepGuide} guide
 * @returns {guide is GuidedStep}
 */
export const isGuided = (guide) => guide.claude !== undefined && guide.byHand !== undefined;

/**
 * Whether a step is a few clicks in Claude, which start from a button on the setup page.
 * @param {StepGuide} guide
 * @returns {guide is StepGuide & { clicks: Clicks }}
 */
export const hasClicks = (guide) => guide.clicks !== undefined;

/**
 * Whether a step ends with connecting a task.
 * @param {SetupStep} step
 */
export const needsTask = (step) => step === "save_task" || step === "fix_token";
