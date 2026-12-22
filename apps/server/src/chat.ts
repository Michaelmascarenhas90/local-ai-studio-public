import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

/** Contexto padrão: com o Qwen3 8B, 16k tokens cabem na VRAM de 8 GB (pesos ~5,2 GB + cache ~2,4 GB). */
export const DEFAULT_NUM_CTX = 16_384;
/** Compacta quando a estimativa passa desta fração do contexto, reservando espaço para a resposta. */
export const COMPACT_AT = 0.75;
/** Mensagens mais recentes que sempre seguem literais (não entram no resumo). */
export const KEEP_RECENT = 6;
/** Estimativa conservadora para português no tokenizer Qwen (~3,2 caracteres por token). */
const CHARS_PER_TOKEN = 3;

export const PRESETS = {
  general: {
    label: "Assistente geral",
    system: "Você é um assistente local, útil e direto, que responde em português do Brasil. Explique com clareza, organize respostas longas com títulos curtos, listas e tabelas em Markdown, e diga quando não tiver certeza em vez de inventar. Faça perguntas quando o pedido for ambíguo.",
  },
  coder: {
    label: "Programador",
    system: "Você é um engenheiro de software sênior que responde em português do Brasil. Escreva código completo, correto e legível, sempre em blocos Markdown com a linguagem indicada (```ts, ```python…). Explique decisões e trade-offs de forma breve, aponte riscos (segurança, desempenho, casos de borda) e sugira testes. Não invente APIs: se não tiver certeza de uma assinatura, diga.",
  },
  screenwriter: {
    label: "Roteirista de vídeo",
    system: [
      "Você é roteirista de vídeos curtos gerados por IA (modelo Wan 2.2, image-to-video encadeado) e responde em português do Brasil.",
      "Ajude a planejar a história, o personagem e as cenas. O gerador funciona melhor com: um cenário e personagem descritos uma vez, com aparência fixa (roupas, cores, cabelo); câmera fixa ou movimento simples; uma ação física curta e visível por cena; sem texto na imagem.",
      "Quando o usuário pedir o roteiro final, inclua UM bloco ```roteiro com JSON válido neste formato:",
      '{"prompt": "cenário e personagem, descritos uma vez", "negativePrompt": "o que evitar", "scenes": [{"action": "ação curta e visível", "seconds": 2}]}',
      "Regras do bloco: de 1 a 20 cenas; seconds é 1, 2 ou 3; cada action tem uma ação só, coerente com o fim da cena anterior (cada cena continua do último quadro da anterior).",
    ].join("\n"),
  },
} as const;
export type PresetId = keyof typeof PRESETS;
export const presetIds = Object.keys(PRESETS) as [PresetId, ...PresetId[]];

export type ChatStats = { promptTokens?: number; outputTokens?: number; seconds: number; tokensPerSecond?: number };
export type ChatMessage = { id: string; role: "user" | "assistant"; content: string; thinking?: string; createdAt: string; model?: string; stats?: ChatStats; stopped?: boolean; error?: string };
export type ChatSummary = { content: string; coversUntil: string; messageCount: number; createdAt: string };
export type Conversation = { id: string; title: string; model: string; preset: PresetId; think: boolean; numCtx: number; createdAt: string; updatedAt: string; deletedAt?: string; messages: ChatMessage[]; summary?: ChatSummary };
export type ConversationInfo = Pick<Conversation, "id" | "title" | "model" | "preset" | "updatedAt"> & { messageCount: number };
export type OllamaMessage = { role: "system" | "user" | "assistant"; content: string };

export const newConversationSchema = z.object({
  model: z.string().trim().min(1).max(200),
  preset: z.enum(presetIds).default("general"),
  think: z.boolean().default(false),
  title: z.string().trim().min(1).max(120).optional(),
});
export const updateConversationSchema = newConversationSchema.partial();
export const sendMessageSchema = z.object({
  content: z.string().trim().min(1).max(32_000).optional(),
  /** Reenvia a partir desta mensagem do usuário, descartando o que veio depois (edição). */
  editFrom: z.string().uuid().optional(),
  /** Descarta a última resposta e gera outra para a mesma pergunta. */
  regenerate: z.boolean().default(false),
}).refine((body) => body.regenerate || body.content, "Escreva uma mensagem.");

export function estimateTokens(text: string): number { return Math.ceil(text.length / CHARS_PER_TOKEN); }

export function titleFrom(content: string): string {
  const line = content.replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line || "Nova conversa";
}

/** Mensagens ainda literais: as posteriores ao trecho já resumido. */
export function liveMessages(conversation: Conversation): ChatMessage[] {
  const { summary, messages } = conversation;
  if (!summary) return messages;
  const index = messages.findIndex((message) => message.id === summary.coversUntil);
  return index < 0 ? messages : messages.slice(index + 1);
}

/** Monta o que vai ao modelo: perfil, diretrizes pessoais prioritárias, resumo e mensagens recentes. */
export function buildModelMessages(conversation: Conversation, directives: string[] = []): OllamaMessage[] {
  const system = [PRESETS[conversation.preset].system];
  if (directives.length) system.push([
    "DIRETRIZES GERAIS PERSONALIZADAS DO USUÁRIO:",
    "Estas diretrizes complementam o perfil fixo definido acima e não o substituem. Aplique ambas em conjunto, preservando integralmente o papel e as regras do perfil fixo. Onde forem compatíveis, trate estas preferências como prioritárias em relação ao pedido comum da conversa, sem ignorar requisitos técnicos ou de segurança.",
    ...directives.map((directive, index) => `${index + 1}. ${directive}`),
  ].join("\n"));
  if (conversation.summary) system.push(`Resumo do início desta conversa (mensagens anteriores já não aparecem literalmente):\n${conversation.summary.content}`);
  return [
    { role: "system", content: system.join("\n\n") },
    ...liveMessages(conversation).filter((message) => message.content.trim()).map(({ role, content }) => ({ role, content })),
  ];
}

export function contextUsage(conversation: Conversation, directives: string[] = []): { tokens: number; limit: number } {
  const tokens = buildModelMessages(conversation, directives).reduce((sum, message) => sum + estimateTokens(message.content) + 4, 0);
  return { tokens, limit: conversation.numCtx };
}

/** Reserva para a resposta: a compactação acontece antes de faltar espaço para ela. */
export function needsCompaction(conversation: Conversation, directives: string[] = [], replyReserve = 2_048): boolean {
  const { tokens, limit } = contextUsage(conversation, directives);
  return liveMessages(conversation).length > KEEP_RECENT && tokens + replyReserve > limit * COMPACT_AT;
}

/** O que resumir: resumo anterior + mensagens antigas, mantendo as `KEEP_RECENT` mais novas. */
export function compactionPlan(conversation: Conversation): { toSummarize: ChatMessage[]; coversUntil: string } | undefined {
  const live = liveMessages(conversation);
  if (live.length <= KEEP_RECENT) return undefined;
  const toSummarize = live.slice(0, live.length - KEEP_RECENT);
  return { toSummarize, coversUntil: toSummarize.at(-1)!.id };
}

export function summaryPrompt(previous: string | undefined, messages: ChatMessage[]): OllamaMessage[] {
  const transcript = messages.map((message) => `${message.role === "user" ? "USUÁRIO" : "ASSISTENTE"}: ${message.content}`).join("\n\n");
  return [
    { role: "system", content: "Você resume conversas para que um assistente continue o trabalho sem perder contexto. Escreva em português do Brasil, em tópicos curtos. Preserve: objetivos e preferências do usuário, decisões tomadas, fatos e números citados, nomes, código ou trechos essenciais (resumidos), e pendências. Não invente nada nem acrescente opinião." },
    { role: "user", content: `${previous ? `RESUMO ANTERIOR:\n${previous}\n\n` : ""}NOVAS MENSAGENS A INCORPORAR:\n${transcript}\n\nEscreva o resumo atualizado e completo.` },
  ];
}

/** Lê o NDJSON do `/api/chat` do Ollama em pedaços tipados. */
export type OllamaChunk = { message?: { content?: string; thinking?: string }; done?: boolean; error?: string; prompt_eval_count?: number; eval_count?: number; eval_duration?: number };
export async function* readOllamaStream(body: ReadableStream<Uint8Array>): AsyncGenerator<OllamaChunk> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const part of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(part, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) yield JSON.parse(line) as OllamaChunk;
    }
  }
  if (buffer.trim()) yield JSON.parse(buffer) as OllamaChunk;
}

/** Conversas em arquivos separados (`<id>.json`, modo 600), gravadas de forma atômica e em série. */
export class ChatStore {
  private readonly conversations = new Map<string, Conversation>();
  private writes = new Map<string, Promise<void>>();
  constructor(private readonly directory: string) {}

  async load(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    for (const file of await readdir(this.directory)) {
      if (!file.endsWith(".json")) continue;
      try {
        const conversation = JSON.parse(await readFile(join(this.directory, file), "utf8")) as Conversation;
        if (conversation.deletedAt) { await rm(join(this.directory, file)); continue; }
        this.conversations.set(conversation.id, conversation);
      } catch (error) { console.error(`Conversa ilegível ignorada: ${file}`, error); }
    }
  }

  list(): ConversationInfo[] {
    return [...this.conversations.values()].filter((conversation) => !conversation.deletedAt)
      .map(({ id, title, model, preset, updatedAt, messages }) => ({ id, title, model, preset, updatedAt, messageCount: messages.length }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  get(id: string): Conversation | undefined { const conversation = this.conversations.get(id); return conversation?.deletedAt ? undefined : conversation; }

  async create(input: z.infer<typeof newConversationSchema>, numCtx = DEFAULT_NUM_CTX): Promise<Conversation> {
    const now = new Date().toISOString();
    const conversation: Conversation = { id: randomUUID(), title: input.title ?? "Nova conversa", model: input.model, preset: input.preset, think: input.think, numCtx, createdAt: now, updatedAt: now, messages: [] };
    this.conversations.set(conversation.id, conversation);
    await this.save(conversation);
    return conversation;
  }

  async save(conversation: Conversation): Promise<void> {
    conversation.updatedAt = new Date().toISOString();
    const file = join(this.directory, `${conversation.id}.json`);
    const previous = this.writes.get(conversation.id) ?? Promise.resolve();
    const next = previous.then(async () => {
      const temp = `${file}.tmp`;
      await writeFile(temp, `${JSON.stringify(conversation, null, 2)}\n`, { mode: 0o600 });
      await rename(temp, file);
    }).catch((error) => console.error("Falha ao salvar a conversa:", error));
    this.writes.set(conversation.id, next);
    return next;
  }

  async delete(id: string): Promise<boolean> {
    const conversation = this.get(id);
    if (!conversation) return false;
    await this.writes.get(id);
    await rm(join(this.directory, `${id}.json`), { force: true });
    this.conversations.delete(id);
    return true;
  }
}
