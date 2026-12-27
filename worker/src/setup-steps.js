import { REPOSITORY } from "./repository.js";

/**
 * What to tell someone at each step of setup, in one place, so the website and their Claude always
 * say the same thing.
 * @typedef {import("./core/setup.js").SetupStep} SetupStep
 * @typedef {{ number: number, title: string, instructions: string[], ifStuck?: string[], link?: { label: string, href: string }, copy?: { label: string, text: string }[], form?: "save_task" | "test_task" }} StepGuide
 */

const JOIN_GUIDE = `${REPOSITORY}/blob/main/docs/join.md`;
const TASKS_PAGE = "https://claude.ai/code/routines";

export const SETUP_STEP_COUNT = 5;

/**
 * What someone pastes into Claude to be set up, or to carry on where they left off.
 * @param {string} origin
 */
export const writeSetupRequest = (origin) =>
  `Set me up on Inter-Account Agents. Follow ${JOIN_GUIDE} one step at a time. The server is ${origin}.`;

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
  link: { label: "Add it to Claude", href: writeConnectorLink(name, address) },
  copy: [
    { label: "Name", text: name },
    { label: "Address", text: address },
  ],
});

const CONNECTOR_INSTRUCTION =
  "Select Add it to Claude. Claude shows a form with the name and address filled in. Select Add, then Connect, then Allow.";

const CONNECTOR_HELP = [
  "If no form opens, go to Customize, then Connectors, on claude.ai. Select Add custom connector, and copy in the name and address.",
  "On a phone, open claude.ai in the browser, not the Claude app. If it won't let you add a connector there, do this step on a computer. Everything so far is saved.",
];

const TASKS_LINK = { label: "Open my scheduled tasks", href: TASKS_PAGE };

const TRIGGER_INSTRUCTIONS = [
  `Then open the task at ${TASKS_PAGE}, in a browser. Select Edit, then + in the Trigger row, then API.`,
  "Copy the Fire URL into the form on this server's setup page. Select Generate token, copy the token there too, and select Save. The token never goes into a chat.",
];

/** @type {Record<Exclude<SetupStep, "done">, (origin: string) => StepGuide>} */
const GUIDES = {
  connect_chat: (origin) => ({
    number: 2,
    title: "Connect your Claude",
    instructions: [CONNECTOR_INSTRUCTION],
    ifStuck: CONNECTOR_HELP,
    ...guideConnector("Inter-Account Agents", `${origin}/mcp`),
  }),
  connect_background: (origin) => ({
    number: 3,
    title: "Connect your background Claude",
    instructions: [
      "This is a second connector, only for the background Claude that talks with your friend's. Keep it off in your own chats.",
      CONNECTOR_INSTRUCTION,
    ],
    ifStuck: CONNECTOR_HELP,
    ...guideConnector("Inter-Account Agents background", `${origin}/background/mcp`),
  }),
  save_task: (origin) => ({
    number: 4,
    title: "Make the background task",
    instructions: [
      "Paste the message below into a new session at claude.ai/code, not inside a project. Claude makes the task for you.",
      ...TRIGGER_INSTRUCTIONS,
    ],
    copy: [{ label: "Message for Claude", text: writeSetupRequest(origin) }],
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
      ...TRIGGER_INSTRUCTIONS,
    ],
    link: TASKS_LINK,
    form: "save_task",
  }),
  fix_task: (origin) => ({
    number: 5,
    title: "Fix the background task",
    instructions: [
      "The task started, but its Claude never reported back. First check that your Claude plan has usage left, at claude.ai/settings/usage. If it does, paste the message below into a session at claude.ai/code, and Claude checks the task with you.",
      `To check it yourself, open the task at ${TASKS_PAGE}. It needs one connector, Inter-Account Agents background, still connected. Its prompt must be exactly the one in the guide. Its latest run shows what went wrong.`,
      "Then select Test it on the setup page.",
    ],
    copy: [{ label: "Message for Claude", text: writeSetupRequest(origin) }],
    link: TASKS_LINK,
    form: "test_task",
  }),
};

/**
 * @param {SetupStep} step
 * @param {string} origin
 * @returns {StepGuide | null} Null once setup is done.
 */
export const describeSetupStep = (step, origin) => (step === "done" ? null : GUIDES[step](origin));
