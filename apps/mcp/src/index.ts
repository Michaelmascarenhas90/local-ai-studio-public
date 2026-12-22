#!/usr/bin/env node
/**
 * Servidor MCP (stdio) do Local AI Studio: deixa um assistente gerar imagens (SDXL) e vídeos
 * (Wan 2.2) pela API local em 127.0.0.1:3001, acompanhar a fila e ver prévias do resultado.
 * Toda a geração continua no backend do studio: fila da GPU, proteção térmica e histórico.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { api, previews, randomSeed, summarizeRun, StudioError, waitForRun, type Run } from "./studio.js";

const server = new McpServer({ name: "local-ai-studio", version: "0.1.0" });

const profile = z.enum(["custom", "anime", "adventure", "realistic"]).default("custom")
  .describe("Perfil de estilo do studio, que acrescenta um sufixo ao prompt. 'custom' envia o prompt como está.");
const negativePrompt = z.string().max(8_000).default("")
  .describe("Prompt negativo em inglês (o que evitar), ex.: 'blurry, low quality, text, watermark, deformed'.");
const seed = z.number().int().min(0).optional().describe("Seed fixa para reproduzir um resultado. Sem ela, uma aleatória.");
const translatePrompt = z.boolean().default(false)
  .describe("Traduz o prompt para inglês com o Ollama antes de gerar. Desnecessário se você já escrever em inglês.");
const preview = z.boolean().default(true).describe("Devolve prévias em JPEG do resultado para você conferir.");

async function report(current: Run, withPreview: boolean): Promise<CallToolResult> {
  const content: CallToolResult["content"] = [{ type: "text", text: summarizeRun(current) }];
  if (withPreview) {
    try {
      for (const frame of await previews(current)) content.push({ type: "image", data: frame.toString("base64"), mimeType: "image/jpeg" });
    } catch (error) {
      content.push({ type: "text", text: `Prévia indisponível (${error instanceof Error ? error.message : String(error)}). O arquivo original continua no caminho acima.` });
    }
  }
  return { content, isError: current.status === "error" };
}

function failure(error: unknown): CallToolResult {
  const message = error instanceof StudioError || error instanceof Error ? error.message : String(error);
  return { content: [{ type: "text", text: message }], isError: true };
}

server.registerTool("studio_status", {
  title: "Estado do Local AI Studio",
  description: "Mostra se a API, o ComfyUI e o Ollama estão no ar, os modelos disponíveis, se o modo de vídeo Rápido está instalado e a temperatura, RAM e perfil térmico da máquina. Chame antes de uma sequência de gerações.",
}, async () => {
  try {
    return { content: [{ type: "text", text: JSON.stringify(await api("/api/health"), null, 2) }] };
  } catch (error) { return failure(error); }
});

server.registerTool("generate_image", {
  title: "Gerar imagem (SDXL)",
  description: [
    "Gera uma imagem com o SDXL base 1.0 local e, ao terminar, devolve o caminho do PNG e uma prévia para você avaliar.",
    "Escreva o prompt em inglês, com sujeito, enquadramento, iluminação e estilo no início; SDXL responde melhor a descrições compactas do que a parágrafos repetitivos.",
    "Dimensões: múltiplos de 16, entre 512 e 1728, até 1.048.576 pixels e proporção máxima 3:1. Presets bons: 1024×1024, 1344×768 (paisagem), 768×1344 (retrato), 704×1408 (corpo inteiro).",
    "A GPU atende um pedido por vez.",
  ].join(" "),
  inputSchema: {
    prompt: z.string().min(3).max(16_000).describe("Prompt em inglês."),
    negativePrompt,
    width: z.number().int().default(1344),
    height: z.number().int().default(768),
    steps: z.number().int().min(2).max(60).default(25).describe("Passos de amostragem (20–30 costuma bastar)."),
    cfg: z.number().min(1).max(10).default(7).describe("Aderência ao prompt (5–8)."),
    seed,
    profile,
    translatePrompt,
    waitSeconds: z.number().int().min(0).max(1800).default(300).describe("Quanto esperar pelo resultado. 0 devolve só o id."),
    preview,
  },
}, async (args) => {
  try {
    const created = await api<Run>("/api/runs", { method: "POST", body: { kind: "image", prompt: args.prompt, negativePrompt: args.negativePrompt, width: args.width, height: args.height, steps: args.steps, cfg: args.cfg, seed: args.seed ?? randomSeed(), profile: args.profile, translatePrompt: args.translatePrompt } });
    return report(args.waitSeconds ? await waitForRun(created.id, args.waitSeconds) : created, args.preview);
  } catch (error) { return failure(error); }
});

server.registerTool("generate_video", {
  title: "Gerar vídeo (Wan 2.2)",
  description: [
    "Gera um vídeo com o Wan 2.2 TI2V 5B local. Ao terminar, devolve o caminho do MP4 e três quadros (início, meio e fim) para você avaliar.",
    "Clipe único: duração = frames / fps (frames de 17 a 81, com (frames-1) múltiplo de 4). Roteiro: passe 'scenes' (1 a 20 cenas de 1–3 s cada, sempre 30 fps); o prompt principal descreve cenário e personagem uma vez e cada cena traz só a ação, e as cenas são encadeadas pelo último quadro.",
    "'referenceRunId' faz o vídeo partir de uma imagem concluída do studio (gere-a antes com generate_image, na mesma proporção). 'characterId' usa uma ficha de personagem do studio.",
    "Dimensões: múltiplos de 16, 256–960, até 589.824 pixels; ex.: 640×352, 352×640, 960×544, 512×512.",
    "speedMode: 'fast' (FastWan + interpolação, ~100 s para 4 s de vídeo, ignora steps/cfg), 'quality' (~2,4× mais lento) ou 'original' (~4,5× mais lento).",
    "Vídeos demoram minutos: se waitSeconds acabar antes, acompanhe com get_run.",
  ].join(" "),
  inputSchema: {
    prompt: z.string().min(3).max(16_000).describe("Prompt em inglês: cenário, sujeito, movimento de câmera e estilo."),
    negativePrompt,
    speedMode: z.enum(["fast", "quality", "original"]).default("fast"),
    width: z.number().int().default(640),
    height: z.number().int().default(352),
    frames: z.number().int().min(17).max(81).default(33),
    fps: z.number().int().min(8).max(30).default(16),
    steps: z.number().int().min(2).max(60).default(20),
    cfg: z.number().min(1).max(10).default(5),
    scenes: z.array(z.object({ action: z.string().min(3).max(2_000), seconds: z.number().int().min(1).max(3).default(2) })).max(20).default([])
      .describe("Cenas do roteiro, em inglês. Vazio = clipe único."),
    referenceRunId: z.string().uuid().optional().describe("Id de uma imagem concluída para ser o primeiro quadro."),
    characterId: z.string().uuid().optional().describe("Id de uma ficha de personagem do studio (veja list_characters)."),
    seed,
    profile,
    translatePrompt,
    waitSeconds: z.number().int().min(0).max(3600).default(900).describe("Quanto esperar pelo resultado. 0 devolve só o id."),
    preview,
  },
}, async (args) => {
  try {
    const { waitSeconds, preview: withPreview, seed: chosenSeed, ...input } = args;
    const created = await api<Run>("/api/runs", { method: "POST", body: { kind: "video", ...input, seed: chosenSeed ?? randomSeed() } });
    return report(waitSeconds ? await waitForRun(created.id, waitSeconds) : created, withPreview);
  } catch (error) { return failure(error); }
});

server.registerTool("get_run", {
  title: "Acompanhar execução",
  description: "Lê o estado de uma execução do studio (imagem, vídeo, texto ou relatório). Com waitSeconds, espera até ela terminar. Execuções concluídas trazem o caminho do arquivo e prévias.",
  inputSchema: {
    id: z.string().uuid(),
    waitSeconds: z.number().int().min(0).max(3600).default(0),
    preview,
  },
}, async ({ id, waitSeconds, preview: withPreview }) => {
  try {
    return report(await waitForRun(id, waitSeconds), withPreview);
  } catch (error) { return failure(error); }
});

server.registerTool("list_runs", {
  title: "Histórico do studio",
  description: "Lista as execuções mais recentes do studio, com id, tipo, estado e prompt. Use para achar uma imagem a reutilizar como referência de vídeo.",
  inputSchema: {
    kind: z.enum(["image", "video", "text", "report", "character"]).optional(),
    status: z.enum(["queued", "running", "completed", "error", "interrupted"]).optional(),
    limit: z.number().int().min(1).max(50).default(10),
  },
}, async ({ kind, status, limit }) => {
  try {
    const query = new URLSearchParams({ limit: String(limit) });
    if (kind) query.set("kind", kind);
    if (status) query.set("status", status);
    const page = await api<{ items: Run[]; total: number; active: number }>(`/api/runs?${query}`);
    const lines = page.items.map((item) => `- ${item.id} · ${item.input.kind} · ${item.status} · ${item.createdAt} · ${(item.effectivePrompt ?? item.input.prompt ?? "").slice(0, 140)}`);
    return { content: [{ type: "text", text: [`${page.total} execuções no total, ${page.active} ativas.`, ...lines].join("\n") }] };
  } catch (error) { return failure(error); }
});

server.registerTool("list_characters", {
  title: "Personagens do studio",
  description: "Lista as fichas de personagem (id, nome e vistas disponíveis) para usar em generate_video com characterId.",
}, async () => {
  try {
    const characters = await api<Array<{ id: string; name?: string; views?: Record<string, unknown> }>>("/api/characters");
    const lines = characters.map((character) => `- ${character.id} · ${character.name ?? "(sem nome)"} · vistas: ${Object.keys(character.views ?? {}).join(", ") || "nenhuma"}`);
    return { content: [{ type: "text", text: lines.length ? lines.join("\n") : "Nenhum personagem cadastrado." }] };
  } catch (error) { return failure(error); }
});

server.registerTool("interrupt_run", {
  title: "Interromper execução",
  description: "Interrompe uma execução de imagem ou vídeo na fila ou em andamento. Roteiros interrompidos guardam as cenas prontas.",
  inputSchema: { id: z.string().uuid() },
}, async ({ id }) => {
  try {
    return { content: [{ type: "text", text: summarizeRun(await api<Run>(`/api/runs/${encodeURIComponent(id)}/interrupt`, { method: "POST" })) }] };
  } catch (error) { return failure(error); }
});

await server.connect(new StdioServerTransport());
