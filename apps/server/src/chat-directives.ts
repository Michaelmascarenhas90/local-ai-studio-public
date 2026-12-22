import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";

export type ChatDirective = {
  id: string;
  name: string;
  content: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export const newChatDirectiveSchema = z.object({
  name: z.string().trim().min(2).max(80),
  content: z.string().trim().min(3).max(8_000),
  enabled: z.boolean().default(true),
});
export const updateChatDirectiveSchema = newChatDirectiveSchema.partial().refine((value) => Object.keys(value).length > 0, "Informe ao menos uma alteração.");

/** Lista pessoal de diretrizes do chat, persistida de forma atômica em um único arquivo. */
export class ChatDirectiveStore {
  private directives = new Map<string, ChatDirective>();
  private write = Promise.resolve();

  constructor(private readonly file: string) {}

  async load(): Promise<void> {
    try {
      const stored = JSON.parse(await readFile(this.file, "utf8")) as ChatDirective[];
      for (const directive of stored) this.directives.set(directive.id, directive);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  list(): ChatDirective[] {
    return [...this.directives.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  activeContents(): string[] {
    return this.list().filter((directive) => directive.enabled).map((directive) => directive.content);
  }

  async create(input: z.infer<typeof newChatDirectiveSchema>): Promise<ChatDirective> {
    const now = new Date().toISOString();
    const directive: ChatDirective = { id: randomUUID(), ...input, createdAt: now, updatedAt: now };
    this.directives.set(directive.id, directive);
    await this.persist();
    return directive;
  }

  async update(id: string, patch: z.infer<typeof updateChatDirectiveSchema>): Promise<ChatDirective | undefined> {
    const directive = this.directives.get(id);
    if (!directive) return undefined;
    Object.assign(directive, patch, { updatedAt: new Date().toISOString() });
    await this.persist();
    return directive;
  }

  private persist(): Promise<void> {
    this.write = this.write.then(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      const temp = `${this.file}.tmp`;
      await writeFile(temp, `${JSON.stringify(this.list(), null, 2)}\n`, { mode: 0o600 });
      await rename(temp, this.file);
    });
    return this.write;
  }
}
