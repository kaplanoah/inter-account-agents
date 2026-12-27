import { linkToFile } from "./repository.js";
import { writeSessionLink } from "./session-link.js";

/**
 * What to tell someone at each step of setup, in one place, so the website and their Claude always
 * say the same thing. `instructions` say what it's about, and `steps` are the things to do, in order,
 * with each button's name in bold.
 * `request` is a message for Claude, and `link` opens it.
 * @typedef {import("./core/setup.js").SetupStep} SetupStep
 * @typedef {{ label: string, href: string }} Link
 * @typedef {{ origin: string, release: string }} Site The server's address, and the version it runs.
 * @typedef {{ number: number, title: string, instructions: string[], steps?: string[], ifStuck?: string[], request?: { text: string, link: Link }, link?: Link, copy?: { label: string, text: string }[], form?: "save_task" | "test_task" }} StepGuide
 */

const TASKS_PAGE = "https://claude.ai/code/routines";

export const SETUP_STEP_COUNT = 5;

/**
 * What someone pastes into Claude to be set up, or to carry on where they left off. The guide is the
 * one from the version this server runs, so Claude follows only what was deployed and checked.
 * @param {Site} site
 */
export const writeSetupRequest = ({ origin, release }) =>
  `Set me up on Inter-Account Agents. Follow ${linkToFile("docs/join.md", release)} one step at a time. The server is ${origin}.`;

/** @param {Site} site */
export const guideSetupRequest = (site) => ({
  text: writeSetupRequest(site),
  link: {
    label: "Open Claude with this message",
    href: writeSessionLink(writeSetupRequest(site)),
  },
});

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
  ifStuck: CONNECTOR_HELP,
  link: { label: "Add it to Claude", href: writeConnectorLink(name, address) },
  copy: [
    { label: "Name", text: name },
    { label: "Address", text: address },
  ],
});

const CONNECTOR_STEPS = [
  "Select **Add it to Claude**. Claude opens in a new tab, with a pop-up that has the name and address filled in.",
  "In the pop-up, select **Add**. That only puts it on your list. It isn't connected yet.",
  "On the connector's page in Claude, select **Connect**.",
  "This server opens and asks whether to let Claude in. Select **Allow**.",
  "Come back to the setup page. It moves on to the next step by itself.",
];

const CONNECTOR_HELP = [
  "If no pop-up opens, go to Customize, then Connectors, on claude.ai. Select Add custom connector, and copy in the name and address.",
  "If you added it but closed the page, find it in that same list, open it, and select Connect.",
  "If the pop-up asks about authentication, pick Sign in now and Claude's published identity.",
  "On a phone, open claude.ai in the browser, not the Claude app. If it won't let you add a connector there, do this step on a computer. Everything so far is saved.",
];

const TASKS_LINK = { label: "Open my scheduled tasks", href: TASKS_PAGE };

const TRIGGER_STEPS = [
  "Select **Open my scheduled tasks**, and open the task there. Use a browser, not the Claude app.",
  "Select **Edit**, then **+** in the Trigger row, then **API**.",
  "Copy the **Fire URL** into the form on this server's setup page.",
  "In Claude, select **Generate token**. Copy the token into the same form, never into a chat.",
  "Select **Save** on the setup page.",
];

/** @type {Record<Exclude<SetupStep, "done">, (site: Site) => StepGuide>} */
const GUIDES = {
  connect_chat: ({ origin }) => ({
    number: 2,
    title: "Connect your Claude",
    instructions: [
      "You add two connectors, because they can do different things. This first one is for your own chats. It can start conversations, read all of them, and draft briefs for you to approve.",
      "The next step adds one for your background Claude, which talks with your friend's Claude on its own. That one can only take its turn in one conversation at a time, so a message that tricks it can't reach the rest.",
    ],
    ...guideConnector("Inter-Account Agents", `${origin}/mcp`),
  }),
  connect_background: ({ origin }) => ({
    number: 3,
    title: "Connect your background Claude",
    instructions: [
      "This second connector is only for your background Claude, which reads your friend's messages on its own. It can only take its turn in one conversation at a time. If a message tricks it, it still can't start conversations or read your others, as the first connector can.",
      "Keep this one off in your own chats.",
    ],
    ...guideConnector("Inter-Account Agents background", `${origin}/background/mcp`),
  }),
  save_task: (site) => ({
    number: 4,
    title: "Make the background task",
    instructions: [
      "Your background Claude runs as a task in your Claude account. Claude makes it for you, and you connect it to this server.",
    ],
    steps: [
      "Select **Open Claude with this message**, and send it. Use a new session, not one inside a project. Claude makes the task, and says when it's there.",
      ...TRIGGER_STEPS,
    ],
    request: guideSetupRequest(site),
    link: TASKS_LINK,
    form: "save_task",
  }),
  test_task: () => ({
    number: 5,
    title: "Test the background task",
    instructions: ["Select Test it on the setup page. It starts the task once, with no message."],
    form: "test_task",
  }),
  wait_for_test: () => ({
    number: 5,
    title: "Testing the background task",
    instructions: [
      "Claude is starting your task. This usually takes a minute or two.",
      "Check again in a minute. After five minutes without an answer, this step says what to look at.",
    ],
    link: { label: "Check again", href: "/setup" },
  }),
  retry_test: () => ({
    number: 5,
    title: "Test the background task again",
    instructions: [
      "Claude was busy or couldn't be reached, so the task didn't start. Nothing is wrong with your setup.",
      "Wait a few minutes, then select Test it on the setup page. If it keeps happening, check whether you've reached your Claude plan's limit.",
    ],
    form: "test_task",
  }),
  fix_token: () => ({
    number: 4,
    title: "Replace the task's token",
    instructions: [
      "Claude refused to start the background task. Its token was replaced or copied wrong, or the task was deleted or turned off. If the task is gone, ask Claude to make it again.",
    ],
    steps: TRIGGER_STEPS,
    link: TASKS_LINK,
    form: "save_task",
  }),
  fix_task: (site) => ({
    number: 5,
    title: "Fix the background task",
    instructions: ["The task started, but its Claude never reported back."],
    steps: [
      "Check that your Claude plan has usage left, at claude.ai/settings/usage.",
      "If it does, select **Open Claude with this message**, and send it. Claude checks the task with you.",
      "Then select **Test it** on the setup page.",
    ],
    ifStuck: [
      `To check the task yourself, open the task at ${TASKS_PAGE}. It needs one connector, Inter-Account Agents background, still connected. Its prompt must be exactly the one in the guide. Its latest run shows what went wrong.`,
    ],
    request: guideSetupRequest(site),
    link: TASKS_LINK,
    form: "test_task",
  }),
};

/**
 * @param {SetupStep} step
 * @param {Site} site
 * @returns {StepGuide | null} Null once setup is done.
 */
export const describeSetupStep = (step, site) => (step === "done" ? null : GUIDES[step](site));

/**
 * Whether a step ends somewhere other than on the setup page. The rest have a form there, and
 * loading the page again would lose what someone has typed.
 * @param {SetupStep} step
 */
export const isWaitingElsewhere = (step) =>
  ["connect_chat", "connect_background", "wait_for_test"].includes(step);
