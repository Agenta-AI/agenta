// Markdown twin of /book-a-call. The page is short and hand-built, so the body is
// written here; keep it in step with src/pages/book-a-call.astro.
import type { APIRoute } from "astro";
import { markdownResponse, page } from "../lib/markdown";

const body = `Bring your questions about agents, self-hosting, governance and pricing. The call
takes 30 minutes on Google Meet.

- [Pick a time](https://cal.com/agentaai/call). We confirm it by email.
- No time that works? Write to team@agenta.ai.

## What to expect

1. **You tell us where you are.** What you use today, what isn't working, and who would build and use the agents.
2. **We show you the parts that fit.** How Agenta would handle your case, in the product. That includes what it can't do today.
3. **You get answers for your team.** On self-hosting, security, governance and pricing. Then we agree on a next step, or we tell you Agenta isn't the right tool.
`;

export const GET: APIRoute = () =>
  markdownResponse(
    page({
      title: "Book a call with a founder of Agenta",
      description:
        "Book a 30 minute call with a founder of Agenta. Tell us what your team or your clients need from agents, and get answers on self-hosting, governance and pricing.",
      path: "/book-a-call",
      body,
    }),
  );
