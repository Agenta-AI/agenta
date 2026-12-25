import assert from "node:assert/strict";
import { test } from "node:test";

import { apiPageToMarkdown, mdxToMarkdown, renderFields } from "./markdown.mjs";

const ctx = {
  resolveUrl: (url) => (url.startsWith("/") ? `https://agenta.ai/docs${url}` : url),
};

test("removes frontmatter, imports, exports and MDX comments", () => {
  const source = [
    "---",
    "title: Hello",
    "---",
    'import Image from "@theme/IdealImage";',
    "import {",
    "  Stream,",
    '} from "@cloudflare/stream-react";',
    "export const meta = {",
    "  a: 1,",
    "};",
    "",
    "Intro text.",
    "{/* truncate */}",
    "<!-- hidden -->",
    "More text.",
  ].join("\n");
  assert.equal(mdxToMarkdown(source, ctx), "Intro text.\n\nMore text.");
});

test("unwraps mdx-code-block fences, which Docusaurus renders as MDX", () => {
  const source = ["```mdx-code-block", 'import Image from "@theme/IdealImage";', "```", "", "Body."].join("\n");
  assert.equal(mdxToMarkdown(source, ctx), "Body.");
});

test("keeps code blocks and inline code exactly as written", () => {
  const source = [
    "Use `Authorization: ApiKey <key>` here.",
    "",
    "```python",
    'import os  # not an MDX import',
    "x = '<Tag />'",
    "```",
  ].join("\n");
  assert.equal(mdxToMarkdown(source, ctx), source);
});

test("turns components into Markdown and drops the rest", () => {
  const source = [
    "<Tabs>",
    '<TabItem value="py" label="Python">',
    "Run it.",
    "</TabItem>",
    "</Tabs>",
    "<Image img={require('/static/images/a.png')} alt=\"Alt text\" style={{display: 'block', margin: '20px auto'}} />",
    '<Stream controls autoplay src="abc123" height="400px" />',
    "<details>",
    "<summary>More</summary>",
    "Hidden body.",
    "</details>",
  ].join("\n");
  const out = mdxToMarkdown(source, ctx);
  assert.match(out, /\*\*Python\*\*\n+Run it\./);
  assert.match(out, /!\[Alt text\]\(https:\/\/agenta\.ai\/docs\/static\/images\/a\.png\)/);
  assert.match(out, /\[Video\]\(https:\/\/watch\.cloudflarestream\.com\/abc123\)/);
  assert.match(out, /\*\*More\*\*/);
  assert.doesNotMatch(out, /<\/?[A-Za-z]/);
});

test("rewrites links with the resolver and strips heading ids", () => {
  const out = mdxToMarkdown("## Setup {#setup}\n\nSee [the guide](/guides/x#a) and [site](https://x.com).", ctx);
  assert.equal(out, "## Setup\n\nSee [the guide](https://agenta.ai/docs/guides/x#a) and [site](https://x.com).");
});

test("replaces DocCardList with the child page list", () => {
  const out = mdxToMarkdown("<DocCardList items={useCurrentSidebarCategory().items}/>", { ...ctx, childList: "- [A](a.md)" });
  assert.equal(out, "- [A](a.md)");
});

test("renders schema fields with types, required and nullable flags", () => {
  const schema = {
    properties: {
      windowing: {
        anyOf: [
          {
            properties: {
              oldest: { anyOf: [{ type: "string", format: "date-time" }, { type: "null" }] },
              limit: { type: "integer", description: "Page size." },
            },
          },
          { type: "null" },
        ],
      },
      spans: { type: "array", items: "circular(SpansNode)" },
      focus: { type: "string", enum: ["span", "trace"] },
    },
    required: ["focus"],
  };
  assert.equal(
    renderFields(schema),
    [
      "- `windowing` (object, nullable)",
      "  - `oldest` (string (date-time), nullable)",
      "  - `limit` (integer): Page size.",
      "- `spans` (array of SpansNode (recursive))",
      '- `focus` (string, one of: "span", "trace", required)',
    ].join("\n"),
  );
});

test("lists the fields of each object alternative in anyOf", () => {
  const schema = {
    properties: {
      data: {
        anyOf: [
          { title: "ApiKey", properties: { key: { type: "string" } } },
          { title: "Oauth", properties: { token: { type: "string" } } },
        ],
      },
    },
  };
  assert.equal(
    renderFields(schema),
    [
      "- `data` (object)",
      "  - One of, option 1 (ApiKey):",
      "    - `key` (string)",
      "  - One of, option 2 (Oauth):",
      "    - `token` (string)",
    ].join("\n"),
  );
});

test("lists the fields of each object option when the schema root is anyOf", () => {
  const record = { title: "Record", properties: { session_id: { type: "string" } }, required: ["session_id"] };
  const schema = { anyOf: [record, { type: "array", items: record }] };
  assert.equal(
    renderFields(schema),
    [
      "- One of, option 1 (Record):",
      "  - `session_id` (string, required)",
      "- One of, option 2 (array of object):",
      "  - `session_id` (string, required)",
    ].join("\n"),
  );
});

test("lists the options of an array whose items are a union of objects", () => {
  const schema = {
    type: "array",
    items: { anyOf: [{ title: "A", properties: { a: { type: "string" } } }, { title: "B", properties: { b: { type: "integer" } } }] },
  };
  assert.equal(
    renderFields(schema),
    ["- One of, option 1 (A):", "  - `a` (string)", "- One of, option 2 (B):", "  - `b` (integer)"].join("\n"),
  );
  assert.equal(renderFields({ type: "array" }), "- array of any");
});

test("keeps Link targets and does not indent the text of wrapper tags", () => {
  const source = [
    '<div className="cards">',
    '  <Link to="/faq/limits" className="card">',
    '    <span className="title">What are the limits?</span>',
    "  </Link>",
    "</div>",
  ].join("\n");
  assert.equal(mdxToMarkdown(source, ctx), "<https://agenta.ai/docs/faq/limits>\nWhat are the limits?");
});

test("adds the more-fields notice when the line cap cuts off an option", () => {
  const schema = {
    properties: {
      data: {
        anyOf: [
          { properties: { a: { type: "string" } } },
          { properties: { b: { type: "string" } } },
        ],
      },
    },
  };
  assert.equal(
    renderFields(schema, { maxLines: 3 }),
    ["- `data` (object)", "  - One of, option 1:", "    - `a` (string)", "- … more fields: see the OpenAPI specification."].join("\n"),
  );
});

test("keeps whitespace in code and comment text in inline code", () => {
  const source = ["Use `<!-- keep -->` here.", "", "```python", 'x = """a', "", "", "", 'b"""  ', "```"].join("\n");
  assert.equal(mdxToMarkdown(source, ctx), source);
});

test("removes nested comment fragments completely", () => {
  assert.equal(mdxToMarkdown("a <!<!-- x -->-- y --> b", ctx), "a  b");
});

test("builds an API page from the MDX and the schema files", () => {
  const source = [
    "---",
    "id: query-traces",
    "---",
    'import Heading from "@theme/Heading";',
    '<Heading as={"h1"} children={"Query Traces"}></Heading>',
    '<MethodEndpoint method={"post"} path={"/traces/query"} context={"endpoint"}></MethodEndpoint>',
    "Query traces.",
    '<Heading id={"request"} as={"h2"}>Request</Heading>',
    "<RequestSchema />",
  ].join("\n");
  const { method, path, markdown } = apiPageToMarkdown(
    source,
    {
      request: { body: { required: true, content: { "application/json": { schema: { properties: { windowing: { type: "object" } } } } } } },
      statusCodes: { responses: { 200: { description: "OK" } } },
    },
    { ...ctx, apiIntro: "Intro." },
  );
  assert.equal(method, "post");
  assert.equal(path, "/traces/query");
  assert.equal(
    markdown,
    [
      "`POST /traces/query`",
      "Intro.",
      "Query traces.",
      "## Request body schema",
      "Content type: `application/json` (required)",
      "- `windowing` (object)",
      "## Response schemas",
      "### 200: OK",
    ].join("\n\n"),
  );
});
