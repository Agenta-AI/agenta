// The Builder page tour on /product/agent-builder: four scripted Builder chats about one
// agent (Order Intake Agent). Each step is a chat in the middle and an open item on the
// right. The parts are the app's own: the chat thread (.msgs, .u, .who, Worked), the change
// card (.cc, CardFoot), the composer, the open-items pane (.hx-bpane) and the agent
// configuration (Acc, Irow). The question card follows ElicitationDock (agenta-chat).
import { useState } from "react";
import {
  CaretRight,
  Check,
  Cpu,
  Compass,
  FileText,
  GearSix,
  HardDrives,
  Lightning,
  Plus,
  Question,
  Robot,
  Wrench,
  X,
} from "./ph.jsx";
import { BotIcon, BuilderIcon } from "./icons.jsx";
import { Acc, CardFoot, Irow } from "./Panes.jsx";
import { Composer } from "./Session.jsx";
import { AppLogo, Bullet, Ib, cx } from "./Common.jsx";

export const ORDER_AGENT = "Order Intake Agent";

/** The chats in the Builder sidebar for each step. */
export const TOUR_RAIL = {
  scope: {
    today: [{ title: "Order intake agent", status: "live" }],
    earlier: [
      "Supplier invoice matcher",
      "Weekly client reports",
      "Support triage rules",
    ],
  },
  maintain: {
    today: [{ title: "Weekly health & cost check", status: "error" }],
    earlier: [
      "Order intake agent",
      "Supplier invoice matcher",
      "Weekly client reports",
    ],
  },
};
TOUR_RAIL.configure = TOUR_RAIL.scope;
TOUR_RAIL.test = TOUR_RAIL.scope;

const TITLES = {
  scope: "Order intake agent",
  configure: "Order intake agent",
  test: "Order intake agent",
  maintain: "Weekly health & cost check",
};

const PLACEHOLDERS = {
  scope: "Answer above, or add a note...",
  configure: "Ask for a change, a test or an explanation...",
  test: "Yes, turn on the inbox trigger...",
  maintain: "Reconnect Gmail or ask another check...",
};

/** "Worked for …" as a closed activity line (Session.jsx Worked, closed). */
const Worked = ({ label }) => (
  <div className="act">
    <button type="button" className="sum">
      {label}
      <CaretRight size={10} weight="bold" className="car" />
    </button>
  </div>
);

const Who = () => (
  <div className="who">
    <BuilderIcon size={12} />
    Builder
  </div>
);

/* ---------------------------------------------------------------- step 1 */

const QUESTIONS = [
  {
    q: "Should draft orders wait for approval before saving to Odoo?",
    options: [
      ["Yes, ask in #orders first", "Recommended"],
      ["Save directly if all SKUs match", null],
    ],
  },
  {
    q: "What if a PDF price differs from your price list?",
    options: [
      ["Flag the line and hold for ops", null],
      ["Use the catalog price", null],
    ],
  },
];

/** The Builder's questions (ElicitationDock: eyebrow, one block per question, actions). */
function AskCard() {
  const [picked, setPicked] = useState([0, 0]);
  return (
    <div className="hx-ask" role="group" aria-label="Before I build">
      <div className="hx-ask-h">
        <Question size={14} weight="fill" />
        <span className="b5 sm grow">Before I build</span>
        <span className="xs t3">2 questions</span>
      </div>
      {QUESTIONS.map((x, qi) => (
        <div className="hx-ask-q" key={x.q}>
          <span className="sm b5">
            {qi + 1}. {x.q}
          </span>
          <div className="hx-ask-opts" role="radiogroup" aria-label={x.q}>
            {x.options.map(([label, note], oi) => (
              <button
                type="button"
                role="radio"
                aria-checked={picked[qi] === oi}
                className={cx("radio hx-ask-opt", picked[qi] === oi && "on")}
                key={label}
                onClick={() =>
                  setPicked((p) => p.map((v, i) => (i === qi ? oi : v)))
                }
              >
                <span className="rd" />
                <span className="col" style={{ minWidth: 0 }}>
                  <span className="sm">{label}</span>
                  {note ? <span className="xs t3">{note}</span> : null}
                </span>
              </button>
            ))}
          </div>
        </div>
      ))}
      <div className="hx-ask-f">
        <span className="grow" />
        <button type="button" className="btn ghost">
          Skip
        </button>
        <button type="button" className="btn primary">
          Submit answers
        </button>
      </div>
    </div>
  );
}

function ScopeChat() {
  return (
    <>
      <div className="u">
        Build an agent that reads incoming order emails and PDFs, checks them
        against our price list, and prepares draft orders in Odoo.
      </div>
      <div className="hx-late">
        <Worked label="Worked for 9 s" />
        <div>
          <Who />
          <p>
            I checked your workspace. Your Sales inbox agent already reads the{" "}
            <b>Orders</b> inbox, and <b>2026-price-list.csv</b> is in Shared
            volumes. Two quick questions before I build:
          </p>
        </div>
        <AskCard />
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- step 2 */

function ConfigureChat() {
  const [state, setState] = useState("approved");
  const items = [
    [Cpu, "Model", "Claude Sonnet 5.5 · Claude Code"],
    [FileText, "Instructions", "AGENTS.md · 54 words"],
    [Wrench, "Integrations", "Gmail, Odoo ERP (Ask on write), Slack"],
    [Compass, "Skills", "order-intake, sku-matching"],
    [Lightning, "Automation", "On new email in the Orders inbox (pending ok)"],
  ];
  return (
    <>
      <div className="u">
        Submitted: Ask in #orders first · Flag price mismatches for ops review
      </div>
      <div className="hx-late">
        <Worked label="Worked for 38 s" />
        <div>
          <Who />
          <p>
            I configured <b>{ORDER_AGENT}</b> using your shared price list, Odoo
            write approvals, and Slack routing. Inspect the configuration on the
            right.
          </p>
        </div>
        <div className="cc">
          <div className="cch">
            <span className="cck">
              <BotIcon size={14} />
            </span>
            <div className="col grow" style={{ minWidth: 0 }}>
              <span className="b6 sm">Create an agent</span>
              <span className="xs t2 cut">{ORDER_AGENT}</span>
            </div>
          </div>
          {items.map(([Icon, k, v]) => (
            <div className="cci ccr" key={k}>
              <span className="k add">
                <Plus size={12} weight="bold" />
              </span>
              <Icon size={14} className="t2" />
              <span className="b5 sm">{k}</span>
              <span className="xs t2 cut grow">{v}</span>
            </div>
          ))}
          <CardFoot
            state={state}
            saves="v1"
            savedLine={`Created ${ORDER_AGENT}`}
            onApprove={() => setState("approved")}
            onDeny={() => setState("denied")}
            onReset={() => setState("pending")}
          />
        </div>
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- step 3 */

const TESTS = [
  ["PO #4821 · Northwind Supply (12 lines)", true],
  ["Rush order with unknown SKU", false],
  ["Revised PDF duplicate check", false],
];

function TestChat() {
  return (
    <>
      <div className="hx-late">
        <Worked label="Worked for 1 min 42 s" />
        <div>
          <Who />
          <p>
            I ran 3 test sessions using real purchase order edge cases before
            turning anything on:
          </p>
        </div>
        <div className="hx-tests">
          {TESTS.map(([title, on]) => (
            <div className={cx("hx-test", on && "on")} key={title}>
              <span className="k add">
                <Check size={12} weight="bold" />
              </span>
              <div className="col grow" style={{ minWidth: 0 }}>
                <span className="b5 sm">Test session completed</span>
                <span className="xs t2 cut">
                  {title} · {ORDER_AGENT}
                </span>
              </div>
              <button type="button" className={cx("btn", on ? "on" : "ghost")}>
                {on ? "Viewing" : "View"}
              </button>
            </div>
          ))}
        </div>
        <p>
          All 3 passed. Northwind PO matched 12/12 SKUs (€14,280); the unknown
          SKU was held for ops. Ready to turn on the inbox trigger?
        </p>
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- step 4 */

function MaintainChat() {
  const [state, setState] = useState("pending");
  return (
    <>
      <div className="u">
        Check for problems in the last 7 days and see if Order Intake can run on
        a cheaper model.
      </div>
      <div className="hx-late">
        <Worked label="Worked for 16 s" />
        <div>
          <Who />
          <p>
            <b>1 issue found:</b> Tuesday&apos;s 09:14 run failed because the
            Gmail token expired. Reconnect Gmail and I will re-run PO #4902.
          </p>
          <p>
            <b>Model optimization:</b> I replayed 3 recent orders on Claude
            Sonnet 5.5. All 3 matched Opus 5.5 at 78% lower cost.
          </p>
        </div>
        <div className="cc">
          <div className="cch">
            <span className="cck">
              <GearSix size={14} />
            </span>
            <div className="col grow" style={{ minWidth: 0 }}>
              <span className="b6 sm">Switch model</span>
              <span className="xs t2 cut">{ORDER_AGENT} · v4 → v5</span>
            </div>
          </div>
          <div className="ccd">
            <div className="del">
              <span className="g">−</span>
              <span>model: claude-opus-5-5 ($0.18 / run)</span>
            </div>
            <div className="add">
              <span className="g">+</span>
              <span>model: claude-sonnet-5-5 ($0.04 / run)</span>
            </div>
          </div>
          <CardFoot
            state={state}
            saves="v5 · reversible"
            savedLine="Model switched to Claude Sonnet 5.5"
            onApprove={() => setState("approved")}
            onDeny={() => setState("denied")}
            onReset={() => setState("pending")}
          />
        </div>
      </div>
    </>
  );
}

const CHATS = {
  scope: ScopeChat,
  configure: ConfigureChat,
  test: TestChat,
  maintain: MaintainChat,
};

/** The middle column: the chat title, the thread and the composer. */
export function TourChat({ step }) {
  const Chat = CHATS[step];
  return (
    <section
      className="col grow"
      style={{ minWidth: 0 }}
      aria-label={TITLES[step]}
    >
      <header className="hx-aph">
        <h1 className="grow">{TITLES[step]}</h1>
        <span className="xs t3">Builder</span>
      </header>
      <div className="msgs hx-tmsgs">
        <Chat />
      </div>
      <Composer
        placeholder={PLACEHOLDERS[step]}
        style={{ margin: "0 20px 16px" }}
      />
    </section>
  );
}

/* ---------------------------------------------------------------- pane */

const ITEMS = {
  scope: [
    [HardDrives, "Shared volumes", true],
    [Robot, "Sales inbox", false],
  ],
  configure: [[Robot, ORDER_AGENT, true]],
  test: [
    [Robot, ORDER_AGENT, false],
    [Robot, "Test: PO #4821", true],
  ],
  maintain: [[Robot, ORDER_AGENT, true]],
};

const SUBTABS = {
  scope: [["Files", 3], ["Connected apps"]],
  configure: [
    ["Agent"],
    ["Automations"],
    ["Channels"],
    ["Access"],
    ["Drives"],
    ["Sessions", 0],
  ],
  test: [["Agent"], ["Automations"], ["Channels"], ["Sessions", 3]],
  maintain: [["Agent"], ["Automations"], ["Channels"], ["Sessions", 14]],
};
const ACTIVE_SUBTAB = {
  scope: "Files",
  configure: "Agent",
  test: "Sessions",
  maintain: "Sessions",
};

function ScopePane() {
  return (
    <div className="hx-tpane">
      <div className="hx-note">
        <div className="hx-note-h">
          <span className="b5 sm">Found in your workspace</span>
          <span className="chip ok">Reused automatically</span>
        </div>
        <p className="xs t2">
          Builder read your existing project before asking questions, so you do
          not have to re-upload files or re-explain your setup.
        </p>
      </div>
      <div className="hx-flist">
        <div className="hx-frow">
          <span className="hx-mini success">CSV</span>
          <span className="cut grow">2026-price-list.csv</span>
          <span className="xs t3">Shared volumes · 412 SKUs</span>
        </div>
        <div className="hx-frow">
          <span className="hx-mini info">MD</span>
          <span className="cut grow">approval-matrix.md</span>
          <span className="xs t3">Shared volumes · Finance</span>
        </div>
        <div className="hx-frow">
          <span className="hx-logos">
            <AppLogo slug="gmail" name="Gmail" size={16} />
            <AppLogo slug="odoo" name="Odoo ERP" size={16} />
            <AppLogo slug="slack" name="Slack" size={16} />
          </span>
          <span className="cut grow">Gmail · Odoo ERP · Slack</span>
          <span className="xs t3">Already connected</span>
        </div>
      </div>
    </div>
  );
}

function ConfigurePane() {
  const [open, setOpen] = useState({
    instructions: true,
    integrations: true,
    skills: true,
    drives: true,
  });
  const t = (k) => setOpen((o) => ({ ...o, [k]: !o[k] }));
  const ico = (I) => <I size={14} className="t2" />;
  return (
    <div className="cfgin2">
      <Acc
        icon={ico(Cpu)}
        title="Model"
        sum="Claude Sonnet 5.5 · Claude Code"
        open={open.model}
        onToggle={() => t("model")}
      />
      <Acc
        icon={ico(FileText)}
        title="Instructions"
        sum="AGENTS.md · v1"
        open={open.instructions}
        onToggle={() => t("instructions")}
      >
        <div className="filecard" role="button" tabIndex={0}>
          <span className="av" style={{ background: "#1f7a5a" }}>
            <FileText size={14} />
          </span>
          <div className="grow">
            <div className="row g8">
              <span className="mono13">AGENTS.md</span>
              <span className="xs t3">54 words</span>
            </div>
            <div className="xs t2 clamp2">
              Read emailed PO PDFs, match every line against
              2026-price-list.csv, flag unknown SKUs or price mismatches, and
              ask in #orders before you create a draft sales order in Odoo.
            </div>
          </div>
          <span className="caret r" />
        </div>
      </Acc>
      <Acc
        icon={ico(Wrench)}
        title="Integrations"
        sum="Ask on write"
        add
        open={open.integrations}
        onToggle={() => t("integrations")}
      >
        <Irow
          icon={<AppLogo slug="gmail" name="Gmail" />}
          name="Gmail"
          sub="Allow read"
        />
        <Irow
          icon={<AppLogo slug="odoo" name="Odoo ERP" />}
          name="Odoo ERP"
          sub="Ask write"
        />
        <Irow
          icon={<AppLogo slug="slack" name="Slack" />}
          name="Slack"
          sub="#orders"
        />
      </Acc>
      <Acc
        icon={ico(Compass)}
        title="Skills"
        sum="2 skills"
        add
        open={open.skills}
        onToggle={() => t("skills")}
      >
        <Irow icon={<Compass size={16} />} name="order-intake" />
        <Irow icon={<Compass size={16} />} name="sku-matching" />
      </Acc>
      <Acc
        icon={ico(HardDrives)}
        title="Drives"
        sum="1 drive"
        open={open.drives}
        onToggle={() => t("drives")}
      >
        <Irow
          icon={<HardDrives size={16} />}
          name="Shared volumes / Price list"
        />
      </Acc>
    </div>
  );
}

function TestPane() {
  return (
    <div className="hx-tpane">
      <div className="hx-note-h">
        <span className="b5 sm">PO #4821 · Northwind Supply</span>
        <span className="chip ok">Passed · v1</span>
      </div>
      <div className="ub">
        Fwd: Purchase Order #4821 (attached: PO-4821.pdf)
      </div>
      <div className="act">
        <div className="steps" style={{ animation: "none" }}>
          {[
            "Parsed 12 line items from PO-4821.pdf",
            "Verified prices against 2026-price-list.csv (0 mismatches)",
            "Checked Odoo for duplicate PO #4821 (none found)",
          ].map((x) => (
            <div className="step" key={x}>
              <span className="node">
                <Check size={13} />
              </span>
              <span className="cut">{x}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="cc">
        <div className="cch">
          <div className="col grow" style={{ minWidth: 0 }}>
            <span className="b6 sm">Waiting for approval in #orders</span>
          </div>
          <span className="chip warn">Asks first</span>
        </div>
        <p className="hx-cc-body sm">
          Create draft sales order <b>SO-4821</b> for Northwind Supply (12
          items, total €14,280, net 30).
        </p>
        <div className="ccf">
          <span className="grow" />
          <button type="button" className="btn ghost">
            Deny
          </button>
          <button type="button" className="btn">
            Edit
          </button>
          <button type="button" className="btn primary">
            Approve
          </button>
        </div>
      </div>
    </div>
  );
}

const RUNS = [
  ["error", "PO #4902 · Gmail token expired", "Tue 09:14"],
  ["idle", "PO #4899 · Draft SO-4899 approved", "Mon 16:40"],
  ["waiting", "PO #4891 · Held (SKU mismatch)", "Mon 11:05"],
];

function MaintainPane() {
  return (
    <div className="hx-tpane">
      <div className="hx-cmp">
        <div className="hx-cmpc">
          <span className="xs t2">Current · Opus 5.5</span>
          <span className="hx-cost">
            $0.18<span className="xs t3"> / run</span>
          </span>
          <span className="xs t2">3 of 3 orders matched</span>
        </div>
        <div className="hx-cmpc on">
          <span className="xs t2">Candidate · Sonnet 5.5</span>
          <span className="hx-cost">
            $0.04<span className="xs hx-good"> 78% less</span>
          </span>
          <span className="xs t2">3 of 3 matched · 3x faster</span>
        </div>
      </div>
      <div className="shead">Recent runs · Last 7 days</div>
      <div className="hx-flist">
        {RUNS.map(([status, title, when]) => (
          <div
            className={cx("hx-frow", status === "error" && "err")}
            key={title}
          >
            <Bullet status={status} />
            <span className="cut grow">{title}</span>
            <span className="xs t3">{when}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

const PANES = {
  scope: ScopePane,
  configure: ConfigurePane,
  test: TestPane,
  maintain: MaintainPane,
};

/** The open-items pane on the right (BuilderPage.jsx BuilderAgentPane, with the tour's items). */
export function TourPane({ step }) {
  const Body = PANES[step];
  return (
    <section className="hx-bpane" aria-label="Open items">
      <div className="hx-bpane-h">
        {ITEMS[step].map(([Icon, label, on]) => (
          <div
            className={cx("hx-btab", on && "on")}
            role="button"
            tabIndex={0}
            key={label}
          >
            <Icon size={14} />
            <span className="cut grow">{label}</span>
            {on ? (
              <span className="hx-btab-x" aria-hidden="true">
                <X size={12} />
              </span>
            ) : null}
          </div>
        ))}
        <Ib label="Open an item">
          <Plus size={16} />
        </Ib>
        <span className="grow" />
      </div>
      <div className="hx-bpane-tabs" role="tablist">
        {SUBTABS[step].map(([label, count]) => (
          <button
            type="button"
            role="tab"
            key={label}
            aria-selected={label === ACTIVE_SUBTAB[step]}
            className={cx(label === ACTIVE_SUBTAB[step] && "on")}
          >
            {label}
            {count !== undefined ? (
              <span className="hx-tabcount">{count}</span>
            ) : null}
          </button>
        ))}
      </div>
      <div className="hx-scroll">
        <Body />
      </div>
    </section>
  );
}
