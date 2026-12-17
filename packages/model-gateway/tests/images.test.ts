import assert from "node:assert/strict";
import test from "node:test";
import { createModelGateway } from "../src/index";
import { createJsonResponse } from "./helpers";

test("images.generate sends SiliconflowCN image_size and batch_size", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const gateway = createModelGateway({
    fetch: async (url, init) => {
      requests.push({ url: String(url), init: init ?? {} });
      return createJsonResponse({
        model: "Kwai-Kolors/Kolors",
        images: [{ url: "https://cdn.example.com/image.png" }],
      });
    },
    providers: {
      SiliconflowCN: {
        kind: "siliconflow-cn",
        baseUrl: "https://api.siliconflow.cn/v1",
        apiKey: "sf-key",
      },
    },
    modelRoutes: {
      "image-default": {
        strategy: "priority",
        targets: [
          {
            provider: "SiliconflowCN",
            model: "Kwai-Kolors/Kolors",
            priority: 1,
          },
        ],
      },
    },
  });

  const result = await gateway.images.generate({
    model: "image-default",
    prompt: "draw a calm study desk",
    aspectRatio: "16:9",
    quality: "higher",
    count: 2,
  });

  assert.equal(
    requests[0]?.url,
    "https://api.siliconflow.cn/v1/images/generations",
  );
  assert.equal(
    (requests[0]?.init.headers as Record<string, string>).Authorization,
    "Bearer sf-key",
  );
  assert.deepEqual(JSON.parse(String(requests[0]?.init.body)), {
    model: "Kwai-Kolors/Kolors",
    prompt: "draw a calm study desk",
    image_size: "2048x2048",
    batch_size: 2,
  });
  assert.equal(result.provider, "SiliconflowCN");
  assert.equal(result.images[0]?.url, "https://cdn.example.com/image.png");
});

test("images.generate sends DeepInfra image requests through OpenAI-compatible URL", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const gateway = createModelGateway({
    fetch: async (url, init) => {
      requests.push({ url: String(url), init: init ?? {} });
      return createJsonResponse({
        model: "black-forest-labs/FLUX-2-klein-4b",
        data: [{ b64_json: "aW1hZ2U=" }],
      });
    },
    providers: {
      deepinfra: {
        kind: "deepinfra",
        baseUrl: "https://api.deepinfra.com/v1",
        apiKey: "deepinfra-key",
      },
    },
    modelRoutes: {
      "image-default": {
        strategy: "priority",
        targets: [
          {
            provider: "deepinfra",
            model: "black-forest-labs/FLUX-2-klein-4b",
            priority: 1,
          },
        ],
      },
    },
  });

  const result = await gateway.images.generate({
    model: "image-default",
    prompt: "draw a small icon",
    aspectRatio: "1:1",
  });
  assert.equal(
    result.images[0]?.mimeType,
    undefined,
    "base64 is not a PNG declaration",
  );

  assert.equal(
    requests[0]?.url,
    "https://api.deepinfra.com/v1/openai/images/generations",
  );
});

test("openai-compatible images support custom API key headers", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const gateway = createModelGateway({
    fetch: async (url, init) => {
      requests.push({ url: String(url), init: init ?? {} });
      return createJsonResponse({
        data: [{ b64_json: "aW1hZ2U=" }],
      });
    },
    providers: {
      "openai-proxy": {
        kind: "openai-compatible",
        baseUrl: "https://proxy.example.com/v1",
        apiKey: "proxy-token",
        apiKeyHeaderName: "x-proxy-key",
      },
    },
    modelRoutes: {
      "image-default": {
        strategy: "priority",
        targets: [
          { provider: "openai-proxy", model: "image-model", priority: 1 },
        ],
      },
    },
  });

  await gateway.images.generate({
    model: "image-default",
    prompt: "draw a small icon",
  });

  assert.equal(
    requests[0]?.url,
    "https://proxy.example.com/v1/images/generations",
  );
  assert.equal(
    (requests[0]?.init.headers as Record<string, string> | undefined)?.[
      "x-proxy-key"
    ],
    "proxy-token",
  );
  assert.equal(
    (requests[0]?.init.headers as Record<string, string> | undefined)
      ?.Authorization,
    undefined,
  );
});

test("images.generate preserves OpenRouter provider cost from usage", async () => {
  const gateway = createModelGateway({
    fetch: async () =>
      createJsonResponse({
        model: "google/gemini-3.1-flash-image-preview",
        data: [{ url: "https://cdn.example.com/image.png" }],
        usage: {
          prompt_tokens: 200,
          completion_tokens: 1120,
          total_tokens: 1320,
          cost: 0.0673,
          cost_details: {
            upstream_inference_cost: 0.0673,
          },
          completion_tokens_details: {
            image_tokens: 1120,
          },
        },
      }),
    providers: {
      openrouter: {
        kind: "openrouter",
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: "openrouter-key",
      },
    },
    modelRoutes: {
      "image-default": {
        strategy: "priority",
        targets: [
          {
            provider: "openrouter",
            model: "google/gemini-3.1-flash-image-preview",
            priority: 1,
          },
        ],
      },
    },
  });

  const result = await gateway.images.generate({
    model: "image-default",
    prompt: "draw a favicon for google",
  });

  assert.equal(result.usage?.inputTokens, 200);
  assert.equal(result.usage?.outputTokens, 1120);
  assert.equal(result.usage?.outputImageTokens, 1120);
  assert.equal(result.observation?.cost?.effectiveUsd, 0.0673);
  assert.equal(result.observation?.cost?.source, "provider_inline");
  assert.equal(
    result.observation?.provenance.inlineCost,
    "provider:openrouter.usage.cost",
  );
});

const ONE_PIXEL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const openRouterProvider = {
  kind: "openrouter",
  baseUrl: "https://openrouter.ai/api/v1",
  apiKey: "openrouter-key",
} as const;

test("openrouter images use the Images API and keep the image's type and size", async () => {
  const requests: Array<{ url: string; body: unknown }> = [];
  const gateway = createModelGateway({
    fetch: async (url, init) => {
      requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return createJsonResponse({
        data: [{ b64_json: ONE_PIXEL_PNG, media_type: "image/png" }],
        usage: { prompt_tokens: 0, completion_tokens: 4175, cost: 0.0184 },
      });
    },
    providers: { openrouter: openRouterProvider },
    modelRoutes: {
      "image-default": {
        strategy: "priority",
        targets: [
          {
            provider: "openrouter",
            model: "qwen/qwen-image-2.1-turbo",
            priority: 1,
          },
        ],
      },
    },
  });

  const result = await gateway.images.generate({
    model: "image-default",
    prompt: "draw a tea shop",
    aspectRatio: "16:9",
    quality: "higher",
  });

  assert.deepEqual(requests, [
    {
      url: "https://openrouter.ai/api/v1/images",
      body: {
        model: "qwen/qwen-image-2.1-turbo",
        prompt: "draw a tea shop",
        aspect_ratio: "16:9",
      },
    },
  ]);
  assert.deepEqual(result.images, [
    { b64Json: ONE_PIXEL_PNG, mimeType: "image/png", width: 1, height: 1 },
  ]);
  assert.equal(result.observation?.cost?.effectiveUsd, 0.0184);
});

test("openrouter Gemini images send quality as a resolution tier", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const gateway = createModelGateway({
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return createJsonResponse({ data: [{ b64_json: ONE_PIXEL_PNG }] });
    },
    providers: { openrouter: openRouterProvider },
    modelRoutes: {
      "image-default": {
        strategy: "priority",
        targets: [
          {
            provider: "openrouter",
            model: "google/gemini-3.1-flash-image-preview",
            priority: 1,
          },
        ],
      },
    },
  });

  for (const quality of ["auto", "low", "higher"] as const) {
    await gateway.images.generate({
      model: "image-default",
      prompt: "draw a tea shop",
      aspectRatio: "auto",
      quality,
    });
  }

  assert.deepEqual(
    bodies.map((body) => [body.resolution, body.aspect_ratio]),
    [
      [undefined, undefined],
      ["512", undefined],
      ["2K", undefined],
    ],
  );
});

test("an image profile falls back to an image-only openrouter model", async () => {
  const urls: string[] = [];
  const gateway = createModelGateway({
    fetch: async (url) => {
      urls.push(String(url));
      return String(url).includes("primary.example.com")
        ? new Response(JSON.stringify({ error: { message: "top up" } }), {
            status: 402,
          })
        : createJsonResponse({ data: [{ b64_json: ONE_PIXEL_PNG }] });
    },
    providers: {
      primary: {
        kind: "openai-compatible",
        baseUrl: "https://primary.example.com/v1",
        apiKey: "primary-key",
      },
      openrouter: openRouterProvider,
    },
    modelRoutes: {
      "image-default": {
        strategy: "priority",
        targets: [
          { provider: "primary", model: "image-model", priority: 1 },
          {
            provider: "openrouter",
            model: "qwen/qwen-image-2.1-turbo",
            priority: 2,
          },
        ],
      },
    },
  });

  const result = await gateway.images.generate({
    model: "image-default",
    prompt: "draw a tea shop",
  });

  assert.equal(result.providerModel, "qwen/qwen-image-2.1-turbo");
  assert.deepEqual(urls, [
    "https://primary.example.com/v1/images/generations",
    "https://openrouter.ai/api/v1/images",
  ]);
});
