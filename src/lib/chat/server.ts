import "server-only";

import { GoogleGenAI } from "@google/genai";
import { embedQuery } from "@/lib/knowledge/embeddings";
import { loadRegisteredCv } from "@/lib/knowledge/cv";
import { getAllSiteContent, getSiteContentBySlug } from "@/lib/site-content";
import { createAdminClient } from "@/lib/supabase";
import {
  retrieveCareerContext,
  type ChatStreamChunk,
  type CareerContextRpcInvoker,
  type ChatDependencies,
  type GenerationRequest,
} from "./core";
import { createGeminiRewriteAdapter } from "./rewrite";
import { performHybridRetrieval, type HybridRpcRequest, type HybridRpcResult } from "./retrieval";
import {
  CHAT_RATE_LIMIT_IP_LIMIT,
  CHAT_RATE_LIMIT_SESSION_LIMIT,
  CHAT_RATE_LIMIT_WINDOW_SECONDS,
} from "./limits";
import { ChatRateLimitServiceError, hashChatIdentities, hasUsableRateLimitSecret } from "./rate-limit";
import { createChatToolRegistry, type ChatToolDataSources } from "./tools";
import { resolvePageContext, type ResolvedPageContext } from "./page-context";
import type { Locale } from "@/types";

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
});

const matchCareerContextRpc: CareerContextRpcInvoker = async (name, args, signal) => {
  const supabase = createAdminClient();
  const rpc = supabase.rpc(name, args);
  const result = signal ? await rpc.abortSignal(signal) : await rpc;
  return result as Awaited<ReturnType<CareerContextRpcInvoker>>;
};

const matchCareerContextHybridRpc = async (request: HybridRpcRequest, signal?: AbortSignal): Promise<HybridRpcResult> => {
  const supabase = createAdminClient();
  const rpc = supabase.rpc("match_career_context_hybrid", request);
  const result = signal ? await rpc.abortSignal(signal) : await rpc;
  return result as HybridRpcResult;
};

const toolDataSources: ChatToolDataSources = {
  async searchKnowledge({ query, locale }, signal) {
    const result = await performHybridRetrieval(
      [{ role: "user", content: query }],
      locale,
      {
        embedQuery,
        invokeHybridRpc: matchCareerContextHybridRpc,
        invokeFilteredRpc: matchCareerContextRpc,
      },
      undefined,
      { signal },
    );
    if (result.retrievalError) throw new Error("knowledge retrieval failed");
    return result.matches.flatMap((match) => {
      const url = typeof match.metadata.canonical_url === "string" && /^https:\/\/johnserra\.com(?:\/|$)/u.test(match.metadata.canonical_url)
        ? match.metadata.canonical_url
        : null;
      if (!url) return [];
      const title = typeof match.metadata.title === "string" && match.metadata.title.trim()
        ? match.metadata.title.trim()
        : "Public evidence";
      return [{ title, excerpt: match.content, url }];
    });
  },
  async loadCv() {
    return loadRegisteredCv();
  },
  async getProject(slug, locale) {
    return getSiteContentBySlug("projects", slug, locale);
  },
  async getArticle(slug, locale) {
    return getSiteContentBySlug("blog", slug, locale);
  },
  async listArticles(locale) {
    return getAllSiteContent("blog", locale);
  },
  async getContactOptions(locale) {
    const prefix = locale === "tr" ? "/tr" : "";
    return [
      { label: "Contact form", url: `https://johnserra.com${prefix}/contact`, description: "Send a message through the public contact form." },
      { label: "LinkedIn", url: "https://linkedin.com/in/johnserra", description: "Connect through John's public LinkedIn profile." },
      { label: "Email", url: "mailto:john@serra.us", description: "Use John's public email address." },
    ];
  },
};

export const serverChatToolRegistry = createChatToolRegistry(toolDataSources);

export async function resolveServerPageContext(
  pagePath: string | undefined,
  locale: Locale,
): Promise<ResolvedPageContext | null> {
  return resolvePageContext(pagePath, locale, {
    getArticle: (slug, targetLocale) => getSiteContentBySlug("blog", slug, targetLocale),
    getProject: (slug, targetLocale) => getSiteContentBySlug("projects", slug, targetLocale),
  });
}

export interface ChatRateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export async function consumeChatRateLimit(sessionId: string, ip: string, signal?: AbortSignal): Promise<ChatRateLimitResult> {
  const secret = process.env.CHAT_RATE_LIMIT_SECRET;
  if (!hasUsableRateLimitSecret(secret)) throw new ChatRateLimitServiceError();

  const hashes = hashChatIdentities(secret!, sessionId, ip);
  const rpc = createAdminClient().rpc("check_chat_rate_limit", {
    p_session_hash: hashes.sessionHash,
    p_ip_hash: hashes.ipHash,
    p_window_seconds: CHAT_RATE_LIMIT_WINDOW_SECONDS,
    p_session_limit: CHAT_RATE_LIMIT_SESSION_LIMIT,
    p_ip_limit: CHAT_RATE_LIMIT_IP_LIMIT,
  });
  const { data, error } = signal ? await rpc.abortSignal(signal) : await rpc;
  if (error) throw new ChatRateLimitServiceError();

  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
  if (!row || typeof row !== "object" || typeof row.allowed !== "boolean") {
    throw new ChatRateLimitServiceError();
  }
  const retryAfter = Number(row.retry_after_seconds);
  if (!Number.isFinite(retryAfter) || retryAfter < 0) throw new ChatRateLimitServiceError();
  return { allowed: row.allowed, retryAfterSeconds: Math.min(3_600, Math.ceil(retryAfter)) };
}

export const serverChatDependencies: ChatDependencies = {
  embedQuery,
  async matchCareerContext(request, signal) {
    return retrieveCareerContext(request, {
      allowLegacyFallback: true,
      invokeRpc: matchCareerContextRpc,
    }, signal);
  },
  matchCareerContextRpc,
  matchCareerContextHybrid: matchCareerContextHybridRpc,
  rewriteAdapter: createGeminiRewriteAdapter(async (request) => {
    const response = await ai.models.generateContent(request);
    const finishReason = response.candidates?.[0]?.finishReason;
    return {
      text: response.text,
      usageMetadata: response.usageMetadata,
      ...(typeof finishReason === "string" ? { candidates: [{ finishReason }] } : {}),
    };
  }),
  async generateContentStream(request: GenerationRequest, signal) {
    const stream = signal
      ? await ai.models.generateContentStream({
        ...request,
        config: { ...request.config, abortSignal: signal },
      })
      : await ai.models.generateContentStream(request);
    async function* withMetadata(): AsyncGenerator<ChatStreamChunk> {
      for await (const response of stream) {
        const finishReason = response.candidates?.[0]?.finishReason;
        yield {
          text: response.text || undefined,
          usageMetadata: response.usageMetadata,
          functionCalls: response.functionCalls,
          modelContent: response.candidates?.[0]?.content,
          ...(typeof finishReason === "string" ? { finishReason } : {}),
          toolCallCount: 0,
        };
      }
    }
    return withMetadata();
  },
};
