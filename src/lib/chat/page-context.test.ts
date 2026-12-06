import assert from "node:assert/strict";
import test from "node:test";
import { validateChatRequest } from "./validation";
import {
  formatPageContextInstruction,
  parsePagePath,
  resolvePageContext,
  type PageContextLoader,
} from "./page-context";
import { streamBoundedEvidenceAgent, type AgentTraceSummary } from "./agent-loop";
import { createChatToolRegistry } from "./tools";
import type { ChatDependencies, ChatStreamChunk, GenerationRequest } from "./core";

test("validateChatRequest accepts valid optional pagePath and rejects unsafe values", () => {
  const valid = validateChatRequest({
    messages: [{ role: "user", content: "What is this article about?" }],
    locale: "en",
    pagePath: "/blog/which-denominator-makes-location-comparisons-fair-counts-vs-rates/",
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.value.pagePath, "/blog/which-denominator-makes-location-comparisons-fair-counts-vs-rates");
  }

  for (const bad of [
    "",
    "blog/no-leading-slash",
    "//evil.com/blog/test",
    "/blog/test?foo=bar",
    "/blog/test#section",
    "/blog/../secret",
    "/blog/has space",
    `/${"a".repeat(260)}`,
    123,
  ]) {
    const result = validateChatRequest({
      messages: [{ role: "user", content: "Hi" }],
      locale: "en",
      pagePath: bad,
    });
    assert.equal(result.ok, false, `Expected pagePath ${JSON.stringify(bad)} to be rejected`);
  }
});

test("parsePagePath recognizes EN/TR blog and project detail routes and ignores non-detail pages", () => {
  assert.deepEqual(
    parsePagePath("/blog/which-denominator-makes-location-comparisons-fair-counts-vs-rates", "en"),
    { kind: "blog", slug: "which-denominator-makes-location-comparisons-fair-counts-vs-rates", locale: "en" },
  );
  assert.deepEqual(
    parsePagePath("/tr/blog/ornek-yazi", "en"),
    { kind: "blog", slug: "ornek-yazi", locale: "tr" },
  );
  assert.deepEqual(
    parsePagePath("/projects/careertalklab", "en"),
    { kind: "project", slug: "careertalklab", locale: "en" },
  );
  assert.deepEqual(
    parsePagePath("/tr/projeler/careertalklab", "tr"),
    { kind: "project", slug: "careertalklab", locale: "tr" },
  );
  assert.equal(parsePagePath("/", "en"), null);
  assert.equal(parsePagePath("/blog", "en"), null);
  assert.equal(parsePagePath("/about", "en"), null);
  assert.equal(parsePagePath("/blog/UPPERCASE_INVALID", "en"), null);
});

test("resolvePageContext verifies published content, flags restricted topics, and ignores missing slugs", async () => {
  const loader: PageContextLoader = {
    async getArticle(slug) {
      if (slug === "counts-vs-rates") {
        return {
          slug,
          format: "html",
          content: "<p>Use rates instead of raw counts.</p>",
          frontmatter: { title: "Which Denominator Makes Location Comparisons Fair?", tags: ["analytics"] },
        };
      }
      if (slug === "parking-ops") {
        return {
          slug,
          format: "mdx",
          content: "Parking operations overview.",
          frontmatter: { title: "Parking Operations", categories: ["parking"] },
        };
      }
      return null;
    },
    async getProject() {
      return null;
    },
  };

  const article = await resolvePageContext("/blog/counts-vs-rates", "en", loader);
  assert.deepEqual(article, {
    kind: "blog",
    slug: "counts-vs-rates",
    locale: "en",
    title: "Which Denominator Makes Location Comparisons Fair?",
    canonicalUrl: "https://johnserra.com/blog/counts-vs-rates",
    restricted: false,
  });
  assert.match(formatPageContextInstruction(article!), /get_article_details\(\{ slug: "counts-vs-rates", locale: "en" \}\)/);

  const restricted = await resolvePageContext("/blog/parking-ops", "en", loader);
  assert.equal(restricted?.restricted, true);

  const missing = await resolvePageContext("/blog/does-not-exist", "en", loader);
  assert.equal(missing, null);
});

test("streamBoundedEvidenceAgent uses pageContext to summarize the current article via get_article_details", async () => {
  const slug = "which-denominator-makes-location-comparisons-fair-counts-vs-rates";
  const url = `https://johnserra.com/blog/${slug}`;
  const requests: GenerationRequest[] = [];
  let turn = 0;

  const dependencies: ChatDependencies = {
    async embedQuery() { return []; },
    async matchCareerContext() { return { data: [], error: null }; },
    async generateContentStream(request) {
      requests.push(request);
      turn += 1;
      const chunks: ChatStreamChunk[] = turn === 1
        ? [{ functionCalls: [{ id: "c1", name: "get_article_details", args: { slug, locale: "en" } }] }]
        : turn === 2
          ? [{ text: JSON.stringify({ status: "sufficient", query: null }) }]
          : turn === 3
            ? [{ text: `In [Counts vs. Rates](${url}), John explains why comparing locations using rates rather than raw counts yields fairer comparisons.` }]
            : [{
              text: JSON.stringify({
                decision: "accept",
                finalAnswer: `In [Counts vs. Rates](${url}), John explains why comparing locations using rates rather than raw counts yields fairer comparisons.`,
                supportedClaims: 1,
                qualifiedClaims: 0,
                removedClaims: 0,
              }),
            }];
      return (async function* () {
        for (const chunk of chunks) yield chunk;
      })();
    },
  };

  const registry = createChatToolRegistry({
    async searchKnowledge() { return []; },
    async loadCv() {
      return {
        schemaVersion: 1, documentId: "cv-en", locale: "en", visibility: "public",
        title: "John Serra CV", source: "cv/john-serra.en.json",
        summary: { text: "CV", evidence: [] },
        sections: [],
        unknowns: [],
      };
    },
    async getProject() { return null; },
    async getArticle(requestedSlug) {
      return requestedSlug === slug
        ? {
          slug,
          format: "html",
          content: "<p>Comparing locations with raw counts can mislead because larger sites generate higher totals. Dividing by the right denominator produces fair rate comparisons.</p>",
          frontmatter: { title: "Counts vs. Rates", description: "Choosing fair denominators.", date: "2026-10-01" },
        }
        : null;
    },
    async listArticles() { return []; },
    async getContactOptions() { return []; },
  });

  let trace: AgentTraceSummary | null = null;
  let answer = "";
  for await (const chunk of streamBoundedEvidenceAgent(
    [{ role: "user", content: "What is this article about? Please give me a short summary." }],
    "en",
    dependencies,
    registry,
    new AbortController().signal,
    {
      correlationId: "123e4567-e89b-42d3-a456-426614174000",
      onAgentTrace: (value) => { trace = value; },
      pageContext: {
        kind: "blog",
        slug,
        locale: "en",
        title: "Counts vs. Rates",
        canonicalUrl: url,
        restricted: false,
      },
    },
  )) {
    if (chunk.text) answer += chunk.text;
  }

  assert.equal((trace as AgentTraceSummary | null)?.stopReason, "supported_evidence");
  assert.match(requests[0].config.systemInstruction, /Current page context:/);
  assert.match(requests[0].config.systemInstruction, /get_article_details/);
  assert.match(answer, /fairer comparisons/);
  assert.ok(answer.includes(url));
});

test("streamBoundedEvidenceAgent enforces restricted-topic guardrails when pageContext is restricted", async () => {
  const requests: GenerationRequest[] = [];
  const dependencies: ChatDependencies = {
    async embedQuery() { return []; },
    async matchCareerContext() { return { data: [], error: null }; },
    async generateContentStream(request) {
      requests.push(request);
      return (async function* () {
        yield { text: "" };
      })();
    },
  };

  const registry = createChatToolRegistry({
    async searchKnowledge() { return []; },
    async loadCv() {
      return {
        schemaVersion: 1, documentId: "cv-en", locale: "en", visibility: "public",
        title: "John Serra CV", source: "cv/john-serra.en.json",
        summary: { text: "CV", evidence: [] },
        sections: [],
        unknowns: [],
      };
    },
    async getProject() { return null; },
    async listArticles() { return []; },
    async getContactOptions() { return []; },
  });

  for await (const chunk of streamBoundedEvidenceAgent(
    [{ role: "user", content: "What is this article about?" }],
    "en",
    dependencies,
    registry,
    new AbortController().signal,
    {
      correlationId: "123e4567-e89b-42d3-a456-426614174000",
      pageContext: {
        kind: "blog",
        slug: "parking-ops",
        locale: "en",
        title: "Parking Ops",
        canonicalUrl: "https://johnserra.com/blog/parking-ops",
        restricted: true,
      },
    },
  )) {
    void chunk;
  }

  const declaredNames = requests[0].config.tools?.[0].functionDeclarations?.map((item) => item.name) ?? [];
  assert.ok(!declaredNames.includes("get_contact_options"));
  assert.match(requests[0].config.systemInstruction, /Restricted-topic enforcement:/);
});
