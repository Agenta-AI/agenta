// Turns the MDX source of a docs page into plain Markdown that an AI agent can
// read: no frontmatter, imports, JSX components or MDX comments, and every link
// absolute. Pure functions only, so markdown.test.mjs can cover them.

const FENCE = /^\s*(`{3,}|~{3,})/;

/** Split MDX into text and fenced-code parts, so code is never rewritten. */
function splitFences(source) {
  const parts = [];
  let text = [];
  let code = null;
  let fence = null;
  let unwrap = null;
  for (const line of source.split("\n")) {
    const match = line.match(FENCE);
    if (code) {
      code.push(line);
      if (match && match[1][0] === fence[0] && match[1].length >= fence.length && line.trim() === match[1]) {
        parts.push({ code: true, value: code.join("\n") });
        code = null;
      }
      continue;
    }
    // Docusaurus renders an `mdx-code-block` fence as MDX, not as code.
    if (/^\s*(`{3,}|~{3,})mdx-code-block\s*$/.test(line)) {
      unwrap = match[1];
      continue;
    }
    if (unwrap && line.trim() === unwrap) {
      unwrap = null;
      continue;
    }
    if (match) {
      parts.push({ code: false, value: text.join("\n") });
      text = [];
      code = [line];
      fence = match[1];
      continue;
    }
    text.push(line);
  }
  if (code) parts.push({ code: true, value: code.join("\n") });
  parts.push({ code: false, value: text.join("\n") });
  return parts;
}

export function stripFrontMatter(source) {
  return source.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
}

/** Remove `import`/`export` statements, including ones that span lines. */
function stripModuleStatements(text) {
  const out = [];
  let depth = 0;
  let inStatement = false;
  for (const line of text.split("\n")) {
    if (!inStatement && /^(import|export)\s/.test(line)) {
      inStatement = true;
      depth = 0;
    }
    if (inStatement) {
      for (const char of line) {
        if (char === "{" || char === "(" || char === "[") depth += 1;
        if (char === "}" || char === ")" || char === "]") depth -= 1;
      }
      if (depth <= 0 && !/[,=]\s*$/.test(line)) inStatement = false;
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

function attr(tag, name) {
  const match =
    tag.match(new RegExp(`\\b${name}=\\{?["'\`]([^"'\`]*)["'\`]\\}?`)) ||
    tag.match(new RegExp(`\\b${name}=\\{require\\(["']([^"']*)["']\\)\\}`));
  return match ? match[1] : null;
}

/** Make every Markdown link and image URL absolute with ctx.resolveUrl. */
export function rewriteLinks(text, ctx) {
  return text
    .replace(
      /(!?)\[((?:[^\][]|\[[^\]]*\])*)\]\(([^)\s]+)(\s+"[^"]*")?\)/g,
      (_, bang, label, url, title = "") => `${bang}[${label}](${ctx.resolveUrl(url, ctx.source)}${title})`,
    )
    .replace(/^(\[[^\]]+\]:\s*)(\S+)/gm, (_, head, url) => head + ctx.resolveUrl(url, ctx.source));
}

// An opening, closing or self-closing JSX/HTML tag. Attribute values may hold
// one level of nested braces, as in style={{ margin: 0 }}.
const TAG =
  /<\/?([A-Za-z][\w.-]*)((?:\s+(?:[^<>{}"']|"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})*?)?)\s*\/?>/g;

/**
 * @param {string} source MDX source of one page
 * @param {object} ctx
 * @param {(url: string, fromSource?: string) => string} ctx.resolveUrl
 * @param {string} [ctx.source] the page's source path, for relative links
 * @param {string} [ctx.childList] Markdown list that replaces <DocCardList />
 */
export function mdxToMarkdown(source, ctx) {
  const parts = splitFences(stripFrontMatter(source));
  // Whitespace is tidied in text parts only: code keeps every space and line.
  const out = parts.map((part) =>
    part.code
      ? part.value
      : cleanText(part.value, ctx)
          .replace(/[ \t]+$/gm, "")
          .replace(/\n{3,}/g, "\n\n")
          .replace(/^\n+|\n+$/g, ""),
  );
  return out
    .filter((part) => part !== "")
    .join("\n\n")
    .trim();
}

function cleanText(input, ctx) {
  let text = stripModuleStatements(input);

  // Keep inline code as it is: `<key>` or `<!-- x -->` in backticks is text.
  const spans = [];
  text = text.replace(/`[^`\n]+`/g, (span) => {
    spans.push(span);
    return `\u0000${spans.length - 1}\u0000`;
  });

  // Repeat until nothing changes, so a removal cannot join two halves into a
  // new comment.
  let previous;
  do {
    previous = text;
    text = text.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/<!--[\s\S]*?-->/g, "");
  } while (text !== previous);

  // Text inside an indented wrapper tag would read as an indented code block
  // once the tag is gone, so those lines lose their indent.
  text = text.replace(/^[ \t]+(?=<\/?(?:div|span|Link|a)\b)/gm, "");

  text = text.replace(TAG, (tag, rawName) => {
    const name = rawName.toLowerCase();
    const closing = tag.startsWith("</");
    if (closing) {
      if (name === "summary") return "**\n";
      if (["p", "div", "details", "tabitem", "tabs", "li", "tr", "table"].includes(name)) return "\n";
      return "";
    }
    if (name === "image" || name === "img") {
      const src = attr(tag, "img") || attr(tag, "src");
      if (!src) return "";
      const alt = attr(tag, "alt") || "";
      return `![${alt}](${ctx.resolveUrl(src, ctx.source)})`;
    }
    if (name === "stream") {
      const id = attr(tag, "src");
      return id ? `[Video](https://watch.cloudflarestream.com/${id})` : "";
    }
    if (name === "iframe") {
      const src = attr(tag, "src");
      return src ? `[Embedded content](${src})` : "";
    }
    if (name === "doccardlist") return ctx.childList ? `\n${ctx.childList}\n` : "";
    if (name === "tabitem") {
      const label = attr(tag, "label") || attr(tag, "value");
      return label ? `\n**${label}**\n` : "\n";
    }
    if (name === "summary") return "\n**";
    if (name === "br") return "\n";
    if (name === "a" || name === "link") {
      const href = attr(tag, "href") || attr(tag, "to");
      return href ? `<${ctx.resolveUrl(href, ctx.source)}> ` : "";
    }
    return "";
  });

  text = text.replace(/^(#{1,6} .*?)[ \t]*\{#[\w-]+\}[ \t]*$/gm, "$1");
  text = rewriteLinks(text, ctx);

  return text.replace(/\u0000(\d+)\u0000/g, (_, index) => spans[Number(index)]);
}

// ---------------------------------------------------------------------------
// API reference pages (generated by docusaurus-plugin-openapi-docs)

function typeLabel(schema) {
  if (typeof schema === "string") {
    const circular = schema.match(/^circular\((.+)\)$/);
    return circular ? `${circular[1]} (recursive)` : schema;
  }
  if (!schema || typeof schema !== "object") return "any";
  const variants = schema.anyOf || schema.oneOf;
  if (variants) {
    const labels = [...new Set(variants.filter((v) => v?.type !== "null").map(typeLabel))];
    return labels.join(" | ") || "null";
  }
  if (schema.allOf) return schema.allOf.map(typeLabel).join(" & ");
  if (schema.enum) return `${schema.type || "string"}, one of: ${schema.enum.map((v) => JSON.stringify(v)).join(", ")}`;
  if (schema.type === "array") return `array of ${typeLabel(schema.items)}`;
  if (schema.type === "object" || schema.properties) return schema.title && !schema.properties ? schema.title : "object";
  if (schema.format) return `${schema.type} (${schema.format})`;
  return schema.type || "any";
}

function isNullable(schema) {
  const variants = schema?.anyOf || schema?.oneOf;
  return Boolean(variants?.some((v) => v?.type === "null"));
}

/** The object schema to descend into, if the field holds one. */
function objectOf(schema) {
  if (!schema || typeof schema !== "object") return null;
  if (schema.properties) return schema;
  if (schema.type === "array") return objectOf(schema.items);
  const variants = (schema.anyOf || schema.oneOf || []).filter((v) => v?.type !== "null");
  if (variants.length === 1) return objectOf(variants[0]);
  if (schema.allOf?.length === 1) return objectOf(schema.allOf[0]);
  return null;
}

/** The object schemas of a field that can hold one of several objects. */
function objectAlternatives(schema) {
  if (!schema || typeof schema !== "object") return [];
  const variants = (schema.anyOf || schema.oneOf || []).filter((v) => v?.type !== "null");
  if (variants.length < 2) return schema.type === "array" ? objectAlternatives(schema.items) : [];
  return variants.map(objectOf).filter(Boolean);
}

function oneLine(text) {
  return String(text).replace(/\s+/g, " ").trim();
}

/**
 * Render an object schema as a nested Markdown list of its fields.
 * `maxLines` caps the output, because some response schemas are huge.
 */
export function renderFields(schema, { maxDepth = 3, maxLines = 120 } = {}) {
  const lines = [];
  let truncated = false;
  const walk = (node, depth) => {
    const required = new Set(node.required || []);
    for (const [name, field] of Object.entries(node.properties || {})) {
      if (lines.length >= maxLines) {
        truncated = true;
        return;
      }
      const notes = [typeLabel(field)];
      if (required.has(name)) notes.push("required");
      if (isNullable(field)) notes.push("nullable");
      let line = `${"  ".repeat(depth)}- \`${name}\` (${notes.join(", ")})`;
      if (field?.description) line += `: ${oneLine(field.description)}`;
      if (field?.default !== undefined && field.default !== null) line += ` Default: \`${JSON.stringify(field.default)}\`.`;
      lines.push(line);
      const child = objectOf(field);
      const alternatives = child ? [] : objectAlternatives(field);
      if (child) {
        if (depth + 1 < maxDepth) walk(child, depth + 1);
        else if (Object.keys(child.properties).length) truncated = true;
      } else if (alternatives.length) {
        if (depth + 1 >= maxDepth) {
          truncated = true;
          continue;
        }
        alternatives.forEach((alternative, index) => {
          if (lines.length >= maxLines) {
            truncated = true;
            return;
          }
          lines.push(`${"  ".repeat(depth + 1)}- One of, option ${index + 1}${alternative.title ? ` (${alternative.title})` : ""}:`);
          walk(alternative, depth + 2);
        });
      }
    }
  };
  const root = objectOf(schema);
  // A root that is a union of objects, or an array of one, lists each option.
  const union = schema?.anyOf || schema?.oneOf ? schema : schema?.type === "array" ? schema.items : undefined;
  const options = root ? [] : (union?.anyOf || union?.oneOf || []).filter((v) => v?.type !== "null" && objectOf(v));
  if (root) walk(root, 0);
  else if (options.length > 1) {
    options.forEach((variant, index) => {
      if (lines.length >= maxLines) {
        truncated = true;
        return;
      }
      lines.push(`- One of, option ${index + 1} (${variant.type === "array" ? typeLabel(variant) : variant.title || "object"}):`);
      walk(objectOf(variant), 1);
    });
  } else lines.push(`- ${typeLabel(schema)}`);
  if (truncated) lines.push("- … more fields: see the OpenAPI specification.");
  return lines.join("\n");
}

function renderParameters(params) {
  if (!params?.parameters?.length) return "";
  const lines = params.parameters.map((p) => {
    const notes = [`in ${p.in}`, typeLabel(p.schema)];
    if (p.required) notes.push("required");
    const description = p.description || p.schema?.description;
    return `- \`${p.name}\` (${notes.join(", ")})${description ? `: ${oneLine(description)}` : ""}`;
  });
  return `## Parameters\n\n${lines.join("\n")}`;
}

function renderRequestBody(request) {
  const content = request?.body?.content;
  if (!content) return "";
  const blocks = Object.entries(content).map(
    ([mime, { schema }]) => `Content type: \`${mime}\`${request.body.required ? " (required)" : ""}\n\n${renderFields(schema, { maxDepth: 4, maxLines: 150 })}`,
  );
  return `## Request body schema\n\n${blocks.join("\n\n")}`;
}

function renderResponses(statusCodes) {
  const responses = statusCodes?.responses;
  if (!responses) return "";
  const blocks = Object.entries(responses).map(([code, response]) => {
    let block = `### ${code}${response.description ? `: ${oneLine(response.description)}` : ""}`;
    const json = response.content?.["application/json"] || Object.values(response.content || {})[0];
    if (json?.schema) block += `\n\n${renderFields(json.schema, { maxDepth: 3, maxLines: 80 })}`;
    return block;
  });
  return `## Response schemas\n\n${blocks.join("\n\n")}`;
}

/**
 * @param {string} source the .api.mdx source
 * @param {{params?: object, request?: object, statusCodes?: object}} schemas the
 *   page's generated *.ParamsDetails/RequestSchema/StatusCodes.json contents
 * @param {object} ctx same as mdxToMarkdown, plus ctx.apiIntro
 */
export function apiPageToMarkdown(source, schemas, ctx) {
  const method = source.match(/method=\{"(\w+)"\}/)?.[1];
  const path = source.match(/path=\{"([^"]+)"\}/)?.[1];
  const prose = source.split(/<Heading\s+id=\{"request"\}/)[0];
  const parts = [];
  if (method && path) parts.push(`\`${method.toUpperCase()} ${path}\``);
  if (ctx.apiIntro) parts.push(ctx.apiIntro);
  parts.push(mdxToMarkdown(prose, ctx));
  for (const section of [renderParameters(schemas.params), renderRequestBody(schemas.request), renderResponses(schemas.statusCodes)]) {
    parts.push(rewriteLinks(section, ctx));
  }
  return { method, path, markdown: parts.filter(Boolean).join("\n\n") };
}
